import {
  type Descendant,
  type DocumentValue,
  type Editor,
  getPlainText,
  getProjectedNodeOrigin,
  type InternalSession,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type ReadView,
} from '../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
  runReadProjectionCaps,
} from '../core/commit-pipeline';
import { normalizeRoot } from '../core/step-validate';
import { AUTHORED_CAPABILITY_ID } from './contracts';
import {
  readSuggestionsFromRecords,
  type SuggestionRecord,
} from './projection';

export function walkOriginChain<T>(
  node: unknown,
  visit: (cur: object) => T | undefined
): T | undefined {
  let cur: unknown = node;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const hit = visit(cur);
    if (hit !== undefined) return hit;
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  return undefined;
}

export function buildRawIndexTables(rawNodes: readonly Descendant[]) {
  const rawIndexByRef = new Map<object, number>();
  const rawIdCounts = new Map<string, number>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const n = rawNodes[i];
    if (n && typeof n === 'object') rawIndexByRef.set(n, i);
    if (isElementNode(n) && typeof n.id === 'string' && n.id.length > 0) {
      rawIdCounts.set(n.id, (rawIdCounts.get(n.id) ?? 0) + 1);
    }
  }
  return { rawIdCounts, rawIndexByRef };
}

export function resolveRawBlockIndex(
  node: Descendant,
  rawNodes: readonly Descendant[],
  rawIndexByRef?: ReadonlyMap<object, number>,
  rawIdCounts?: ReadonlyMap<string, number>,
  claimed?: ReadonlySet<number>
): number {
  const byRef = walkOriginChain(node, (cur) => {
    const idx = rawIndexByRef
      ? rawIndexByRef.get(cur)
      : rawNodes.indexOf(cur as Descendant);
    return idx !== undefined && idx >= 0 && !claimed?.has(idx)
      ? idx
      : undefined;
  });
  if (byRef !== undefined) return byRef;
  if (
    isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
  ) {
    const count = rawIdCounts
      ? (rawIdCounts.get(node.id) ?? 0)
      : rawNodes.filter((n) => isElementNode(n) && n.id === node.id).length;
    if (count === 1) {
      return rawNodes.findIndex(
        (n, i) => !claimed?.has(i) && isElementNode(n) && n.id === node.id
      );
    }
  }
  return -1;
}

function findProjectedForRawIndex(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  rawIdx: number
): Descendant | null {
  if (rawIdx < 0 || rawIdx >= rawList.length) return null;
  if (projList === rawList) return projList[rawIdx] ?? null;
  const rawNode = rawList[rawIdx];
  const rawId = isElementNode(rawNode) && rawNode.id ? rawNode.id : null;
  const rawIdUnique =
    rawId !== null &&
    rawList.filter((n) => isElementNode(n) && n.id === rawId).length === 1;
  for (const pNode of projList) {
    if (
      pNode === rawNode ||
      walkOriginChain(pNode, (cur) => (cur === rawNode ? true : undefined)) ===
        true ||
      (rawIdUnique && isElementNode(pNode) && pNode.id === rawId)
    ) {
      return pNode;
    }
  }
  if (projList.length === rawList.length) {
    const pos = projList[rawIdx];
    const posId = pos && isElementNode(pos) && pos.id ? pos.id : null;
    if (
      pos &&
      isElementNode(pos) === isElementNode(rawNode) &&
      (!isElementNode(pos) ||
        pos.type === (rawNode as { type: string }).type) &&
      (!rawId || !posId || rawId === posId)
    ) {
      return pos;
    }
  }
  return null;
}

function isRawPathVisibleUnmasked(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  path: readonly number[]
): boolean {
  if (path.length === 0) return false;
  let curRaw = rawList;
  let curProj = projList;
  let parentRaw: Descendant | null = null;
  let parentProj: Descendant | null = null;
  let matchedRaw: Descendant | null = null;
  let matchedProj: Descendant | null = null;
  for (let d = 0; d < path.length; d += 1) {
    const rawNode = curRaw[path[d]];
    const projNode = rawNode
      ? findProjectedForRawIndex(curRaw, curProj, path[d])
      : null;
    if (!rawNode || !projNode) return false;
    parentRaw = matchedRaw;
    parentProj = matchedProj;
    matchedRaw = rawNode;
    matchedProj = projNode;
    if (d + 1 < path.length) {
      if (!isElementNode(rawNode) || !isElementNode(projNode)) return false;
      curRaw = rawNode.children;
      curProj = projNode.children;
    }
  }
  if (!matchedRaw || !matchedProj) return false;
  if (isTextNode(matchedRaw)) {
    return (
      isTextNode(matchedProj) &&
      matchedProj.text === matchedRaw.text &&
      (!parentRaw ||
        !parentProj ||
        parentProj === parentRaw ||
        getPlainText([parentProj]) === getPlainText([parentRaw]))
    );
  }
  return (
    matchedProj === matchedRaw ||
    getPlainText([matchedProj]) === getPlainText([matchedRaw])
  );
}

function mapPermittedPreNodes(
  rawNodes: readonly Descendant[],
  preProjectedNodes: readonly Descendant[]
): {
  readonly maskedRawIndices: Set<number>;
  readonly permitted: Map<number, Descendant>;
} {
  const permitted = new Map<number, Descendant>();
  const maskedRawIndices = new Set<number>();
  if (preProjectedNodes === rawNodes) {
    for (let i = 0; i < rawNodes.length; i += 1) permitted.set(i, rawNodes[i]);
    return { maskedRawIndices, permitted };
  }
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawNodes);
  const claimed = new Set<number>();
  for (const pNode of preProjectedNodes) {
    const idx = resolveRawBlockIndex(
      pNode,
      rawNodes,
      rawIndexByRef,
      rawIdCounts,
      claimed
    );
    if (idx >= 0) {
      claimed.add(idx);
      permitted.set(idx, pNode);
      if (
        pNode !== rawNodes[idx] &&
        getPlainText([pNode]) !== getPlainText([rawNodes[idx]])
      ) {
        maskedRawIndices.add(idx);
      }
    }
  }
  return { maskedRawIndices, permitted };
}

function makeStub(
  restoreNode: Descendant,
  stubToRestore: WeakMap<object, Descendant>
): Descendant {
  const stub: Descendant = {
    children: [{ text: '' }],
    type: '__authored_denied__',
  };
  stubToRestore.set(stub, restoreNode);
  return stub;
}

function stubDeniedOrMaskedBlocks(
  rawNodes: readonly Descendant[],
  permitted: ReadonlyMap<number, Descendant>,
  maskedRawIndices: ReadonlySet<number>,
  stubToRestore: WeakMap<object, Descendant>,
  deniedRawSet?: WeakSet<object>
): readonly Descendant[] {
  if (permitted.size === rawNodes.length && maskedRawIndices.size === 0) {
    return rawNodes;
  }
  return rawNodes.map((node, i) => {
    const preNode = permitted.get(i);
    if (preNode !== undefined && !maskedRawIndices.has(i)) return node;
    if (preNode === undefined) deniedRawSet?.add(node);
    // Restore the unprojected raw node so downstream lenses transform it once (never double-applied).
    return makeStub(node, stubToRestore);
  });
}

export function restoreStubbedBlocks(
  nodes: readonly Descendant[],
  stubToRestore: WeakMap<object, Descendant>
): readonly Descendant[] {
  let changed = false;
  const out = nodes.map((node) => {
    const orig = walkOriginChain(node, (cur) => stubToRestore.get(cur));
    if (orig !== undefined) {
      changed = true;
      return orig;
    }
    return node;
  });
  return changed ? out : nodes;
}

export function filterSuggestionsByPreView(
  rawChildren: readonly Descendant[],
  rawRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  preView: ReadView
): SuggestionRecord[] {
  return readSuggestionsFromRecords(preView.records).filter((s) => {
    const docRoot = normalizeRoot(s.root);
    if (docRoot === undefined) {
      return isRawPathVisibleUnmasked(rawChildren, preView.children, s.path);
    }
    if (
      !rawRoots ||
      !Object.hasOwn(rawRoots, docRoot) ||
      !preView.roots ||
      !Object.hasOwn(preView.roots, docRoot)
    ) {
      return false;
    }
    return isRawPathVisibleUnmasked(
      rawRoots[docRoot],
      preView.roots[docRoot],
      s.path
    );
  });
}

export function prepareAuthoredProjection(
  rawChildren: readonly Descendant[],
  rawRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  preView: ReadView
) {
  const stubToRestore = new WeakMap<object, Descendant>();
  const deniedRawSet = new WeakSet<object>();
  const mainInfo = mapPermittedPreNodes(rawChildren, preView.children);
  const children = stubDeniedOrMaskedBlocks(
    rawChildren,
    mainInfo.permitted,
    mainInfo.maskedRawIndices,
    stubToRestore,
    deniedRawSet
  );
  const permittedRoots = new Map<string, ReadonlyMap<number, Descendant>>();
  const maskedRoots = new Map<string, ReadonlySet<number>>();
  const roots =
    rawRoots && Object.keys(rawRoots).length > 0
      ? mapSafeRoots(rawRoots, (rKey, nodes) => {
          if (!preView.roots || !Object.hasOwn(preView.roots, rKey)) {
            return undefined;
          }
          const rootInfo = mapPermittedPreNodes(nodes, preView.roots[rKey]);
          permittedRoots.set(rKey, rootInfo.permitted);
          maskedRoots.set(rKey, rootInfo.maskedRawIndices);
          return stubDeniedOrMaskedBlocks(
            nodes,
            rootInfo.permitted,
            rootInfo.maskedRawIndices,
            stubToRestore,
            deniedRawSet
          );
        })
      : undefined;
  const suggestions = filterSuggestionsByPreView(
    rawChildren,
    rawRoots,
    preView
  );
  return {
    children,
    deniedRawSet,
    maskedMain: mainInfo.maskedRawIndices,
    maskedRoots,
    permittedMain: mainInfo.permitted,
    permittedRoots,
    roots,
    stubToRestore,
    suggestions,
  };
}

export function prepareViewBlocksForAuthored(
  viewNodes: readonly Descendant[],
  rawNodes: readonly Descendant[],
  permitted: ReadonlyMap<number, Descendant> | null,
  maskedRawIndices: ReadonlySet<number> | null,
  stubToRestore: WeakMap<object, Descendant>
): {
  readonly rawToView: ReadonlyMap<number, number>;
  readonly workingNodes: readonly Descendant[];
} {
  const { rawIdCounts, rawIndexByRef } = buildRawIndexTables(rawNodes);
  const claimed = new Set<number>();
  const rawToView = new Map<number, number>();
  let needsClone = false;
  const working: Descendant[] = new Array(viewNodes.length);

  for (let vIdx = 0; vIdx < viewNodes.length; vIdx += 1) {
    const vNode = viewNodes[vIdx];
    const rawIdx = resolveRawBlockIndex(
      vNode,
      rawNodes,
      rawIndexByRef,
      rawIdCounts,
      claimed
    );
    if (rawIdx < 0) {
      needsClone = true;
      working[vIdx] = makeStub(vNode, stubToRestore);
      continue;
    }
    claimed.add(rawIdx);
    const rawNode = rawNodes[rawIdx];
    const isPermitted = permitted === null || permitted.has(rawIdx);
    const isMaskedByPre = maskedRawIndices?.has(rawIdx) ?? false;
    const isMaskedInView =
      vNode !== rawNode && getPlainText([vNode]) !== getPlainText([rawNode]);
    if (!isPermitted || isMaskedByPre || isMaskedInView) {
      needsClone = true;
      working[vIdx] = makeStub(vNode, stubToRestore);
      continue;
    }
    rawToView.set(rawIdx, vIdx);
    working[vIdx] = vNode;
  }

  return {
    rawToView,
    workingNodes: needsClone ? working : viewNodes,
  };
}

export function remapSuggestionsToViewIndices(
  suggestions: readonly SuggestionRecord[],
  rawToView: ReadonlyMap<number, number>,
  targetRoot?: string
): SuggestionRecord[] {
  const normTarget = normalizeRoot(targetRoot);
  const out: SuggestionRecord[] = [];
  for (const s of suggestions) {
    if (normalizeRoot(s.root) !== normTarget) continue;
    const rawIdx = s.path[0];
    if (rawIdx === undefined) continue;
    const viewIdx = rawToView.get(rawIdx);
    if (viewIdx === undefined) continue;
    out.push(
      viewIdx === rawIdx ? s : { ...s, path: [viewIdx, ...s.path.slice(1)] }
    );
  }
  return out;
}

export function filterRecordsSuggestions(
  records: ReadView['records'],
  allowedSuggestions: readonly SuggestionRecord[]
): ReadView['records'] {
  if (!Object.hasOwn(records, 'suggestions')) return records;
  const kept: Record<string, Readonly<Record<string, unknown>>> = Object.create(
    null
  ) as Record<string, Readonly<Record<string, unknown>>>;
  for (const s of allowedSuggestions) kept[s.id] = s;
  const next: Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  > = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
  for (const col of Object.keys(records)) {
    if (!isSafeObjectKey(col) || !Object.hasOwn(records, col)) continue;
    if (col === 'suggestions') {
      if (allowedSuggestions.length > 0) next[col] = kept;
    } else {
      next[col] = records[col];
    }
  }
  return next;
}

export function mapSafeRoots(
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  fn: (
    key: string,
    nodes: readonly Descendant[]
  ) => readonly Descendant[] | undefined
): Record<string, readonly Descendant[]> {
  const out = Object.create(null) as Record<string, readonly Descendant[]>;
  if (!roots) return out;
  for (const rKey of Object.keys(roots)) {
    if (!isSafeObjectKey(rKey) || !Object.hasOwn(roots, rKey)) continue;
    const next = fn(rKey, roots[rKey]);
    if (next !== undefined) out[rKey] = next;
  }
  return out;
}

function collectViewLensesAndSkipIds(editor: Editor) {
  const controls = EDITOR_INTERNALS.get(editor);
  const scopeChain = controls?.getViewScopeChain?.() ?? [];
  const viewLenses = scopeChain
    .map((s) => s.lens)
    .filter((l): l is NonNullable<(typeof scopeChain)[number]['lens']> =>
      Boolean(l)
    );
  const skipCapIds = new Set<symbol>([AUTHORED_CAPABILITY_ID]);
  for (const lens of viewLenses) {
    if (lens.capabilityId) skipCapIds.add(lens.capabilityId);
    const caps = lens.plugin?.spec?.capabilities;
    if (Array.isArray(caps)) {
      for (const c of caps) skipCapIds.add(c.id);
    } else if (typeof caps === 'function') {
      for (const c of caps(lens.plugin?.defaultOptions ?? {})) {
        skipCapIds.add(c.id);
      }
    }
  }
  return { controls, skipCapIds, viewLenses };
}

const EMPTY_PRE_META: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_PRE_RECORDS: ReadView['records'] = Object.freeze({});
const EMPTY_PRE_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});

export function runNonAuthoredCapsAndViewLenses(
  editor: Editor,
  rawSession: InternalSession,
  inputView: ReadView
): ReadView {
  const { skipCapIds, viewLenses } = collectViewLensesAndSkipIds(editor);
  let out = runReadProjectionCaps(
    rawSession,
    inputView,
    editor.kit.capabilities,
    skipCapIds
  );
  for (const lens of viewLenses) {
    const lensDoc = lens.projectValue({
      children: out.children,
      ...(Object.keys(out.meta).length > 0 ? { meta: out.meta } : {}),
      ...(Object.keys(out.records).length > 0 ? { records: out.records } : {}),
      ...(Object.keys(out.roots).length > 0 ? { roots: out.roots } : {}),
    });
    out = {
      children: lensDoc.children,
      meta: lensDoc.meta ?? EMPTY_PRE_META,
      records: lensDoc.records ?? EMPTY_PRE_RECORDS,
      roots: lensDoc.roots ?? EMPTY_PRE_ROOTS,
      selection: out.selection,
      storedMarks: out.storedMarks,
    };
  }
  return out;
}

export function readPreAuthoredView(editor: Editor): {
  readonly preView: ReadView;
  readonly rawDoc: DocumentValue;
  readonly rawSession: InternalSession;
} {
  const controls = EDITOR_INTERNALS.get(editor);
  const rawSession =
    controls?.getRawSession() ?? (editor.getSession() as InternalSession);
  const rawDoc = getRawDocumentValue(editor);
  const rawView: ReadView = {
    children: rawDoc.children,
    meta: rawDoc.meta ?? EMPTY_PRE_META,
    records: rawDoc.records ?? EMPTY_PRE_RECORDS,
    roots: rawDoc.roots ?? EMPTY_PRE_ROOTS,
    selection: rawSession.selection ?? null,
    storedMarks: rawSession.storedMarks ?? null,
  };
  return {
    preView: runNonAuthoredCapsAndViewLenses(editor, rawSession, rawView),
    rawDoc,
    rawSession,
  };
}

export function readVisibleEditorSuggestionsFromPreView(
  preView: ReadView,
  rawDoc: DocumentValue
): SuggestionRecord[] {
  const sugs = readSuggestionsFromRecords(preView.records);
  if (sugs.length === 0) return sugs;
  if (
    preView.children === rawDoc.children &&
    (preView.roots === rawDoc.roots ||
      (rawDoc.roots === undefined && preView.roots === EMPTY_PRE_ROOTS))
  ) {
    return sugs;
  }
  return filterSuggestionsByPreView(rawDoc.children, rawDoc.roots, preView);
}

export function readVisibleEditorSuggestions(
  editor: Editor
): SuggestionRecord[] {
  const { preView, rawDoc } = readPreAuthoredView(editor);
  return readVisibleEditorSuggestionsFromPreView(preView, rawDoc);
}
