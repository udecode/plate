import {
  capabilityFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  facet,
  getPlainText,
  type InternalSession,
  isElementNode,
  isSafeObjectKey,
  type ReadView,
} from '../core';
import { walkProjectedOriginChain as walkOriginChain } from '../core/clone';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
  runReadProjectionCaps,
} from '../core/commit-pipeline';
import { AUTHORED_CAPABILITY_ID } from './contracts';

export { walkOriginChain };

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
  return {
    children,
    deniedRawSet,
    maskedMain: mainInfo.maskedRawIndices,
    maskedRoots,
    permittedMain: mainInfo.permitted,
    permittedRoots,
    roots,
    stubToRestore,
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
  }
  return { controls, skipCapIds, viewLenses };
}

const EMPTY_PRE_META: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_PRE_RECORDS: ReadView['records'] = Object.freeze({});
const EMPTY_PRE_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});

export function toReadView(
  doc: DocumentValue,
  selection: ReadView['selection'],
  storedMarks: ReadView['storedMarks']
): ReadView {
  return {
    children: doc.children,
    meta: doc.meta ?? EMPTY_PRE_META,
    records: doc.records ?? EMPTY_PRE_RECORDS,
    roots: doc.roots ?? EMPTY_PRE_ROOTS,
    selection,
    storedMarks,
  };
}

export function toDocumentValue(
  children: readonly Descendant[],
  meta: Readonly<Record<string, unknown>> | undefined,
  records: ReadView['records'] | undefined,
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined
): DocumentValue {
  return {
    children,
    ...(meta && Object.keys(meta).length > 0 ? { meta } : {}),
    ...(records && Object.keys(records).length > 0 ? { records } : {}),
    ...(roots && Object.keys(roots).length > 0 ? { roots } : {}),
  };
}

export function runNonAuthoredCapsAndViewLenses(
  editor: Editor,
  rawSession: InternalSession,
  inputView: ReadView
): ReadView {
  const { skipCapIds, viewLenses } = collectViewLensesAndSkipIds(editor);
  let out = runReadProjectionCaps(
    rawSession,
    inputView,
    facet(editor, capabilityFacet),
    skipCapIds
  );
  for (const lens of viewLenses) {
    const lensDoc = lens.projectValue(
      toDocumentValue(out.children, out.meta, out.records, out.roots)
    );
    out = toReadView(lensDoc, out.selection, out.storedMarks);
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
  return {
    preView: runNonAuthoredCapsAndViewLenses(
      editor,
      rawSession,
      toReadView(
        rawDoc,
        rawSession.selection ?? null,
        rawSession.storedMarks ?? null
      )
    ),
    rawDoc,
    rawSession,
  };
}
