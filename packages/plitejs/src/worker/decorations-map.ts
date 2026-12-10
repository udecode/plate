import { jsonEqual } from '../core/change/json';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../core/change/tokens';
import { cloneValue } from '../core/clone';
import {
  createSelectionBookmark,
  mapSelectionBookmark,
  resolveSelectionBookmark,
} from '../core/selection-bookmark';
import type { Decoration } from '../interfaces/decoration';
import type { EditorDocumentValue } from '../interfaces/editor';
import type { Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import type {
  EditorSelection,
  NodeSelection,
  TextSelection,
} from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { readDocumentRootChildren } from '../internal/root-location';
import type { HistoryStep } from './converge';
import type {
  RemoteBlockReplaceDecoration,
  RemoteBlockWidgetDecoration,
  RemoteDecoration,
  RemoteDecorationOwnerState,
  RemoteDecorationPatch,
  RemoteDecorationPatchInput,
  RemoteInlineReplaceDecoration,
  RemoteInlineWidgetDecoration,
} from './types';

/** @internal */
export type DecorationStep = HistoryStep &
  Readonly<{
    afterDoc: JsonEditorValue;
  }>;

/** @internal */
export type RevisionedDecorationItem = Readonly<{
  dec: RemoteDecoration;
  revision: number;
}>;

/** @internal */
export type DecorationOwnerMap = Map<string, RevisionedDecorationItem>;

type DecorationGeometry =
  | Readonly<{
      kind: 'point';
      path: Path;
      root: string;
      topIndex: number;
    }>
  | Readonly<{
      from: Path;
      kind: 'span';
      root: string;
      to: Path;
      topIndex: number;
    }>;

/**
 * Compute an incremental `RemoteDecorationPatch` transitioning `previous`
 * decorations for `owner` to `next`. Returns `null` when unchanged.
 *
 * @internal
 */
const diffRemoteDecorations = (
  owner: string,
  previous: ReadonlyMap<string, RemoteDecoration>,
  next: readonly RemoteDecoration[]
): RemoteDecorationPatch | null => {
  const nextMap = new Map<string, RemoteDecoration>();

  for (const dec of next) {
    nextMap.set(dec.key, dec);
  }

  const upsert: RemoteDecoration[] = [];
  const removeKeys: string[] = [];

  for (const [key, dec] of nextMap) {
    const prev = previous.get(key);

    if (!prev || !jsonEqual(prev, dec)) {
      upsert.push(dec);
    }
  }
  for (const key of previous.keys()) {
    if (!nextMap.has(key)) {
      removeKeys.push(key);
    }
  }

  if (upsert.length === 0 && removeKeys.length === 0) return null;

  if (
    previous.size === 0 ||
    nextMap.size === 0 ||
    upsert.length + removeKeys.length >= nextMap.size
  ) {
    return {
      decorations: [...nextMap.values()],
      mode: 'replace',
      owner,
    };
  }

  return {
    mode: 'patch',
    owner,
    removeKeys,
    upsert,
  };
};

/**
 * Apply a `RemoteDecorationPatchInput` or `RemoteDecorationPatch` to a mutable
 * owner key map, returning the concrete wire patch emitted (or `null` if no-op).
 *
 * @internal
 */
export const applyOwnerPatchToMap = (
  owner: string,
  map: Map<string, RemoteDecoration>,
  input: RemoteDecorationPatchInput,
  maxDecorationsPerOwner: number,
  revision?: number
): RemoteDecorationPatch | null => {
  if (input.mode === 'replace') {
    if (input.decorations.length > maxDecorationsPerOwner) {
      throw new Error(
        `Decoration owner "${owner}" exceeds maxDecorationsPerOwner (${maxDecorationsPerOwner}).`
      );
    }
    const patch = diffRemoteDecorations(owner, map, input.decorations);

    map.clear();
    for (const dec of input.decorations) {
      map.set(dec.key, cloneValue(dec));
    }

    if (!patch) return null;

    return revision === undefined ? patch : { ...patch, revision };
  }

  // Validate prospective owner size BEFORE mutating map so a limit throw
  // never leaves host state ahead of connected clients.
  const removeSet = new Set<string>(input.removeKeys);
  const upsertKeys = new Set<string>();

  if (input.upsert) {
    for (const dec of input.upsert) {
      upsertKeys.add(dec.key);
    }
  }
  let prospectiveSize = map.size;

  for (const key of removeSet) {
    if (map.has(key) && !upsertKeys.has(key)) {
      prospectiveSize -= 1;
    }
  }
  for (const key of upsertKeys) {
    if (!map.has(key)) {
      prospectiveSize += 1;
    }
  }
  if (prospectiveSize > maxDecorationsPerOwner) {
    throw new Error(
      `Decoration owner "${owner}" exceeds maxDecorationsPerOwner (${maxDecorationsPerOwner}).`
    );
  }

  const upsert: RemoteDecoration[] = [];
  const removeKeys: string[] = [];

  if (input.removeKeys) {
    for (const key of input.removeKeys) {
      if (map.delete(key)) {
        removeKeys.push(key);
      }
    }
  }
  if (input.upsert) {
    for (const dec of input.upsert) {
      const prev = map.get(dec.key);

      if (!prev || !jsonEqual(prev, dec)) {
        const cloned = cloneValue(dec);

        map.set(dec.key, cloned);
        upsert.push(cloned);
      }
    }
  }

  if (upsert.length === 0 && removeKeys.length === 0) return null;

  return {
    mode: 'patch',
    owner,
    removeKeys,
    ...(revision === undefined ? {} : { revision }),
    upsert,
  };
};

/**
 * Merge a newly produced `RemoteDecorationPatch` into an existing pending
 * unacked patch for the same owner (ack-coalesced backpressure). Returns `null`
 * when the patches belong to different host revisions and cannot be collapsed
 * without losing coordinate provenance.
 *
 * @internal
 */
export const mergeDecorationPatches = (
  existing: RemoteDecorationPatch | undefined,
  incoming: RemoteDecorationPatch
): RemoteDecorationPatch | null => {
  if (!existing || incoming.mode === 'replace') {
    return incoming;
  }

  if (existing.revision !== incoming.revision) {
    return null;
  }

  if (existing.mode === 'replace') {
    const map = new Map<string, RemoteDecoration>();

    for (const dec of existing.decorations) {
      map.set(dec.key, dec);
    }
    for (const key of incoming.removeKeys) {
      map.delete(key);
    }
    for (const dec of incoming.upsert) {
      map.set(dec.key, dec);
    }

    return {
      decorations: [...map.values()],
      mode: 'replace',
      owner: incoming.owner,
      ...(incoming.revision === undefined
        ? {}
        : { revision: incoming.revision }),
    };
  }

  const upsertMap = new Map<string, RemoteDecoration>();
  const removeSet = new Set<string>(existing.removeKeys);

  for (const dec of existing.upsert) {
    upsertMap.set(dec.key, dec);
  }
  for (const key of incoming.removeKeys) {
    upsertMap.delete(key);
    removeSet.add(key);
  }
  for (const dec of incoming.upsert) {
    removeSet.delete(dec.key);
    upsertMap.set(dec.key, dec);
  }

  return {
    mode: 'patch',
    owner: incoming.owner,
    removeKeys: [...removeSet],
    ...(incoming.revision === undefined ? {} : { revision: incoming.revision }),
    upsert: [...upsertMap.values()],
  };
};

const pathsEqual = (a: Path, b: Path): boolean =>
  a.length === b.length && a.every((v, i) => v === b[i]);

const parentPathsEqual = (a: Path, b: Path): boolean => {
  if (a.length !== b.length || a.length === 0) return false;
  for (let i = 0; i < a.length - 1; i += 1) {
    if (a[i] !== b[i]) return false;
  }

  return true;
};

const isCollapsedRange = (range: Range): boolean =>
  range.anchor.offset === range.focus.offset &&
  range.anchor.root === range.focus.root &&
  pathsEqual(range.anchor.path, range.focus.path);

const sameParentBlock = (doc: JsonEditorValue, a: Point, b: Point): boolean => {
  if ((a.root ?? 'main') !== (b.root ?? 'main')) return false;
  if (a.path.length < 2 || b.path.length < 2) return false;
  if (a.path.length !== b.path.length) return false;

  const rootNodes = readDocumentRootChildren(doc, a.root ?? 'main');

  if (!rootNodes) return false;

  for (let i = 0; i < a.path.length - 1; i += 1) {
    if (a.path[i] !== b.path[i]) return false;
  }

  return true;
};

const mapSelectionThroughSteps = (
  initialSelection: EditorSelection,
  steps: readonly DecorationStep[],
  deletion: 'drop' | 'nearest' = 'nearest'
): EditorSelection | null => {
  if (steps.length === 0) return initialSelection;

  const firstStep = getDefined(steps[0]);
  let bookmark = createSelectionBookmark(
    firstStep.baseDoc as EditorDocumentValue,
    initialSelection
  );

  if (!bookmark) return null;

  for (const step of steps) {
    bookmark = mapSelectionBookmark(bookmark, step.change, {
      base: step.baseDoc as EditorDocumentValue,
      deletion,
    });
    if (!bookmark) return null;
  }

  const finalDoc = getDefined(steps.at(-1)).afterDoc as EditorDocumentValue;

  return resolveSelectionBookmark(finalDoc, bookmark);
};

const mapRangeThroughSteps = (
  range: Range,
  steps: readonly DecorationStep[]
): Range | null => {
  const initial: TextSelection = {
    anchor: range.anchor,
    focus: range.focus,
    kind: 'text',
  };
  const resolved = mapSelectionThroughSteps(initial, steps);

  if (!resolved || resolved.kind !== 'text') return null;

  return { anchor: resolved.anchor, focus: resolved.focus };
};

const mapPointThroughSteps = (
  point: Point,
  steps: readonly DecorationStep[]
): Point | null => {
  const initial: TextSelection = {
    anchor: point,
    focus: point,
    kind: 'text',
  };
  const resolved = mapSelectionThroughSteps(initial, steps, 'drop');

  if (!resolved || resolved.kind !== 'text') return null;

  return resolved.anchor;
};

const mapBlockPathThroughSteps = (
  path: Path,
  root: string | undefined,
  steps: readonly DecorationStep[]
): Path | null => {
  const initial: NodeSelection = {
    anchorPath: path,
    focusPath: path,
    kind: 'node',
    mode: 'block',
    paths: [path],
    ...(root === undefined ? {} : { root }),
  };
  const resolved = mapSelectionThroughSteps(initial, steps, 'drop');

  if (!resolved || resolved.kind !== 'node' || resolved.paths.length === 0) {
    return null;
  }

  return resolved.paths[0] ?? null;
};

/**
 * Map a single `RemoteDecoration` forward through confirmed + pending
 * `DecorationStep`s, returning `null` if its target was deleted or violated a
 * structural decoration invariant (e.g. inline replace split across blocks, or
 * block replace `[from..to]` no longer contiguous siblings).
 *
 * @internal
 */
export const mapRemoteDecorationThroughSteps = (
  dec: RemoteDecoration,
  steps: readonly DecorationStep[]
): RemoteDecoration | null => {
  if (steps.length === 0) return dec;

  const finalDoc = getDefined(steps.at(-1)).afterDoc;
  const kind = dec.kind ?? 'mark';

  switch (kind) {
    case 'mark': {
      const mark = dec as Extract<RemoteDecoration, { kind?: 'mark' }>;
      const mapped = mapRangeThroughSteps(mark.range, steps);

      if (!mapped) return null;
      if (!isCollapsedRange(mark.range) && isCollapsedRange(mapped)) {
        return null;
      }

      return { ...mark, range: mapped };
    }
    case 'atomic': {
      const atomic = dec as Extract<RemoteDecoration, { kind: 'atomic' }>;
      const mapped = mapRangeThroughSteps(atomic.range, steps);

      if (!mapped || isCollapsedRange(mapped)) return null;

      return { ...atomic, range: mapped };
    }
    case 'node': {
      const nodeDec = dec as Extract<RemoteDecoration, { kind: 'node' }>;
      const mapped = mapBlockPathThroughSteps(nodeDec.at, nodeDec.root, steps);

      if (!mapped) return null;

      return { ...nodeDec, at: mapped };
    }
    case 'widget': {
      const widgetDec = dec as
        | RemoteBlockWidgetDecoration
        | RemoteInlineWidgetDecoration;

      if (widgetDec.block === true) {
        const mapped = mapBlockPathThroughSteps(
          widgetDec.at,
          widgetDec.root,
          steps
        );

        if (!mapped) return null;

        return { ...widgetDec, at: mapped };
      }

      const mapped = mapPointThroughSteps(widgetDec.at, steps);

      if (!mapped) return null;

      return { ...widgetDec, at: mapped };
    }
    case 'replace': {
      const replaceDec = dec as
        | RemoteBlockReplaceDecoration
        | RemoteInlineReplaceDecoration;

      if (replaceDec.block === true) {
        const mappedFrom = mapBlockPathThroughSteps(
          replaceDec.from,
          replaceDec.root,
          steps
        );

        if (!mappedFrom) return null;

        if (replaceDec.to === undefined) {
          return { ...replaceDec, from: mappedFrom };
        }

        const mappedTo = mapBlockPathThroughSteps(
          replaceDec.to,
          replaceDec.root,
          steps
        );

        if (
          !mappedTo ||
          !parentPathsEqual(mappedFrom, mappedTo) ||
          getDefined(mappedFrom.at(-1)) > getDefined(mappedTo.at(-1))
        ) {
          return null;
        }

        return { ...replaceDec, from: mappedFrom, to: mappedTo };
      }

      const mapped = mapRangeThroughSteps(replaceDec.range, steps);

      if (
        !mapped ||
        isCollapsedRange(mapped) ||
        !sameParentBlock(finalDoc, mapped.anchor, mapped.focus)
      ) {
        return null;
      }

      return { ...replaceDec, range: mapped };
    }
    default: {
      return null;
    }
  }
};

const getBlockIdAtPath = (
  doc: JsonEditorValue,
  path: Path,
  root?: string
): string | null => {
  const rootNodes = readDocumentRootChildren(doc, root ?? 'main');

  if (!rootNodes || path.length === 0) return null;

  let current: JsonNode | undefined = rootNodes[getDefined(path[0])];
  let lastBlockId: string | null = null;

  for (let i = 0; i < path.length; i += 1) {
    if (!current || !isElementNode(current)) break;
    if (typeof current.id === 'string' && current.id.length > 0) {
      lastBlockId = current.id;
    }
    if (i + 1 < path.length) {
      current = current.children[getDefined(path[i + 1])];
    }
  }

  return lastBlockId;
};

const subtreeHasBlockId = (
  node: JsonNode | undefined,
  blockIds: ReadonlySet<string>
): boolean => {
  if (!node || !isElementNode(node)) return false;
  if (typeof node.id === 'string' && blockIds.has(node.id)) return true;
  for (const child of node.children) {
    if (subtreeHasBlockId(child, blockIds)) return true;
  }

  return false;
};

const spanIntersectsComposingScope = (
  doc: JsonEditorValue,
  pathA: Path,
  pathB: Path,
  decRoot: string,
  blockIds: ReadonlySet<string>
): boolean => {
  const idA = getBlockIdAtPath(doc, pathA, decRoot);
  const idB = getBlockIdAtPath(doc, pathB, decRoot);

  if (
    (idA !== null && blockIds.has(idA)) ||
    (idB !== null && blockIds.has(idB))
  ) {
    return true;
  }

  const topA = pathA[0];
  const topB = pathB[0];

  if (topA === undefined || topB === undefined || topA === topB) return false;

  const rootChildren = readDocumentRootChildren(doc, decRoot);

  if (!rootChildren) return false;

  const lo = Math.min(topA, topB);
  const hi = Math.max(topA, topB);

  for (let i = lo; i <= hi; i += 1) {
    if (subtreeHasBlockId(rootChildren[i], blockIds)) {
      return true;
    }
  }

  return false;
};

/** @internal */
export const decorationGeometryOf = (
  dec: Decoration<any> | RemoteDecoration
): DecorationGeometry => {
  const kind = dec.kind ?? 'mark';

  if (kind === 'node') {
    const d = dec as { at: Path; root?: string };

    return {
      kind: 'point',
      path: d.at,
      root: d.root ?? 'main',
      topIndex: d.at[0] ?? 0,
    };
  }
  if (kind === 'widget') {
    const widgetDec = dec as
      | RemoteBlockWidgetDecoration
      | RemoteInlineWidgetDecoration;

    if (widgetDec.block === true) {
      return {
        kind: 'point',
        path: widgetDec.at,
        root: widgetDec.root ?? 'main',
        topIndex: widgetDec.at[0] ?? 0,
      };
    }

    return {
      kind: 'point',
      path: widgetDec.at.path,
      root: widgetDec.at.root ?? 'main',
      topIndex: widgetDec.at.path[0] ?? 0,
    };
  }
  if (kind === 'replace') {
    const replaceDec = dec as
      | RemoteBlockReplaceDecoration
      | RemoteInlineReplaceDecoration;

    if (replaceDec.block === true) {
      return {
        from: replaceDec.from,
        kind: 'span',
        root: replaceDec.root ?? 'main',
        to: replaceDec.to ?? replaceDec.from,
        topIndex: replaceDec.from[0] ?? 0,
      };
    }

    return {
      from: replaceDec.range.anchor.path,
      kind: 'span',
      root: replaceDec.range.anchor.root ?? 'main',
      to: replaceDec.range.focus.path,
      topIndex: replaceDec.range.anchor.path[0] ?? 0,
    };
  }

  const { range } = dec as { range: Range };

  return {
    from: range.anchor.path,
    kind: 'span',
    root: range.anchor.root ?? 'main',
    to: range.focus.path,
    topIndex: range.anchor.path[0] ?? 0,
  };
};

/** @internal */
export const decorationIntersectsComposingScope = (
  dec: Decoration<any> | RemoteDecoration,
  doc: JsonEditorValue,
  blockIds: ReadonlySet<string>,
  root: string
): boolean => {
  const geom = decorationGeometryOf(dec);

  if (geom.root !== root) return false;
  if (geom.kind === 'point') {
    const id = getBlockIdAtPath(doc, geom.path, geom.root);

    return id !== null && blockIds.has(id);
  }

  return spanIntersectsComposingScope(
    doc,
    geom.from,
    geom.to,
    geom.root,
    blockIds
  );
};

/**
 * Compact stored decoration items whose revision is about to fall outside a
 * history ring, advancing each affected item directly to `currentRevision` so
 * subsequent commits pay zero compaction cost until the next full ring wrap.
 *
 * @internal
 */
export const compactDecorationOwnersBeforeEviction = (
  owners: Map<string, DecorationOwnerMap>,
  historySteps: readonly DecorationStep[],
  dropCount: number,
  currentRevision: number
): void => {
  if (owners.size === 0 || dropCount <= 0 || historySteps.length === 0) {
    return;
  }

  const firstOldRev = getDefined(historySteps[0]).revision;
  const targetRev =
    dropCount < historySteps.length
      ? getDefined(historySteps[dropCount]).revision - 1
      : currentRevision;

  for (const [owner, ownerMap] of [...owners]) {
    for (const [key, item] of [...ownerMap]) {
      if (item.revision >= targetRev) continue;
      if (item.revision + 1 < firstOldRev) {
        ownerMap.delete(key);
        continue;
      }

      const startIdx = item.revision + 1 - firstOldRev;
      const mapped = mapRemoteDecorationThroughSteps(
        item.dec,
        historySteps.slice(startIdx)
      );

      if (mapped) {
        ownerMap.set(key, { dec: mapped, revision: currentRevision });
      } else {
        ownerMap.delete(key);
      }
    }
    if (ownerMap.size === 0) {
      owners.delete(owner);
    }
  }
};

/**
 * Map every stored item in `ownerMap` forward to `currentRevision` in place,
 * pruning any items whose target was deleted and returning the flat map.
 *
 * @internal
 */
export const advanceOwnerDecorationsToRevision = (
  ownerMap: DecorationOwnerMap,
  currentRevision: number,
  getForwardStepsSince: (
    fromRevision: number
  ) => readonly DecorationStep[] | null,
  stepsCache = new Map<number, readonly DecorationStep[] | null>()
): Map<string, RemoteDecoration> => {
  const flatMap = new Map<string, RemoteDecoration>();

  for (const [key, item] of [...ownerMap]) {
    if (item.revision === currentRevision) {
      flatMap.set(key, item.dec);
      continue;
    }
    if (item.revision > currentRevision) continue;

    let steps = stepsCache.get(item.revision);

    if (steps === undefined && !stepsCache.has(item.revision)) {
      steps = getForwardStepsSince(item.revision);
      stepsCache.set(item.revision, steps);
    }
    const mapped = steps
      ? mapRemoteDecorationThroughSteps(item.dec, steps)
      : null;

    if (mapped) {
      ownerMap.set(key, { dec: mapped, revision: currentRevision });
      flatMap.set(key, mapped);
    } else {
      ownerMap.delete(key);
    }
  }

  return flatMap;
};

/** @internal */
export const snapshotDecorations = (
  owners: ReadonlyMap<string, DecorationOwnerMap>,
  currentRevision: number,
  getForwardStepsSince: (
    hostRevision: number
  ) => readonly DecorationStep[] | null
): readonly RemoteDecorationOwnerState[] => {
  const result: RemoteDecorationOwnerState[] = [];
  const stepsCache = new Map<number, readonly DecorationStep[] | null>();

  for (const [owner, map] of owners) {
    if (map.size === 0) continue;
    const flat = advanceOwnerDecorationsToRevision(
      map,
      currentRevision,
      getForwardStepsSince,
      stepsCache
    );

    if (flat.size > 0) {
      result.push({
        decorations: [...flat.values()],
        owner,
        revision: currentRevision,
      });
    }
  }

  return result;
};
