import { isEditor } from '../editor/is-editor';
import type {
  AnyEditor as Editor,
  EditorDocumentValue,
  NamedRootKey,
  RootKey,
} from '../interfaces/editor';
import { PathApi, type Path } from '../interfaces/path';
import type { Point } from '../interfaces/point';
import type { Range } from '../interfaces/range';
import {
  type EditorSelection,
  type GridCellSelection,
  type NodeSelectionMode,
  type Selection,
  SelectionApi,
  type SelectionAssociation,
} from '../interfaces/selection';
import {
  isDocumentRootKey,
  MAIN_ROOT_KEY,
  readDocumentRootChildren,
} from '../internal/root-location';
import { type DocumentChange, valueRootIndex } from './change/document-change';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
  type JsonPoint,
} from './change/tokens';
import { isTextBearingElement } from './change/v4/apply';
import { getValueIdLookup } from './change/v4/lower';
import { locateV4StreamPointInIndex } from './change/v4/map-point';
import { cloneFrozen } from './clone';
import { getEditorRuntimeRoot } from './editor-runtime';
import { isFillElementId } from './element-id';
import { getValueRecords, hasRecord } from './record-store';
import { mapSelectionBookmarkCore } from './selection-bookmark-map';
import {
  filterRecordSelectionIds,
  matchCanonicalNodePath,
  pickNearestSurvivingIndex,
  resolveSurvivingNodeEndpoints,
} from './selection-helpers';
import { assertSelectionSupported } from './selection-protocol';

/** Serializable, snapshot-free anchor for one text point. */
export type SelectionPointBookmark = Readonly<{
  /** Boundary preference when two adjacent leaves share one V4 stream offset. */
  affinity?: SelectionAssociation;
  /** Durable non-`fill.*` element ID of the containing text-bearing host. */
  elementId?: string;
  /** UTF-16 stream offset inside `elementId`. */
  offset?: number;
  /** Document token position inside the bookmark's root. */
  pos?: number;
}>;

/** Serializable, snapshot-free anchor for one element node or grid cell. */
export type SelectionNodeBookmark = Readonly<{
  /** Durable non-`fill.*` element ID of the target node. */
  elementId?: string;
  /** Opening token position of the target node inside the bookmark's root. */
  pos?: number;
}>;

/** Serializable text-range pair inside a `MultiRangeSelection` bookmark. */
export type SelectionRangeBookmark = Readonly<{
  anchor: SelectionPointBookmark;
  focus: SelectionPointBookmark;
}>;

/**
 * Pure-JSON, snapshot-free durable bookmark for any `EditorSelection` arm.
 * Maps across `DocumentChange` transactions (CRDT sync, `#3` branches, `#14`
 * undo/replay) and resolves back to a validated `EditorSelection | null`.
 */
export type SelectionBookmark =
  | Readonly<{
      affinity?: SelectionAssociation;
      anchor: SelectionPointBookmark;
      focus: SelectionPointBookmark;
      kind: 'text';
      marks?: Readonly<Record<string, unknown>>;
      root?: NamedRootKey;
    }>
  | Readonly<{
      anchor: SelectionNodeBookmark;
      focus: SelectionNodeBookmark;
      kind: 'node';
      mode: NodeSelectionMode;
      nodes: readonly [SelectionNodeBookmark, ...SelectionNodeBookmark[]];
      root?: NamedRootKey;
    }>
  | Readonly<{
      kind: 'multi-range';
      primaryIndex: number;
      ranges: readonly [
        SelectionRangeBookmark,
        SelectionRangeBookmark,
        ...SelectionRangeBookmark[],
      ];
      root?: NamedRootKey;
    }>
  | Readonly<{
      anchorCell: SelectionNodeBookmark;
      focusCell: SelectionNodeBookmark;
      kind: 'grid';
      root?: NamedRootKey;
    }>
  | Readonly<{
      anchorId: string;
      focusId: string;
      ids: readonly [string, ...string[]];
      kind: 'record';
      recordSet: string;
    }>;

/** Options for mapping a `SelectionBookmark` through a `DocumentChange`. */
export type MapSelectionBookmarkOptions = Readonly<{
  association?: SelectionAssociation;
  /**
   * Source document before `change`. Required when `change` is an unbound V4
   * `DocumentChange` (matching `DocumentChange.mapPosition`), and recommended
   * whenever V4 structural steps (`join_nodes`, `remove_node`, `move_node`,
   * `unwrap_inline`) run on a bound change.
   */
  base?: EditorDocumentValue;
  deletion?: 'drop' | 'nearest';
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (
  value: Record<string, unknown>,
  keys: readonly string[]
) => {
  const keySet = new Set(keys);

  return Object.keys(value).every((key) => keySet.has(key));
};

const isNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const isDurableElementId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && !isFillElementId(value);

const isValidRootField = (value: unknown): value is NamedRootKey | undefined =>
  value === undefined ||
  (typeof value === 'string' &&
    value !== MAIN_ROOT_KEY &&
    isDocumentRootKey(value));

const isValidPointBookmark = (
  value: unknown
): value is SelectionPointBookmark => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['affinity', 'elementId', 'offset', 'pos'])
  ) {
    return false;
  }

  const hasId = value.elementId !== undefined;
  const hasOffset = value.offset !== undefined;
  const hasPos = value.pos !== undefined;

  if (hasId !== hasOffset) return false;
  if (!hasId && !hasPos) return false;
  if (
    hasId &&
    (!isDurableElementId(value.elementId) ||
      !isNonNegativeSafeInt(value.offset))
  ) {
    return false;
  }
  if (hasPos && !isNonNegativeSafeInt(value.pos)) return false;
  if (
    value.affinity !== undefined &&
    value.affinity !== 'backward' &&
    value.affinity !== 'forward'
  ) {
    return false;
  }

  return true;
};

const isValidNodeBookmark = (
  value: unknown
): value is SelectionNodeBookmark => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['elementId', 'pos'])) {
    return false;
  }

  const hasId = value.elementId !== undefined;
  const hasPos = value.pos !== undefined;

  if (!hasId && !hasPos) return false;
  if (hasId && !isDurableElementId(value.elementId)) return false;
  if (hasPos && !isNonNegativeSafeInt(value.pos)) return false;

  return true;
};

const isValidRangeBookmark = (
  value: unknown
): value is SelectionRangeBookmark =>
  isRecord(value) &&
  hasOnlyKeys(value, ['anchor', 'focus']) &&
  isValidPointBookmark(value.anchor) &&
  isValidPointBookmark(value.focus);

/** Type guard validating a serialized pure-JSON `SelectionBookmark`. */
export const isSelectionBookmark = (
  value: unknown
): value is SelectionBookmark => {
  if (!isRecord(value) || typeof value.kind !== 'string') return false;

  switch (value.kind) {
    case 'text': {
      return (
        hasOnlyKeys(value, [
          'affinity',
          'anchor',
          'focus',
          'kind',
          'marks',
          'root',
        ]) &&
        isValidRootField(value.root) &&
        isValidPointBookmark(value.anchor) &&
        isValidPointBookmark(value.focus) &&
        (value.affinity === undefined ||
          value.affinity === 'backward' ||
          value.affinity === 'forward') &&
        (value.marks === undefined || isRecord(value.marks))
      );
    }

    case 'node': {
      return (
        hasOnlyKeys(value, [
          'anchor',
          'focus',
          'kind',
          'mode',
          'nodes',
          'root',
        ]) &&
        isValidRootField(value.root) &&
        (value.mode === 'block' || value.mode === 'object') &&
        isValidNodeBookmark(value.anchor) &&
        isValidNodeBookmark(value.focus) &&
        Array.isArray(value.nodes) &&
        value.nodes.length >= 1 &&
        (value.mode !== 'object' || value.nodes.length === 1) &&
        value.nodes.every((entry) => isValidNodeBookmark(entry))
      );
    }

    case 'multi-range': {
      return (
        hasOnlyKeys(value, ['kind', 'primaryIndex', 'ranges', 'root']) &&
        isValidRootField(value.root) &&
        Array.isArray(value.ranges) &&
        value.ranges.length >= 2 &&
        isNonNegativeSafeInt(value.primaryIndex) &&
        value.primaryIndex < value.ranges.length &&
        value.ranges.every((entry) => isValidRangeBookmark(entry))
      );
    }

    case 'grid': {
      return (
        hasOnlyKeys(value, ['anchorCell', 'focusCell', 'kind', 'root']) &&
        isValidRootField(value.root) &&
        isValidNodeBookmark(value.anchorCell) &&
        isValidNodeBookmark(value.focusCell)
      );
    }

    case 'record': {
      return SelectionApi.isRecord(value);
    }

    default: {
      return false;
    }
  }
};

const readDocumentTarget = (
  target: Editor | EditorDocumentValue
): Readonly<{
  editor: Editor | null;
  fallbackRoot: RootKey;
  value: JsonEditorValue;
}> => {
  if (isEditor(target)) {
    return {
      editor: target,
      fallbackRoot: getEditorRuntimeRoot(target),
      value: target.read.value(),
    };
  }

  return {
    editor: null,
    fallbackRoot: MAIN_ROOT_KEY,
    value: target,
  };
};

const capturePointBookmark = (
  value: JsonEditorValue,
  root: RootKey,
  point: Point
): SelectionPointBookmark | null => {
  const index = valueRootIndex(value, root);
  let pos: number;

  try {
    pos = index.positionAt(point);
  } catch {
    return null;
  }

  const v4 = locateV4StreamPointInIndex(index, root, point);
  const durableId = v4 && isDurableElementId(v4.id) ? v4.id : undefined;

  let affinity: SelectionAssociation | undefined;

  if (durableId !== undefined && point.offset === 0 && point.path.length >= 2) {
    const leafIndex = point.path.at(-1);

    if (leafIndex !== undefined && leafIndex > 0) {
      const host = index.find(point.path.slice(0, -1));

      if (
        host &&
        isElementNode(host) &&
        isTextNode(host.children[leafIndex - 1])
      ) {
        affinity = 'forward';
      }
    }
  }

  return Object.freeze({
    ...(affinity === undefined ? {} : { affinity }),
    ...(durableId === undefined || !v4
      ? {}
      : { elementId: durableId, offset: v4.offset }),
    pos,
  });
};

const captureNodeBookmark = (
  value: JsonEditorValue,
  root: RootKey,
  path: Path
): SelectionNodeBookmark | null => {
  const index = valueRootIndex(value, root);
  const node = index.find(path);

  if (!node) return null;

  let pos: number;

  try {
    pos = index.nodeRange(path).from;
  } catch {
    return null;
  }

  const durableId =
    isElementNode(node) && isDurableElementId(node.id) ? node.id : undefined;

  return Object.freeze({
    ...(durableId === undefined ? {} : { elementId: durableId }),
    pos,
  });
};

/**
 * Captures a snapshot-free pure-JSON `SelectionBookmark` from a live `Editor`
 * or an `EditorDocumentValue` and explicit `Selection`.
 */
export const createSelectionBookmark = (
  target: Editor | EditorDocumentValue,
  selection?: Selection
): SelectionBookmark | null => {
  const { editor, fallbackRoot, value } = readDocumentTarget(target);
  const resolvedSelection =
    selection !== undefined
      ? selection
      : editor
        ? editor.read.selection.value()
        : null;

  if (!resolvedSelection || !SelectionApi.isSelection(resolvedSelection)) {
    return null;
  }

  const explicitRoot = SelectionApi.root(resolvedSelection);
  const root: RootKey = explicitRoot ?? fallbackRoot;
  const rootProp = root === MAIN_ROOT_KEY ? ({} as const) : ({ root } as const);

  switch (resolvedSelection.kind) {
    case 'text': {
      const anchor = capturePointBookmark(
        value,
        root,
        resolvedSelection.anchor
      );
      const focus = capturePointBookmark(value, root, resolvedSelection.focus);

      if (!anchor || !focus) return null;

      const isCollapsed =
        resolvedSelection.anchor.offset === resolvedSelection.focus.offset &&
        PathApi.equals(
          resolvedSelection.anchor.path,
          resolvedSelection.focus.path
        );

      return Object.freeze({
        ...(resolvedSelection.affinity === undefined
          ? {}
          : { affinity: resolvedSelection.affinity }),
        anchor,
        focus,
        kind: 'text',
        ...(isCollapsed && resolvedSelection.marks !== undefined
          ? { marks: cloneFrozen(resolvedSelection.marks) }
          : {}),
        ...rootProp,
      });
    }

    case 'node': {
      const nodes: SelectionNodeBookmark[] = [];

      for (const path of resolvedSelection.paths) {
        const entry = captureNodeBookmark(value, root, path);

        if (!entry) return null;
        nodes.push(entry);
      }

      const anchor = captureNodeBookmark(
        value,
        root,
        resolvedSelection.anchorPath
      );
      const focus = captureNodeBookmark(
        value,
        root,
        resolvedSelection.focusPath
      );
      const first = nodes[0];

      if (!first || !anchor || !focus) return null;

      const frozenNodes: readonly [
        SelectionNodeBookmark,
        ...SelectionNodeBookmark[],
      ] = Object.freeze([first, ...nodes.slice(1)]);

      return Object.freeze({
        anchor,
        focus,
        kind: 'node',
        mode: resolvedSelection.mode,
        nodes: frozenNodes,
        ...rootProp,
      });
    }

    case 'multi-range': {
      const ranges: SelectionRangeBookmark[] = [];

      for (const range of resolvedSelection.ranges) {
        const anchor = capturePointBookmark(value, root, range.anchor);
        const focus = capturePointBookmark(value, root, range.focus);

        if (!anchor || !focus) return null;
        ranges.push(Object.freeze({ anchor, focus }));
      }

      if (ranges.length < 2) return null;

      return Object.freeze({
        kind: 'multi-range',
        primaryIndex: resolvedSelection.primaryIndex,
        ranges: Object.freeze(ranges) as readonly [
          SelectionRangeBookmark,
          SelectionRangeBookmark,
          ...SelectionRangeBookmark[],
        ],
        ...rootProp,
      });
    }

    case 'grid': {
      const anchorCell = captureNodeBookmark(
        value,
        root,
        resolvedSelection.anchorCellPath
      );
      const focusCell = captureNodeBookmark(
        value,
        root,
        resolvedSelection.focusCellPath
      );

      if (!anchorCell || !focusCell) return null;

      return Object.freeze({
        anchorCell,
        focusCell,
        kind: 'grid',
        ...rootProp,
      });
    }

    case 'record': {
      return SelectionApi.records(
        resolvedSelection.recordSet,
        resolvedSelection.ids,
        {
          anchorId: resolvedSelection.anchorId,
          focusId: resolvedSelection.focusId,
        }
      );
    }

    default: {
      const _exhaustive: never = resolvedSelection;

      return _exhaustive;
    }
  }
};

/**
 * Maps a `SelectionBookmark` forward through a `DocumentChange`.
 *
 * For unbound V4 `DocumentChange`s (`DocumentChange.fromJSON(...)`, `#14`
 * `LocalOplog` entries), `options.base` is required (matching
 * `DocumentChange.mapPosition`). Bound changes map directly without requiring
 * `options.base`, clearing the ID leg if base-dependent V4 structural ops run
 * without `options.base` so the two legs never diverge.
 */
export const mapSelectionBookmark = (
  bookmark: SelectionBookmark,
  change: DocumentChange,
  options: MapSelectionBookmarkOptions = {}
): SelectionBookmark | null => {
  if (!isSelectionBookmark(bookmark)) {
    throw new Error('Invalid selection bookmark.');
  }

  return mapSelectionBookmarkCore(bookmark, change, options);
};

const findElementByIdInRoot = (
  value: JsonEditorValue,
  root: RootKey,
  targetId: string
): Readonly<{ node: JsonElementNode; path: Path }> | null => {
  const lookup = getValueIdLookup(value);

  if (lookup) {
    const hit = lookup(targetId);

    if (!hit || hit.root !== root) return null;

    const index = valueRootIndex(value, root);
    const node = index.find(hit.path);

    return node && isElementNode(node) ? { node, path: hit.path } : null;
  }

  const children = readDocumentRootChildren(value, root);

  if (!children) return null;

  const walk = (
    nodes: readonly JsonNode[],
    prefix: Path
  ): Readonly<{ node: JsonElementNode; path: Path }> | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];

      if (!child || !isElementNode(child)) continue;

      const path = [...prefix, i];

      if (child.id === targetId) return { node: child, path };

      const nested = walk(child.children, path);

      if (nested) return nested;
    }

    return null;
  };

  return walk(children, []);
};

const resolveBookmarkStreamOffset = (
  hostNode: JsonElementNode,
  hostPath: Path,
  offset: number,
  affinity?: SelectionAssociation
): JsonPoint | null => {
  if (!isTextBearingElement(hostNode)) return null;

  let cursor = 0;
  let lastTextIndex = -1;
  let lastTextLength = 0;

  for (let i = 0; i < hostNode.children.length; i += 1) {
    const child = hostNode.children[i];

    if (isTextNode(child)) {
      const end = cursor + child.text.length;

      if (offset >= cursor && offset <= end) {
        if (
          affinity === 'forward' &&
          offset === end &&
          i + 1 < hostNode.children.length &&
          isTextNode(hostNode.children[i + 1])
        ) {
          return {
            offset: 0,
            path: [...hostPath, i + 1],
          };
        }

        return {
          offset: offset - cursor,
          path: [...hostPath, i],
        };
      }
      lastTextIndex = i;
      lastTextLength = child.text.length;
      cursor = end;
    } else {
      cursor += 1;
    }
  }

  if (lastTextIndex !== -1) {
    return {
      offset: lastTextLength,
      path: [...hostPath, lastTextIndex],
    };
  }

  return null;
};

const resolvePointBookmark = (
  value: JsonEditorValue,
  root: RootKey,
  includeRoot: boolean,
  bookmark: SelectionPointBookmark
): Point | null => {
  const index = valueRootIndex(value, root);

  if (bookmark.elementId !== undefined && bookmark.offset !== undefined) {
    const hit = findElementByIdInRoot(value, root, bookmark.elementId);

    // Never silently fall back to a stale `pos` when a durable `elementId` is missing.
    if (!hit) return null;

    if (bookmark.pos !== undefined) {
      const posPoint =
        index.pointAt(bookmark.pos, bookmark.affinity === 'forward' ? 1 : -1) ??
        index.pointAt(bookmark.pos, bookmark.affinity === 'forward' ? -1 : 1);

      if (posPoint) {
        const posV4 = locateV4StreamPointInIndex(index, root, posPoint);

        if (
          posV4 &&
          posV4.id === bookmark.elementId &&
          posV4.offset === bookmark.offset
        ) {
          return Object.freeze({
            offset: posPoint.offset,
            path: Object.freeze([...posPoint.path]),
            ...(includeRoot ? { root } : {}),
          });
        }
      }
    }

    const resolved = resolveBookmarkStreamOffset(
      hit.node,
      hit.path,
      bookmark.offset,
      bookmark.affinity
    );

    if (!resolved) return null;

    return Object.freeze({
      offset: resolved.offset,
      path: Object.freeze(resolved.path),
      ...(includeRoot ? { root } : {}),
    });
  }

  if (bookmark.pos === undefined) return null;

  const clampedPos = Math.max(0, Math.min(index.length, bookmark.pos));
  const resolved =
    index.pointAt(clampedPos, bookmark.affinity === 'forward' ? 1 : -1) ??
    index.pointAt(clampedPos, bookmark.affinity === 'forward' ? -1 : 1);

  if (!resolved) return null;

  return Object.freeze({
    offset: resolved.offset,
    path: Object.freeze([...resolved.path]),
    ...(includeRoot ? { root } : {}),
  });
};

const resolveNodeBookmark = (
  value: JsonEditorValue,
  root: RootKey,
  bookmark: SelectionNodeBookmark
): Path | null => {
  if (bookmark.elementId !== undefined) {
    const hit = findElementByIdInRoot(value, root, bookmark.elementId);

    // Never silently fall back to a stale `pos` when a durable `elementId` is missing.
    return hit ? hit.path : null;
  }

  if (bookmark.pos === undefined) return null;

  const index = valueRootIndex(value, root);
  const hit = index.nodeStartingAt(bookmark.pos);

  return hit ? [...hit.path] : null;
};

/**
 * Resolves a `SelectionBookmark` against a live `Editor` or detached
 * `EditorDocumentValue`, returning a canonical `EditorSelection` or `null` if
 * the bookmarked target no longer exists or is invalid against the schema.
 */
export const resolveSelectionBookmark = (
  target: Editor | EditorDocumentValue,
  bookmark: SelectionBookmark
): EditorSelection | null => {
  if (!isSelectionBookmark(bookmark)) return null;

  const { editor, fallbackRoot, value } = readDocumentTarget(target);
  const root: RootKey =
    bookmark.kind === 'record' ? fallbackRoot : (bookmark.root ?? fallbackRoot);
  const finalize = (
    candidate: EditorSelection | null
  ): EditorSelection | null => {
    if (!candidate) return null;
    if (!editor) return candidate;

    try {
      assertSelectionSupported(
        editor,
        candidate,
        value as unknown as EditorDocumentValue,
        root
      );

      return candidate;
    } catch {
      return null;
    }
  };

  if (bookmark.kind === 'record') {
    const store = getValueRecords(value);

    return finalize(
      filterRecordSelectionIds(bookmark, (id) =>
        hasRecord(store, bookmark.recordSet, id)
      )
    );
  }

  const includeRoot = bookmark.root !== undefined;

  if (!readDocumentRootChildren(value, root)) return null;

  switch (bookmark.kind) {
    case 'text': {
      const anchor = resolvePointBookmark(
        value,
        root,
        includeRoot,
        bookmark.anchor
      );
      const focus = resolvePointBookmark(
        value,
        root,
        includeRoot,
        bookmark.focus
      );

      if (!anchor || !focus) return null;

      const isCollapsed =
        anchor.offset === focus.offset &&
        PathApi.equals(anchor.path, focus.path);

      return finalize(
        SelectionApi.text(
          { anchor, focus },
          {
            ...(bookmark.affinity === undefined
              ? {}
              : { affinity: bookmark.affinity }),
            ...(isCollapsed && bookmark.marks !== undefined
              ? { marks: bookmark.marks }
              : {}),
          }
        )
      );
    }

    case 'node': {
      const paths: Path[] = [];

      for (const entry of bookmark.nodes) {
        const resolved = resolveNodeBookmark(value, root, entry);

        if (resolved) paths.push(resolved);
      }

      const first = paths[0];

      if (!first) return null;

      const rootOpt = includeRoot ? { root } : {};
      const canonical = SelectionApi.nodes([first, ...paths.slice(1)], {
        mode: 'block',
        ...rootOpt,
      });
      const sameNodeBookmark = (
        left: SelectionNodeBookmark,
        right: SelectionNodeBookmark
      ) => left.elementId === right.elementId && left.pos === right.pos;
      const anchorIndex = bookmark.nodes.findIndex((entry) =>
        sameNodeBookmark(entry, bookmark.anchor)
      );
      const focusIndex = bookmark.nodes.findIndex((entry) =>
        sameNodeBookmark(entry, bookmark.focus)
      );
      const backward =
        anchorIndex !== -1 && focusIndex !== -1 && anchorIndex > focusIndex;
      const anchorPath = matchCanonicalNodePath(
        canonical.paths,
        resolveNodeBookmark(value, root, bookmark.anchor)
      );
      const focusPath = matchCanonicalNodePath(
        canonical.paths,
        resolveNodeBookmark(value, root, bookmark.focus)
      );
      const endpoints = resolveSurvivingNodeEndpoints(
        canonical.paths,
        anchorPath,
        focusPath,
        backward
      );
      const selected = SelectionApi.nodes(canonical.paths, {
        anchorPath: endpoints.anchor,
        focusPath: endpoints.focus,
        mode: canonical.paths.length === 1 ? bookmark.mode : 'block',
        ...rootOpt,
      });

      return finalize(selected);
    }

    case 'multi-range': {
      const resolvedEntries: Array<
        Readonly<{ origIndex: number; range: Range }>
      > = [];

      for (let index = 0; index < bookmark.ranges.length; index += 1) {
        const entry = bookmark.ranges[index];
        const anchor = resolvePointBookmark(
          value,
          root,
          includeRoot,
          entry.anchor
        );
        const focus = resolvePointBookmark(
          value,
          root,
          includeRoot,
          entry.focus
        );

        if (anchor && focus) {
          resolvedEntries.push({ origIndex: index, range: { anchor, focus } });
        }
      }

      if (resolvedEntries.length === 0) return null;

      const primaryIndex = pickNearestSurvivingIndex(
        resolvedEntries,
        bookmark.primaryIndex
      );

      const ranges = resolvedEntries.map((entry) => entry.range) as [
        Range,
        ...Range[],
      ];

      return finalize(SelectionApi.multiRange(ranges, { primaryIndex }));
    }

    case 'grid': {
      const anchorCellPath = resolveNodeBookmark(
        value,
        root,
        bookmark.anchorCell
      );
      const focusCellPath = resolveNodeBookmark(
        value,
        root,
        bookmark.focusCell
      );

      if (!anchorCellPath && !focusCellPath) return null;

      const rootOpt = includeRoot ? { root } : {};

      if (
        anchorCellPath !== null &&
        focusCellPath !== null &&
        anchorCellPath.length >= 3 &&
        focusCellPath.length === anchorCellPath.length &&
        PathApi.equals(anchorCellPath.slice(0, -2), focusCellPath.slice(0, -2))
      ) {
        const candidate: GridCellSelection = SelectionApi.grid({
          anchorCellPath,
          focusCellPath,
          ...rootOpt,
        });

        const verified = finalize(candidate);

        if (verified) return verified;
      }

      // If one endpoint disappeared or moved to another grid, clamp to the surviving cell.
      for (const survivor of [anchorCellPath, focusCellPath]) {
        if (!survivor || survivor.length < 3) continue;
        const clamped = finalize(
          SelectionApi.grid({
            anchorCellPath: survivor,
            focusCellPath: survivor,
            ...rootOpt,
          })
        );

        if (clamped) return clamped;
      }

      return null;
    }

    default: {
      const _exhaustive: never = bookmark;

      return _exhaustive;
    }
  }
};
