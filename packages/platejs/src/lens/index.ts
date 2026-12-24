import {
  capabilityFacet,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  type DocumentValue,
  getPlainText,
  getProjectedNodeOrigin,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  provide,
  type ReadView,
  type TextNode,
} from '../core';
import {
  getProjectedCoalescedLeaves,
  getProjectedMaskLayers,
  type ProjectedMaskSegment,
  recordProjectedCoalescedLeaves,
  recordProjectedMaskSegments,
  recordProjectedNodeOrigin,
} from '../core/clone';
import { wrapProjectedTransaction } from '../core/scope-projection';
import { projectSelectionForLens } from '../core/scope-selection';
import {
  isTrustedEditorInit,
  isTrustedRemoteActive,
} from '../core/trusted-remote';
import {
  createRegexMaskFn,
  maskInlineLeavesInNodes,
  redactUnknownValue,
  toGlobalRegex,
} from './text-mask';
import type {
  EditorLens,
  LensDefinition,
  RecordLensHandle,
  RecordLensSpec,
} from './types';
import {
  blockHasMaskedText,
  computeSelectedIndices,
  evaluateLensWriteAdmission,
  findBlockParent,
  isRootAllowed,
} from './write-check';

export * from './sensitivity';
export * from './sensitivity-document';
export type { EditorLensTextMask, EditorLensTextSpec } from './text-mask';
export type {
  EditorLens,
  EditorLensBlockContext,
  EditorLensBlocksSpec,
  EditorLensElementsSpec,
  EditorLensRecordsSpec,
  EditorLensRootsSpec,
  LensDefinition,
  RecordLensHandle,
  RecordLensSpec,
} from './types';

/** Error thrown when an editor lens blocks an unauthorized write or operation. */
export class EditorLensError extends Error {
  readonly code: string;

  constructor(message: string, code = 'LENS_WRITE_DENIED') {
    super(message);
    this.name = 'EditorLensError';
    this.code = code;
  }
}

let nextLensUid = 1;

/** Defines a collection-scoped record lens for use with `defineLens({ records: { sets } })`. */
export function defineRecordLens(
  collection: string | Readonly<{ name: string }>,
  spec: RecordLensSpec = {}
): RecordLensHandle {
  const name = typeof collection === 'string' ? collection : collection.name;
  if (typeof name !== 'string' || name.length === 0 || !isSafeObjectKey(name)) {
    throw new TypeError(`Invalid record lens collection "${String(name)}"`);
  }
  return Object.freeze({
    collection: name,
    name,
    readOnly: spec.readOnly === true,
    spec: Object.freeze({ ...spec }),
  });
}

function buildRecordSetMap(
  definition: LensDefinition<any>
): Map<string, RecordLensHandle> {
  const setMap = new Map<string, RecordLensHandle>();
  if (
    definition.records &&
    typeof definition.records === 'object' &&
    definition.records.sets
  ) {
    for (const handle of definition.records.sets) {
      if (setMap.has(handle.collection)) {
        throw new TypeError(
          `Duplicate record lens set for collection "${handle.collection}"`
        );
      }
      setMap.set(handle.collection, handle);
    }
  }
  return setMap;
}

const CANONICAL_RAW_LIST = new WeakMap<
  readonly Descendant[],
  readonly Descendant[]
>();
const LENS_PRODUCED_NODES = new WeakSet<object>();

function unwrapPreLensOrigin(node: Descendant): Descendant {
  if (LENS_PRODUCED_NODES.has(node)) return node;
  let cur: unknown = node;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur || LENS_PRODUCED_NODES.has(origin)) break;
    cur = origin;
  }
  return cur as Descendant;
}

function matchesRawNode(
  projNode: Descendant,
  rawNode: Descendant,
  rawIdUnique: boolean
): boolean {
  if (projNode === rawNode) return true;
  let cur: unknown = projNode;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    if (cur === rawNode) return true;
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  return Boolean(
    rawIdUnique &&
    isElementNode(rawNode) &&
    isElementNode(projNode) &&
    rawNode.id &&
    projNode.id === rawNode.id
  );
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
    if (matchesRawNode(pNode, rawNode, rawIdUnique)) return pNode;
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
  path: readonly unknown[]
): boolean {
  if (path.length === 0) return false;
  let curRaw = rawList;
  let curProj = projList;
  let parentRaw: Descendant | null = null;
  let parentProj: Descendant | null = null;
  let matchedRaw: Descendant | null = null;
  let matchedProj: Descendant | null = null;
  for (let d = 0; d < path.length; d += 1) {
    const idx = path[d];
    if (typeof idx !== 'number' || !Number.isInteger(idx)) return false;
    const rawNode = curRaw[idx];
    const projNode = rawNode
      ? findProjectedForRawIndex(curRaw, curProj, idx)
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

function filterHiddenBlockSuggestions(
  definition: LensDefinition<any>,
  canonicalMain: readonly Descendant[],
  nextChildren: readonly Descendant[],
  canonicalRoots: ReadonlyMap<string, readonly Descendant[]>,
  nextRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  records: ReadView['records'],
  prepared?: unknown
): ReadView['records'] {
  if (!Object.hasOwn(records, 'suggestions')) return records;
  const mainChanged = nextChildren !== canonicalMain;
  let anyRootChanged = false;
  if (nextRoots) {
    for (const [key, rawList] of canonicalRoots) {
      if (!Object.hasOwn(nextRoots, key) || nextRoots[key] !== rawList) {
        anyRootChanged = true;
        break;
      }
    }
  }
  if (!mainChanged && !anyRootChanged && definition.roots === undefined) {
    return records;
  }

  const srcCol = records.suggestions;
  const dstCol = Object.create(null) as Record<
    string,
    Readonly<Record<string, unknown>>
  >;
  let keptCount = 0;
  let droppedAny = false;
  for (const id of Object.keys(srcCol)) {
    if (!isSafeObjectKey(id) || !Object.hasOwn(srcCol, id)) continue;
    const rec = srcCol[id];
    let allow = true;
    if (
      rec &&
      typeof rec === 'object' &&
      !Array.isArray(rec) &&
      Array.isArray((rec as { path?: unknown }).path)
    ) {
      const rawRoot = (rec as { root?: unknown }).root;
      const sugRoot =
        typeof rawRoot === 'string' && rawRoot.length > 0 && rawRoot !== 'main'
          ? rawRoot
          : 'main';
      const sugPath = (rec as { path: readonly unknown[] }).path;
      if (!isRootAllowed(definition, sugRoot, prepared)) {
        allow = false;
      } else if (sugRoot === 'main') {
        if (mainChanged) {
          allow = isRawPathVisibleUnmasked(
            canonicalMain,
            nextChildren,
            sugPath
          );
        }
      } else {
        const rawRootList = canonicalRoots.get(sugRoot);
        const projRootList =
          nextRoots && Object.hasOwn(nextRoots, sugRoot)
            ? nextRoots[sugRoot]
            : undefined;
        allow = Boolean(
          rawRootList &&
          projRootList &&
          isRawPathVisibleUnmasked(rawRootList, projRootList, sugPath)
        );
      }
    }
    if (allow) {
      dstCol[id] = rec;
      keptCount += 1;
    } else {
      droppedAny = true;
    }
  }
  if (!droppedAny) return records;
  const next = Object.create(null) as Record<
    string,
    Readonly<Record<string, Readonly<Record<string, unknown>>>>
  >;
  for (const col of Object.keys(records)) {
    if (!isSafeObjectKey(col) || !Object.hasOwn(records, col)) continue;
    if (col === 'suggestions') {
      if (keptCount > 0) next[col] = dstCol;
    } else {
      next[col] = records[col];
    }
  }
  return next;
}

function hasSameTextMarks(left: TextNode, right: TextNode): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (key === 'text') continue;
    if (!Object.hasOwn(right, key)) return false;
    if (
      (left as Readonly<Record<string, unknown>>)[key] !==
      (right as Readonly<Record<string, unknown>>)[key]
    ) {
      return false;
    }
  }
  return true;
}

function pruneElementChildrenRecursive(
  node: Descendant,
  path: readonly number[],
  where: NonNullable<NonNullable<LensDefinition<any>['elements']>['where']>,
  root: string,
  prepared: unknown
): Descendant | null {
  if (!isElementNode(node)) return node;
  if (path.length > 1) {
    try {
      if (!where(node, { path, prepared, root })) return null;
    } catch {
      return null;
    }
  }
  let pruned = false;
  const kept: Descendant[] = [];
  for (let i = 0; i < node.children.length; i += 1) {
    const child = node.children[i];
    if (isTextNode(child)) {
      kept.push(child);
      continue;
    }
    const nextChild = pruneElementChildrenRecursive(
      child,
      [...path, i],
      where,
      root,
      prepared
    );
    if (nextChild === null) {
      pruned = true;
      continue;
    }
    if (nextChild !== child) pruned = true;
    kept.push(nextChild);
  }
  if (kept.length === 0 && node.children.length > 0) return null;
  if (!pruned) return node;

  const mergedChildren: Descendant[] = [];
  for (const child of kept) {
    const prev = mergedChildren.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(child) &&
      hasSameTextMarks(prev, child)
    ) {
      const merged: TextNode = {
        ...prev,
        text: prev.text + child.text,
      };
      const prevSources = getProjectedCoalescedLeaves(prev) ?? [
        (getProjectedNodeOrigin(prev) ?? prev) as TextNode,
      ];
      const curSources = getProjectedCoalescedLeaves(child) ?? [
        (getProjectedNodeOrigin(child) ?? child) as TextNode,
      ];
      recordProjectedCoalescedLeaves(merged, [...prevSources, ...curSources]);
      const prevMask = getProjectedMaskLayers(prev);
      const curMask = getProjectedMaskLayers(child);
      const layerCount = Math.max(prevMask?.length ?? 0, curMask?.length ?? 0);
      if (layerCount > 0) {
        const layerSegs: Array<readonly ProjectedMaskSegment[]> = [];
        let prevProjOff = prev.text.length;
        for (let i = 0; i < layerCount; i += 1) {
          const pSegs = prevMask?.[i] ?? [];
          let prevRawOff = prevProjOff;
          for (const seg of pSegs) {
            prevRawOff +=
              seg.rawEnd - seg.rawStart - (seg.projEnd - seg.projStart);
          }
          const cSegs = curMask?.[i] ?? [];
          const shifted = cSegs.map((seg) => ({
            projEnd: seg.projEnd + prevProjOff,
            projStart: seg.projStart + prevProjOff,
            rawEnd: seg.rawEnd + prevRawOff,
            rawStart: seg.rawStart + prevRawOff,
          }));
          layerSegs.push([...pSegs, ...shifted]);
          prevProjOff = prevRawOff;
        }
        for (let i = layerSegs.length - 1; i >= 0; i -= 1) {
          const segs = layerSegs[i];
          if (segs?.length) recordProjectedMaskSegments(merged, segs);
        }
      }
      recordProjectedNodeOrigin(merged, prev);
      mergedChildren[mergedChildren.length - 1] = merged;
    } else {
      mergedChildren.push(child);
    }
  }
  const projected: Descendant = { ...node, children: mergedChildren };
  recordProjectedNodeOrigin(projected, node);
  return projected;
}

function applyNodeTransform(
  definition: LensDefinition<any>,
  nodes: readonly Descendant[],
  root: string,
  prepared?: unknown
): readonly Descendant[] {
  let out = nodes;
  const hoist =
    typeof definition.blocks === 'object'
      ? definition.blocks?.hoist
      : undefined;
  if (hoist !== undefined) {
    if (root !== 'main') return [];
    const index = findBlockParent(nodes, hoist);
    const parent = nodes[index];
    if (
      !parent ||
      !isElementNode(parent) ||
      definition.elements?.where?.(parent, {
        root,
        path: [index],
        prepared,
      }) === false
    ) {
      return [];
    }
    out = parent.children;
  }
  const selected = computeSelectedIndices(definition, out, root, prepared);
  let origIndices: number[] | null = null;
  if (selected !== null) {
    const picked: Descendant[] = [];
    origIndices = [];
    for (const idx of selected) {
      picked.push(out[idx]);
      origIndices.push(idx);
    }
    out = picked;
  }
  if (definition.elements && typeof definition.elements.where === 'function') {
    const { where } = definition.elements;
    let changed = false;
    const prunedList: Descendant[] = [];
    for (let i = 0; i < out.length; i += 1) {
      const node = out[i];
      const origIdx = origIndices ? origIndices[i] : i;
      const nextNode = pruneElementChildrenRecursive(
        node,
        [origIdx],
        where,
        root,
        prepared
      );
      if (nextNode === null) {
        changed = true;
        continue;
      }
      if (nextNode !== node) changed = true;
      prunedList.push(nextNode);
    }
    if (changed) out = prunedList;
  }
  if (definition.text?.mask) {
    out = maskInlineLeavesInNodes(
      out,
      definition.text.mask,
      definition.text.replacement ?? '[REDACTED]'
    );
  }
  if (typeof definition.projectNodes === 'function') {
    out = definition.projectNodes(out, root);
  }
  return out;
}

function projectNodesWithDef(
  definition: LensDefinition<any>,
  nodes: readonly Descendant[],
  root = 'main',
  prepared?: unknown
): readonly Descendant[] {
  let input = nodes;
  let hasPreLensOrigin = false;
  for (const n of nodes) {
    if (unwrapPreLensOrigin(n) !== n) {
      hasPreLensOrigin = true;
      break;
    }
  }
  if (
    hasPreLensOrigin &&
    (definition.blocks !== undefined ||
      definition.elements !== undefined ||
      definition.text?.mask !== undefined ||
      typeof definition.projectNodes === 'function')
  ) {
    const origNodes = nodes.map(unwrapPreLensOrigin);
    const origProjected = applyNodeTransform(
      definition,
      origNodes,
      root,
      prepared
    );
    let substituted = false;
    const adjusted = nodes.map((n, i) => {
      const orig = origNodes[i];
      if (orig === n) return n;
      const matched = findProjectedForRawIndex(origNodes, origProjected, i);
      if (!matched || getPlainText([matched]) !== getPlainText([orig])) {
        substituted = true;
        return orig;
      }
      return n;
    });
    if (substituted) input = adjusted;
  }
  const out = applyNodeTransform(definition, input, root, prepared);
  if (out !== input) {
    const inputSet = new Set<object>(input);
    for (const n of out) {
      if (!inputSet.has(n)) LENS_PRODUCED_NODES.add(n);
    }
  }
  return out;
}

function projectRecordsWithDef(
  definition: LensDefinition<any>,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  records: ReadView['records']
): ReadView['records'] {
  let cur = records;
  const filterRecords = (
    perCol: (
      col: string
    ) =>
      | ((
          id: string,
          val: Readonly<Record<string, unknown>>
        ) => [boolean, Readonly<Record<string, unknown>>])
      | null
  ) => {
    const filtered = Object.create(null) as Record<
      string,
      Record<string, Readonly<Record<string, unknown>>>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const fn = perCol(col);
      if (!fn) continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<
        string,
        Readonly<Record<string, unknown>>
      >;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        const [keep, nextVal] = fn(id, srcCol[id]);
        if (keep) {
          dstCol[id] = nextVal;
          anyKept = true;
        }
      }
      if (anyKept) filtered[col] = dstCol;
    }
    return filtered;
  };
  if (typeof definition.records === 'function') {
    const pred = definition.records;
    cur = filterRecords((col) => (id, val) => {
      try {
        return [Boolean(pred(col, id, val)), val];
      } catch {
        return [false, val];
      }
    });
  } else if (definition.records && typeof definition.records === 'object') {
    const defaultAccess = definition.records.defaultAccess ?? 'deny';
    cur = filterRecords((col) => {
      const handle = setMap.get(col);
      if (!handle && defaultAccess === 'deny') return null;
      return (id, val) => {
        if (handle?.spec.where) {
          try {
            if (!handle.spec.where(val, id)) return [false, val];
          } catch {
            return [false, val];
          }
        }
        if (handle?.spec.project) {
          return [
            true,
            handle.spec.project(val, id) as Readonly<Record<string, unknown>>,
          ];
        }
        if (
          handle?.spec.fields &&
          val !== null &&
          typeof val === 'object' &&
          !Array.isArray(val)
        ) {
          const picked: Record<string, unknown> = {};
          const srcRec = val as Record<string, unknown>;
          for (const field of handle.spec.fields) {
            if (isSafeObjectKey(field) && Object.hasOwn(srcRec, field)) {
              picked[field] = srcRec[field];
            }
          }
          return [true, picked];
        }
        return [true, val];
      };
    });
  }
  return typeof definition.projectRecords === 'function'
    ? definition.projectRecords(cur)
    : cur;
}

function projectMetaWithDef(
  definition: LensDefinition<any>,
  meta: Readonly<Record<string, unknown>>
): Readonly<Record<string, unknown>> {
  let cur = meta;
  if (definition.stateFields === 'deny') {
    cur = Object.create(null) as Record<string, unknown>;
  } else if (Array.isArray(definition.stateFields)) {
    const allowed = new Set(definition.stateFields);
    const filtered = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(cur)) {
      if (isSafeObjectKey(key) && allowed.has(key) && Object.hasOwn(cur, key)) {
        filtered[key] = cur[key];
      }
    }
    cur = filtered;
  }
  if (typeof definition.projectMeta === 'function') {
    cur = definition.projectMeta(cur);
  }
  return cur;
}

/**
 * Defines a read-projection and write-confinement lens for @plate-business
 * redaction, sensitivity labels, and multi-tab policy enforcement.
 */
export function defineLens<TPrepared = undefined>(
  definition: LensDefinition<TPrepared>
): EditorLens {
  return createLens(definition);
}

function createLens<TPrepared>(
  definition: LensDefinition<TPrepared>,
  members?: readonly EditorLens[]
): EditorLens {
  const uid = nextLensUid;
  nextLensUid += 1;
  const lensName = definition.name ?? `lens_${uid}`;
  const setMap = buildRecordSetMap(definition);
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const hoistedId = blocksSpec?.hoist;
  const blockParent =
    hoistedId !== undefined
      ? (blocks: readonly Descendant[]) => findBlockParent(blocks, hoistedId)
      : members?.find((member) => member.blockParent)?.blockParent;
  const prepareInsert = members?.some((member) => member.prepareInsert)
    ? (node: Descendant) =>
        members.reduce(
          (next, member) =>
            member.prepareInsert ? member.prepareInsert(next) : next,
          node
        )
    : blocksSpec?.prepareInsert;
  const blocksReadOnly = blocksSpec?.readOnly === true;
  const hasExplicitBlockGuards = Boolean(
    blocksSpec &&
    (blocksSpec.writable || blocksSpec.canInsert || blocksSpec.canRemove)
  );
  // Global readOnly only when explicitly requested (blocks.readOnly scopes to block/root content steps only).
  const isReadOnly = definition.readOnly === true;
  const isFiltering =
    definition.blocks !== undefined ||
    definition.elements !== undefined ||
    typeof definition.projectNodes === 'function' ||
    definition.text?.mask !== undefined;

  const hasStructuredPolicy =
    blocksReadOnly ||
    definition.records !== undefined ||
    definition.roots !== undefined ||
    hasExplicitBlockGuards ||
    (definition.stateFields !== undefined &&
      definition.stateFields !== 'allow');

  const projectNodes = (
    nodes: readonly Descendant[],
    root = 'main',
    prepared?: unknown
  ) => {
    const effectivePrepared =
      prepared === undefined && typeof definition.prepare === 'function'
        ? definition.prepare(
            root === 'main'
              ? { children: nodes }
              : { children: [], roots: { [root]: nodes } }
          )
        : prepared;
    return projectNodesWithDef(definition, nodes, root, effectivePrepared);
  };

  const effectiveAllowWrite:
    | ((draft: CommitDraft) => CommitAdmission)
    | undefined = isReadOnly
    ? (draft) => {
        const m = draft.meta as Record<string, unknown>;
        if (
          !m.__hasFieldChanges &&
          !m.__hasStoredMarksChange &&
          draft.steps.length > 0 &&
          draft.steps.every((s) => s.kind === 'setSelection')
        ) {
          return { allow: true };
        }
        return { allow: false, reason: `lens-read-only:${lensName}` };
      }
    : definition.allowWrite || isFiltering || hasStructuredPolicy
      ? (draft) =>
          evaluateLensWriteAdmission({
            definition,
            draft,
            hasExplicitBlockGuards,
            lensName,
            projectNodes,
            setMap,
          })
      : undefined;

  const checkWrite: (draft: CommitDraft) => CommitAdmission =
    effectiveAllowWrite ?? (() => ({ allow: true }));

  const projectValueWithPrepared = (
    value: DocumentValue
  ): { readonly prepared: unknown; readonly projected: DocumentValue } => {
    if (members) {
      return {
        prepared: definition.prepare?.(value),
        projected: members.reduce((doc, lens) => lens.projectValue(doc), value),
      };
    }
    const prepared =
      typeof definition.prepare === 'function'
        ? definition.prepare(value)
        : undefined;
    const canonicalMain =
      CANONICAL_RAW_LIST.get(value.children) ?? value.children;
    const nextChildren = isRootAllowed(definition, 'main', prepared)
      ? projectNodes(value.children, 'main', prepared)
      : [];
    if (nextChildren !== value.children) {
      CANONICAL_RAW_LIST.set(nextChildren, canonicalMain);
    }
    const canonicalRoots = new Map<string, readonly Descendant[]>();
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        if (!isRootAllowed(definition, key, prepared)) continue;
        const rawRootList = value.roots[key];
        const canonicalRoot =
          CANONICAL_RAW_LIST.get(rawRootList) ?? rawRootList;
        canonicalRoots.set(key, canonicalRoot);
        const projectedRoot = projectNodes(rawRootList, key, prepared);
        if (projectedRoot !== rawRootList) {
          CANONICAL_RAW_LIST.set(projectedRoot, canonicalRoot);
        }
        nextRoots[key] = projectedRoot;
      }
    }
    const projectedRecords = value.records
      ? projectRecordsWithDef(definition, setMap, value.records)
      : undefined;
    const nextRecords = projectedRecords
      ? filterHiddenBlockSuggestions(
          definition,
          canonicalMain,
          nextChildren,
          canonicalRoots,
          nextRoots,
          projectedRecords,
          prepared
        )
      : undefined;
    const nextMeta = value.meta
      ? projectMetaWithDef(definition, value.meta)
      : undefined;

    return {
      prepared,
      projected: {
        children: nextChildren,
        ...(nextRoots ? { roots: nextRoots } : {}),
        ...(nextRecords ? { records: nextRecords } : {}),
        ...(nextMeta ? { meta: nextMeta } : {}),
      },
    };
  };

  const projectValue = (value: DocumentValue): DocumentValue =>
    projectValueWithPrepared(value).projected;

  const hookMask =
    HOOK_PROJECT_READ | (effectiveAllowWrite ? HOOK_BEFORE_COMMIT : 0);

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: (host) => ({
      beforeCommit: effectiveAllowWrite
        ? (draft) => {
            if (
              (draft.meta.origin === 'sync:remote' &&
                isTrustedRemoteActive(host)) ||
              (draft.meta.origin === 'editor:init' && isTrustedEditorInit(host))
            ) {
              return { allow: true };
            }
            return effectiveAllowWrite(draft);
          }
        : undefined,
      projectRead: (view: ReadView): ReadView => {
        const { projected } = projectValueWithPrepared({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        const nextSelection = view.selection
          ? projectSelectionForLens(
              view.selection,
              view,
              projected,
              undefined,
              blockParent?.(view.children)
            )
          : null;
        const nextStoredMarks =
          view.storedMarks && typeof definition.projectMeta === 'function'
            ? definition.projectMeta(view.storedMarks)
            : view.storedMarks && definition.stateFields === 'deny'
              ? null
              : view.storedMarks;
        return {
          ...view,
          children: projected.children,
          meta: projected.meta ?? {},
          records: projected.records ?? {},
          roots: projected.roots ?? {},
          selection: nextSelection,
          storedMarks: nextStoredMarks,
        };
      },
      state: {},
    }),
    hookMask,
    id: Symbol(`platejs.vnext.lens.${lensName}.${uid}`),
    // Run AFTER authored (20) so sensitivity redaction covers final projected text
    priority: 25,
  };

  const plugin = definePlugin({
    build: () => [provide(capabilityFacet, capability)],
    key: `lens:${lensName}:${uid}`,
  });

  const isIdentity =
    !isReadOnly &&
    definition.blocks === undefined &&
    definition.elements === undefined &&
    definition.prepare === undefined &&
    definition.roots === undefined &&
    definition.records === undefined &&
    definition.text === undefined &&
    (definition.stateFields === undefined ||
      definition.stateFields === 'allow') &&
    definition.allowWrite === undefined &&
    definition.projectNodes === undefined &&
    definition.projectMeta === undefined &&
    definition.projectRecords === undefined &&
    (definition.scopeTags === undefined || definition.scopeTags.length === 0);

  const lens: EditorLens = {
    '~lens.handle': true as const,
    blockParent,
    prepareInsert,
    capability,
    capabilityId: capability.id,
    checkWrite,
    createLensError: (message: string, code?: string) =>
      new EditorLensError(message, code),
    definition,
    name: lensName,
    plugin,
    project: projectNodes,
    projectSelection: projectSelectionForLens,
    projectTransaction: wrapProjectedTransaction,
    projectValue,
    readOnly: isReadOnly,
    ...(definition.scopeTags ? { scopeTags: definition.scopeTags } : {}),
  };
  Object.defineProperty(lens, 'isIdentity', {
    configurable: false,
    enumerable: true,
    value: isIdentity,
    writable: false,
  });
  return lens;
}

/** Composes multiple EditorLenses sequentially into one combined lens. */
export function composeLenses(
  name: string,
  lenses: readonly EditorLens[]
): EditorLens {
  const anyReadOnly = lenses.some((l) => l.definition.readOnly === true);
  const scopeTags = lenses.flatMap((l) => l.scopeTags ?? []);
  const setMaps = lenses.map((l) => buildRecordSetMap(l.definition));
  return createLens(
    {
      allowWrite: (draft) => {
        for (const lens of lenses) {
          const admission = lens.checkWrite(draft);
          if (!admission.allow) return admission;
        }
        return { allow: true };
      },
      name,
      projectMeta: (meta) => {
        let cur = meta;
        for (const lens of lenses) {
          cur = projectMetaWithDef(lens.definition, cur);
        }
        return cur;
      },
      projectNodes: (nodes, root = 'main') => {
        let cur = nodes;
        for (const lens of lenses) {
          cur = lens.project(cur, root);
        }
        return cur;
      },
      projectRecords: (records) => {
        let cur = records;
        for (let i = 0; i < lenses.length; i += 1) {
          cur = projectRecordsWithDef(lenses[i].definition, setMaps[i], cur);
        }
        return cur;
      },
      readOnly: anyReadOnly,
      ...(lenses.some((lens) => lens.definition.prepare)
        ? {
            prepare: (doc: DocumentValue) => doc,
            roots: {
              allow: (
                rootName: string,
                { prepared }: { prepared: DocumentValue }
              ) => {
                let current = prepared;
                for (const [index, lens] of lenses.entries()) {
                  const def = lens.definition;
                  if (!isRootAllowed(def, rootName, def.prepare?.(current))) {
                    return false;
                  }
                  if (index + 1 < lenses.length) {
                    current = lens.projectValue(current);
                  }
                }
                return true;
              },
            },
          }
        : {
            roots: (rootName: string) =>
              lenses.every((lens) => isRootAllowed(lens.definition, rootName)),
          }),
      ...(scopeTags.length > 0 ? { scopeTags } : {}),
    },
    lenses
  );
}

/** Creates a redaction lens masking matched patterns (defaults to readOnly: true fail-closed). */
export function createSensitivityLens(options: {
  readonly name?: string;
  readonly pattern: RegExp;
  readonly readOnly?: boolean;
  readonly replacement?: string;
}): EditorLens {
  const replacement = options.replacement ?? '[REDACTED]';
  const globalRe = toGlobalRegex(options.pattern);
  const maskFn = createRegexMaskFn(options.pattern, replacement);
  const redactProp = (value: unknown): unknown =>
    redactUnknownValue(value, globalRe, () => replacement);

  const redactNodes = (nodes: readonly Descendant[]): Descendant[] =>
    maskInlineLeavesInNodes(nodes, maskFn, replacement, redactProp);

  const readOnly = options.readOnly ?? true;

  const hasRedactedProp = (value: unknown) => {
    let matched = false;
    redactUnknownValue(value, globalRe, () => {
      matched = true;
      return replacement;
    });
    return matched;
  };
  const hasRedactedProps = (node: Descendant): boolean => {
    for (const key of Object.keys(node)) {
      if (
        isTextNode(node) ? key === 'text' : key === 'type' || key === 'children'
      ) {
        continue;
      }
      if (hasRedactedProp(node[key])) return true;
    }
    return isElementNode(node) && node.children.some(hasRedactedProps);
  };
  const isUnmaskedBlock = (block: Descendant) =>
    !blockHasMaskedText({ text: { mask: maskFn } }, block) &&
    !hasRedactedProps(block);
  const name = options.name ?? 'sensitivity';
  return defineLens({
    name,
    projectMeta: (meta) =>
      redactProp(meta) as Readonly<Record<string, unknown>>,
    projectNodes: redactNodes,
    projectRecords: (records) => redactProp(records) as ReadView['records'],
    readOnly,
    ...(readOnly
      ? {}
      : {
          allowWrite: (draft) => {
            for (const step of draft.steps) {
              if (step.kind === 'setMeta') {
                const keys = Object.keys({ ...step.prev, ...step.next });
                if (
                  hasRedactedProp(step.prev) ||
                  hasRedactedProp(step.next) ||
                  keys.some((key) => hasRedactedProp(draft.before.meta?.[key]))
                ) {
                  return {
                    allow: false,
                    reason: `lens-masked-meta-write:${name}`,
                  };
                }
              }
              if (
                step.kind === 'recordOp' &&
                (hasRedactedProp(step.collection) ||
                  hasRedactedProp(step.id) ||
                  hasRedactedProp(step.prev) ||
                  hasRedactedProp(
                    draft.before.records?.[step.collection]?.[step.id]
                  ) ||
                  hasRedactedProp(step.next))
              ) {
                return {
                  allow: false,
                  reason: `lens-masked-record-write:${name}`,
                };
              }
              if (
                ((step.kind === 'setProps' || step.kind === 'setLeafMarks') &&
                  (Object.values(step.prev).some(hasRedactedProp) ||
                    Object.values(step.next).some(hasRedactedProp))) ||
                (step.kind === 'splitNode' &&
                  Object.values(step.props).some(hasRedactedProp)) ||
                (step.kind === 'spliceChildren' &&
                  step.path.length > 0 &&
                  step.insert.some(hasRedactedProps))
              ) {
                return {
                  allow: false,
                  reason: `lens-masked-block-write:${name}`,
                };
              }
            }
            return { allow: true };
          },
          blocks: {
            canInsert: isUnmaskedBlock,
            canRemove: isUnmaskedBlock,
            writable: isUnmaskedBlock,
          },
          text: { mask: maskFn, replacement },
        }),
  });
}
