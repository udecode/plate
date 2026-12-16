import {
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  definePlugin,
  type Descendant,
  type DocumentValue,
  getProjectedNodeOrigin,
  HOOK_BEFORE_COMMIT,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  type ReadView,
} from '../core';
import { registerProjectedTxWrapper } from '../core/commit-pipeline';
import { wrapProjectedTransaction } from '../core/editor-view';
import { isTrustedRemoteActive } from '../core/trusted-remote';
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
  isRootAllowed,
} from './write-check';

export * from '../core/sensitivity';
export * from '../core/sensitivity-document';
export type { EditorLensTextMask, EditorLensTextSpec } from './text-mask';
export type {
  EditorLens,
  EditorLensBlockContext,
  EditorLensBlocksSpec,
  EditorLensRecordsSpec,
  EditorLensRootsSpec,
  LensDefinition,
  RecordLensHandle,
  RecordLensSpec,
} from './types';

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
  definition: LensDefinition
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

function findKeptBlockIndices(
  rawNodes: readonly Descendant[],
  projectedNodes: readonly Descendant[]
): Set<number> | null {
  if (projectedNodes === rawNodes) return null;
  const rawIndexByRef = new Map<object, number>();
  const rawIdCounts = new Map<string, number>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const n = rawNodes[i];
    if (n && typeof n === 'object') rawIndexByRef.set(n, i);
    if (isElementNode(n) && typeof n.id === 'string' && n.id.length > 0) {
      rawIdCounts.set(n.id, (rawIdCounts.get(n.id) ?? 0) + 1);
    }
  }
  const kept = new Set<number>();
  for (const pNode of projectedNodes) {
    let matched = -1;
    let cur: unknown = pNode;
    const seen = new WeakSet<object>();
    while (cur && typeof cur === 'object' && !seen.has(cur)) {
      seen.add(cur);
      const idx = rawIndexByRef.get(cur);
      if (idx !== undefined && !kept.has(idx)) {
        matched = idx;
        break;
      }
      const origin = getProjectedNodeOrigin(cur);
      if (!origin || origin === cur) break;
      cur = origin;
    }
    if (
      matched === -1 &&
      isElementNode(pNode) &&
      typeof pNode.id === 'string' &&
      pNode.id.length > 0 &&
      rawIdCounts.get(pNode.id) === 1
    ) {
      matched = rawNodes.findIndex(
        (n, i) => !kept.has(i) && isElementNode(n) && n.id === pNode.id
      );
    }
    if (matched >= 0) kept.add(matched);
  }
  return kept;
}

function filterHiddenBlockSuggestions(
  definition: LensDefinition,
  rawValue: DocumentValue,
  nextChildren: readonly Descendant[],
  nextRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  if (!Object.hasOwn(records, 'suggestions')) return records;
  const hasNodeFilter =
    definition.blocks !== undefined ||
    typeof definition.projectNodes === 'function';
  const hasRootFilter = definition.roots !== undefined;
  if (!hasNodeFilter && !hasRootFilter) return records;

  const mainAllowed = isRootAllowed(definition, 'main');
  let computedKeptMain: Set<number> | null | undefined;
  const getKeptMain = (): Set<number> | null => {
    if (computedKeptMain !== undefined) return computedKeptMain;
    computedKeptMain = !mainAllowed
      ? new Set<number>()
      : hasNodeFilter
        ? findKeptBlockIndices(rawValue.children, nextChildren)
        : null;
    return computedKeptMain;
  };
  const keptByRoot = new Map<string, Set<number> | null>();
  const getKeptForRoot = (rootName: string): Set<number> | null => {
    if (rootName === 'main') return getKeptMain();
    if (keptByRoot.has(rootName)) return keptByRoot.get(rootName) ?? null;
    let res: Set<number> | null;
    if (!isRootAllowed(definition, rootName)) {
      res = new Set<number>();
    } else if (!hasNodeFilter) {
      res = null;
    } else if (
      rawValue.roots &&
      isSafeObjectKey(rootName) &&
      Object.hasOwn(rawValue.roots, rootName) &&
      nextRoots &&
      Object.hasOwn(nextRoots, rootName)
    ) {
      res = findKeptBlockIndices(rawValue.roots[rootName], nextRoots[rootName]);
    } else {
      res = new Set<number>();
    }
    keptByRoot.set(rootName, res);
    return res;
  };

  const srcCol = records.suggestions;
  const dstCol = Object.create(null) as Record<string, unknown>;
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
      Array.isArray((rec as { readonly path?: unknown }).path)
    ) {
      const rawRoot = (rec as { readonly root?: unknown }).root;
      const sugRoot =
        typeof rawRoot === 'string' && rawRoot.length > 0 && rawRoot !== 'main'
          ? rawRoot
          : 'main';
      if (!isRootAllowed(definition, sugRoot)) {
        allow = false;
      } else if (hasNodeFilter) {
        const blockIdx = (rec as { readonly path: readonly unknown[] }).path[0];
        const keptSet = getKeptForRoot(sugRoot);
        if (
          keptSet !== null &&
          (typeof blockIdx !== 'number' || !keptSet.has(blockIdx))
        ) {
          allow = false;
        }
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
    Readonly<Record<string, unknown>>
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

function projectNodesWithDef(
  definition: LensDefinition,
  nodes: readonly Descendant[],
  root = 'main'
): readonly Descendant[] {
  let out = nodes;
  const selected = computeSelectedIndices(definition, out, root);
  if (selected !== null) {
    const picked: Descendant[] = [];
    for (const idx of selected) {
      picked.push(out[idx]);
    }
    out = picked;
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

function projectRecordsWithDef(
  definition: LensDefinition,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  let cur = records;
  if (typeof definition.records === 'function') {
    const pred = definition.records;
    const filtered = Object.create(null) as Record<
      string,
      Record<string, unknown>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<string, unknown>;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        let ok = false;
        try {
          ok = Boolean(pred(col, id, srcCol[id]));
        } catch {
          ok = false;
        }
        if (ok) {
          dstCol[id] = srcCol[id];
          anyKept = true;
        }
      }
      if (anyKept) filtered[col] = dstCol;
    }
    cur = filtered;
  } else if (definition.records && typeof definition.records === 'object') {
    const defaultAccess = definition.records.defaultAccess ?? 'deny';
    const filtered = Object.create(null) as Record<
      string,
      Record<string, unknown>
    >;
    for (const col of Object.keys(cur)) {
      if (!isSafeObjectKey(col)) continue;
      const handle = setMap.get(col);
      if (!handle && defaultAccess === 'deny') continue;
      const srcCol = cur[col];
      const dstCol = Object.create(null) as Record<string, unknown>;
      let anyKept = false;
      for (const id of Object.keys(srcCol)) {
        if (!isSafeObjectKey(id)) continue;
        let rec = srcCol[id];
        if (handle?.spec.where) {
          let keep = false;
          try {
            keep = Boolean(handle.spec.where(rec, id));
          } catch {
            keep = false;
          }
          if (!keep) continue;
        }
        if (handle?.spec.project) {
          rec = handle.spec.project(rec, id);
        } else if (
          handle?.spec.fields &&
          rec !== null &&
          typeof rec === 'object' &&
          !Array.isArray(rec)
        ) {
          const picked: Record<string, unknown> = {};
          const srcRec = rec as Record<string, unknown>;
          for (const field of handle.spec.fields) {
            if (isSafeObjectKey(field) && Object.hasOwn(srcRec, field)) {
              picked[field] = srcRec[field];
            }
          }
          rec = picked;
        }
        dstCol[id] = rec;
        anyKept = true;
      }
      if (anyKept) filtered[col] = dstCol;
    }
    cur = filtered;
  }
  if (typeof definition.projectRecords === 'function') {
    cur = definition.projectRecords(cur);
  }
  return cur;
}

function projectMetaWithDef(
  definition: LensDefinition,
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
export function defineLens(definition: LensDefinition): EditorLens {
  registerProjectedTxWrapper(wrapProjectedTransaction);
  const uid = nextLensUid;
  nextLensUid += 1;
  const lensName = definition.name ?? `lens_${uid}`;
  const setMap = buildRecordSetMap(definition);
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const blocksReadOnly = blocksSpec?.readOnly === true;
  const hasExplicitBlockGuards = Boolean(
    blocksSpec &&
    (blocksSpec.writable || blocksSpec.canInsert || blocksSpec.canRemove)
  );
  // Global readOnly only when explicitly requested (blocks.readOnly scopes to block/root content steps only).
  const isReadOnly = definition.readOnly === true;
  const isFiltering =
    definition.blocks !== undefined ||
    typeof definition.projectNodes === 'function' ||
    definition.text?.mask !== undefined;

  const hasStructuredPolicy =
    blocksReadOnly ||
    definition.records !== undefined ||
    definition.roots !== undefined ||
    hasExplicitBlockGuards ||
    (definition.stateFields !== undefined &&
      definition.stateFields !== 'allow');

  const projectNodes = (nodes: readonly Descendant[], root = 'main') =>
    projectNodesWithDef(definition, nodes, root);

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

  const projectValue = (value: DocumentValue): DocumentValue => {
    const nextChildren = isRootAllowed(definition, 'main')
      ? projectNodes(value.children, 'main')
      : [];
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const key of Object.keys(value.roots)) {
        if (!isSafeObjectKey(key) || !Object.hasOwn(value.roots, key)) continue;
        if (!isRootAllowed(definition, key)) continue;
        nextRoots[key] = projectNodes(value.roots[key], key);
      }
    }
    const projectedRecords = value.records
      ? projectRecordsWithDef(definition, setMap, value.records)
      : undefined;
    const nextRecords = projectedRecords
      ? filterHiddenBlockSuggestions(
          definition,
          value,
          nextChildren,
          nextRoots,
          projectedRecords
        )
      : undefined;
    const nextMeta = value.meta
      ? projectMetaWithDef(definition, value.meta)
      : undefined;

    return {
      children: nextChildren,
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextMeta ? { meta: nextMeta } : {}),
    };
  };

  const hookMask =
    HOOK_PROJECT_READ | (effectiveAllowWrite ? HOOK_BEFORE_COMMIT : 0);

  const capability: CapabilitySlot<Record<string, never>> = {
    createSessionState: (host) => ({
      beforeCommit: effectiveAllowWrite
        ? (draft) => {
            if (
              draft.meta.origin === 'sync:remote' &&
              isTrustedRemoteActive(host)
            ) {
              return { allow: true };
            }
            return effectiveAllowWrite(draft);
          }
        : undefined,
      projectRead: (view: ReadView): ReadView => {
        const projected = projectValue({
          children: view.children,
          meta: view.meta,
          records: view.records,
          roots: view.roots,
        });
        let nextSelection = view.selection;
        if (nextSelection) {
          if (nextSelection.kind === 'record') {
            const projCol = projected.records?.[nextSelection.collection];
            const visibleIds = projCol
              ? nextSelection.ids.filter(
                  (id) =>
                    Object.hasOwn(projCol, id) && projCol[id] !== undefined
                )
              : [];
            if (visibleIds.length === 0) {
              nextSelection = null;
            } else if (visibleIds.length !== nextSelection.ids.length) {
              nextSelection = { ...nextSelection, ids: visibleIds };
            }
          } else {
            const selRoot = nextSelection.root ?? 'main';
            if (!isRootAllowed(definition, selRoot)) {
              nextSelection = null;
            } else {
              const rawBlocks =
                selRoot === 'main'
                  ? view.children
                  : isSafeObjectKey(selRoot) &&
                      Object.hasOwn(view.roots, selRoot)
                    ? view.roots[selRoot]
                    : [];
              const selIdx = computeSelectedIndices(
                definition,
                rawBlocks,
                selRoot
              );
              if (selIdx !== null) {
                const oldToNew = new Map<number, number>();
                let nextNewIdx = 0;
                for (let rawI = 0; rawI < rawBlocks.length; rawI += 1) {
                  if (selIdx.has(rawI)) {
                    oldToNew.set(rawI, nextNewIdx);
                    nextNewIdx += 1;
                  }
                }
                const remapPath = (p: readonly number[]): number[] | null => {
                  if (p.length === 0) return [];
                  const mapped = oldToNew.get(p[0]);
                  if (mapped === undefined) return null;
                  return mapped === p[0] ? [...p] : [mapped, ...p.slice(1)];
                };
                if (nextSelection.kind === 'text') {
                  const aPath = remapPath(nextSelection.anchor.path);
                  const fPath = remapPath(nextSelection.focus.path);
                  nextSelection =
                    aPath && fPath
                      ? {
                          ...nextSelection,
                          anchor: { ...nextSelection.anchor, path: aPath },
                          focus: { ...nextSelection.focus, path: fPath },
                        }
                      : null;
                } else if (nextSelection.kind === 'multi-range') {
                  const visibleRanges = [];
                  for (const r of nextSelection.ranges) {
                    const aPath = remapPath(r.anchor.path);
                    const fPath = remapPath(r.focus.path);
                    if (aPath && fPath) {
                      visibleRanges.push({
                        anchor: { ...r.anchor, path: aPath },
                        focus: { ...r.focus, path: fPath },
                      });
                    }
                  }
                  nextSelection =
                    visibleRanges.length === 0
                      ? null
                      : { ...nextSelection, ranges: visibleRanges };
                } else if (nextSelection.kind === 'grid') {
                  const tPath = remapPath(nextSelection.tablePath);
                  nextSelection = tPath
                    ? { ...nextSelection, tablePath: tPath }
                    : null;
                } else if (nextSelection.kind === 'node') {
                  const mappedPaths = nextSelection.paths
                    .map((p) => remapPath(p))
                    .filter((p): p is number[] => p !== null);
                  nextSelection =
                    mappedPaths.length === 0
                      ? null
                      : { ...nextSelection, paths: mappedPaths };
                }
              }
            }
          }
        }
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
    capabilities: [capability],
    key: `lens:${lensName}:${uid}`,
  });

  const isIdentity =
    !isReadOnly &&
    definition.blocks === undefined &&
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
    capability,
    checkWrite,
    definition,
    name: lensName,
    plugin,
    project: projectNodes,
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
  return defineLens({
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
    roots: (rootName) =>
      lenses.every((lens) => isRootAllowed(lens.definition, rootName)),
    ...(scopeTags.length > 0 ? { scopeTags } : {}),
  });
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
    redactUnknownValue(value, globalRe, replacement);

  const redactNodes = (nodes: readonly Descendant[]): Descendant[] =>
    maskInlineLeavesInNodes(nodes, maskFn, replacement, redactProp);

  const readOnly = options.readOnly ?? true;

  return defineLens({
    name: options.name ?? 'sensitivity',
    projectMeta: (meta) =>
      redactProp(meta) as Readonly<Record<string, unknown>>,
    projectNodes: redactNodes,
    projectRecords: (records) =>
      redactProp(records) as Readonly<
        Record<string, Readonly<Record<string, unknown>>>
      >,
    readOnly,
    ...(readOnly
      ? {}
      : {
          blocks: {
            canInsert: (block) =>
              !blockHasMaskedText({ text: { mask: maskFn } }, block),
            canRemove: (block) =>
              !blockHasMaskedText({ text: { mask: maskFn } }, block),
            writable: (block) =>
              !blockHasMaskedText({ text: { mask: maskFn } }, block),
          },
          text: { mask: maskFn, replacement },
        }),
  });
}
