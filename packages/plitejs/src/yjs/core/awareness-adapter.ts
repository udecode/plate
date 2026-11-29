import * as Y from 'yjs';

import { withStoredAuthoredRead } from '../../core/authored-runtime';
import type { NodeList } from '../../core/change/document-index';
import { registerEditorViewLifetimeCleanup } from '../../core/editor-view-lifetime';
import { notifyObservers } from '../../core/lifecycle-error';
import { toInternalRoot as normalizeRootKey } from '../../core/public-root';
import { getSetSite } from '../../core/public-state';
import { settleRange } from '../../core/set-root';
import type { Anchor, Descendant, Point, Range } from '../../index';
import { NodeApi, RangeApi } from '../../index';
import { readNamedRootChildren } from '../../internal/root-location';
import {
  createYjsAwarenessSelection,
  yjsAwarenessSelectionsEqual,
} from './awareness';
import {
  readYjsAwarenessRelativeSelection,
  type YjsAwarenessRelativeSelection,
} from './awareness-relative-selection';
import type { YjsEditor } from './editor-types';
import { areJsonLikeValuesEqual } from './json-equality';
import { isRecord } from './record';
import {
  yjsRelativePositionToPoint,
  yjsRelativeRangesEqual,
} from './selection';
import type {
  YjsAwarenessChange,
  YjsAwarenessLike,
  YjsAwarenessState,
  YjsRemoteCursor,
  YjsRemoteCursorData,
} from './types';

type YjsAwarenessAdapterOptions<TCursorData extends YjsRemoteCursorData> = {
  readonly awareness: YjsAwarenessLike;
  readonly canSyncSelection: () => boolean;
  readonly editor: YjsEditor;
  readonly childrenFor?: (root: string) => NodeList<Descendant>;
  readonly withRootIndex?: <T>(root: string, read: () => T) => T;
  readonly rootFor: (root: string) => Y.XmlElement | null;
  readonly validateCursorData: (value: unknown) => value is TCursorData;
};

export type YjsRemoteCursorCacheMetrics = Readonly<{
  clientDecodeCount: number;
  clientPublicationCount: number;
  cursorResolutionPassCount: number;
  endpointConversionCount: number;
  fullFallbackCount: number;
  idsPublicationCount: number;
}>;

export type YjsAwarenessAdapter<
  TCursorData extends YjsRemoteCursorData = YjsRemoteCursorData,
> = {
  readonly claimSelection: () => void;
  readonly forView: (view: YjsEditor) => YjsAwarenessAdapter<TCursorData>;
  readonly clearSelection: () => void;
  readonly currentSelection: () => Range | null;
  readonly destroy: () => void;
  readonly getMetrics: () => YjsRemoteCursorCacheMetrics;
  readonly handleAwarenessChange: (event: YjsAwarenessChange) => void;
  readonly publishMappedRoots: (
    roots: ReadonlySet<string>,
    options?: Readonly<{ fallbackRoots?: ReadonlySet<string> }>
  ) => void;
  readonly publishOwnedSelection: () => void;
  readonly rebuild: () => void;
  readonly remoteCursor: (
    clientId: number
  ) => YjsRemoteCursor<TCursorData> | null;
  readonly remoteCursorIds: () => readonly number[];
  readonly remoteCursors: () => ReadonlyArray<YjsRemoteCursor<TCursorData>>;
  readonly setCursorData: (data: TCursorData | null) => void;
  readonly syncSelection: () => void;
  readonly subscribeCursor: (
    clientId: number,
    listener: () => void
  ) => () => void;
  readonly subscribeCursors: (listener: () => void) => () => void;
  readonly subscribeIds: (listener: () => void) => () => void;
};

type CachedCursor<TCursorData extends YjsRemoteCursorData> = {
  anchor: Anchor<Point> | null;
  cursor: YjsRemoteCursor<TCursorData>;
  focus: Anchor<Point> | null;
  rawSelection: YjsAwarenessRelativeSelection | null;
};

const EMPTY_CLIENT_IDS = Object.freeze([]) as readonly number[];
const EMPTY_CURSORS = Object.freeze([]) as readonly YjsRemoteCursor[];

const getSortedAwarenessClientIds = (
  awareness: YjsAwarenessLike,
  localClientId: number
): readonly number[] => {
  const clientIds: number[] = [];

  for (const clientId of awareness.getStates().keys()) {
    if (clientId !== localClientId) clientIds.push(clientId);
  }

  if (clientIds.length > 1) clientIds.sort((a, b) => a - b);

  return clientIds;
};

const readRemoteCursorRecordData = <TCursorData extends YjsRemoteCursorData>(
  state: YjsAwarenessState,
  field: string,
  validate: (value: unknown) => value is TCursorData
): TCursorData | undefined => {
  const data = state[field];

  return isRecord(data) && validate(data) ? data : undefined;
};

const areRelativeSelectionsEqual = (
  left: CachedCursor<YjsRemoteCursorData>['rawSelection'],
  right: CachedCursor<YjsRemoteCursorData>['rawSelection']
) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.root === right.root &&
    yjsRelativeRangesEqual(left.range, right.range));

const areCursorDataEqual = (
  left: YjsRemoteCursorData | undefined,
  right: YjsRemoteCursorData | undefined
) =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    areJsonLikeValuesEqual(left, right));

const withRoot = (point: Point, root: string): Point =>
  root === 'main' ? point : { ...point, root };

const createRemoteCursor = <TCursorData extends YjsRemoteCursorData>(
  clientId: number,
  selection: Range | null,
  data: TCursorData | undefined
): YjsRemoteCursor<TCursorData> =>
  Object.freeze({
    clientId,
    ...(data === undefined ? {} : { data }),
    selection,
  });

const notify = (
  editor: YjsEditor,
  listeners: ReadonlySet<() => void> | undefined
) => {
  notifyObservers(
    editor,
    listeners,
    'snapshot-listener',
    (listener) => listener(),
    'yjs'
  );
};

export const createYjsAwarenessAdapter = <
  TCursorData extends YjsRemoteCursorData = YjsRemoteCursorData,
>({
  awareness,
  canSyncSelection,
  editor,
  rootFor,
  childrenFor = (root) =>
    root === 'main'
      ? editor.read.children()
      : (readNamedRootChildren(editor.read.value().roots, root) ?? []),
  withRootIndex = (_root, read) => read(),
  validateCursorData,
}: YjsAwarenessAdapterOptions<TCursorData>): YjsAwarenessAdapter<TCursorData> => {
  const cursorListeners = new Map<number, Set<() => void>>();
  const cursors = new Map<number, CachedCursor<TCursorData>>();
  const cursorsListeners = new Set<() => void>();
  const idsListeners = new Set<() => void>();
  const viewAdapters = new WeakMap<
    YjsEditor,
    YjsAwarenessAdapter<TCursorData>
  >();
  let cursorIdSet = new Set<number>();
  let cursorIds = EMPTY_CLIENT_IDS;
  let cursorList: ReadonlyArray<YjsRemoteCursor<TCursorData>> | null =
    EMPTY_CURSORS as ReadonlyArray<YjsRemoteCursor<TCursorData>>;
  let selectionOwner: object | null = null;
  let publishOwnedSelection: (() => void) | null = null;
  const metrics = {
    clientDecodeCount: 0,
    clientPublicationCount: 0,
    cursorResolutionPassCount: 0,
    endpointConversionCount: 0,
    fullFallbackCount: 0,
    idsPublicationCount: 0,
  };

  const currentSelection = (): Range | null => editor.read.selection();

  const getLocalAwarenessClientId = (): number => awareness.doc.clientID;

  const isValidYjsSelectionPoint = (point: Range['anchor']): boolean => {
    const root = rootFor(normalizeRootKey(point.root));

    if (root === null) return false;

    let nodes = childrenFor(normalizeRootKey(point.root));
    let node: Descendant | undefined;
    for (const [index, child] of point.path.entries()) {
      node = nodes.at(child);
      if (index < point.path.length - 1) {
        if (!NodeApi.isElement(node)) return false;
        nodes = node.children;
      }
    }
    return (
      NodeApi.isText(node) &&
      point.offset >= 0 &&
      point.offset <= node.text.length
    );
  };

  const sanitizeYjsSelection = (range: Range): Range | null => {
    if (
      normalizeRootKey(range.anchor.root) !== normalizeRootKey(range.focus.root)
    ) {
      return null;
    }

    return isValidYjsSelectionPoint(range.anchor) &&
      isValidYjsSelectionPoint(range.focus)
      ? range
      : null;
  };

  const releaseCursorAnchors = (cursor: CachedCursor<TCursorData>) => {
    cursor.anchor?.release();
    if (cursor.focus !== cursor.anchor) cursor.focus?.release();
    cursor.anchor = null;
    cursor.focus = null;
  };

  const resolveRelativePoint = (
    root: Y.XmlElement,
    rootKey: string,
    position: Y.RelativePosition
  ): Point | null => {
    metrics.endpointConversionCount += 1;
    const point = withRootIndex(rootKey, () =>
      yjsRelativePositionToPoint(root, position, childrenFor(rootKey))
    );

    return point ? withRoot(point, rootKey) : null;
  };

  const anchorCursorEnd = (
    point: Point,
    position: Y.RelativePosition,
    root: string
  ) =>
    editor.anchor(point, {
      association: position.assoc < 0 ? 'backward' : 'forward',
      deletion: 'drop',
      ...(root === 'main' ? {} : { root }),
    });

  const resolveSelection = (
    rawSelection: CachedCursor<TCursorData>['rawSelection']
  ): Readonly<{
    anchor: Anchor<Point> | null;
    focus: Anchor<Point> | null;
    selection: Range | null;
  }> => {
    if (!rawSelection) {
      return { anchor: null, focus: null, selection: null };
    }

    metrics.cursorResolutionPassCount += 1;
    const root = rootFor(rawSelection.root);

    if (!root) return { anchor: null, focus: null, selection: null };

    try {
      const sameEndpoint = Y.compareRelativePositions(
        rawSelection.range.anchor,
        rawSelection.range.focus
      );
      const anchorPoint = resolveRelativePoint(
        root,
        rawSelection.root,
        rawSelection.range.anchor
      );
      const resolvedFocus = sameEndpoint
        ? anchorPoint
        : resolveRelativePoint(
            root,
            rawSelection.root,
            rawSelection.range.focus
          );

      if (!anchorPoint || !resolvedFocus) {
        return { anchor: null, focus: null, selection: null };
      }
      // A teammate's range across two members shows in the anchor's member.
      // The focus anchor tracks the settled point, so a later mapping keeps
      // the range there without settling it again.
      const settled = settleRange(
        getSetSite(editor),
        { anchor: anchorPoint, focus: resolvedFocus },
        rawSelection.root
      );

      if (!settled) return { anchor: null, focus: null, selection: null };
      const focusPoint = settled.focus;

      const anchor = anchorCursorEnd(
        anchorPoint,
        rawSelection.range.anchor,
        rawSelection.root
      );
      const focus = sameEndpoint
        ? anchor
        : anchorCursorEnd(
            focusPoint,
            rawSelection.range.focus,
            rawSelection.root
          );

      return {
        anchor,
        focus,
        selection: { anchor: anchorPoint, focus: focusPoint },
      };
    } catch {
      return { anchor: null, focus: null, selection: null };
    }
  };

  const setCursorSelection = (
    cached: CachedCursor<TCursorData>,
    selection: Range | null,
    anchor: Anchor<Point> | null,
    focus: Anchor<Point> | null
  ) => {
    releaseCursorAnchors(cached);
    cached.anchor = anchor;
    cached.focus = focus;

    if (
      cached.cursor.selection === selection ||
      (cached.cursor.selection &&
        selection &&
        RangeApi.equals(cached.cursor.selection, selection))
    ) {
      return false;
    }

    cached.cursor = createRemoteCursor(
      cached.cursor.clientId,
      selection,
      cached.cursor.data
    );

    return true;
  };

  const removeCursor = (remoteClientId: number) => {
    const cached = cursors.get(remoteClientId);

    if (!cached) return false;

    releaseCursorAnchors(cached);
    cursors.delete(remoteClientId);

    return true;
  };

  const decodeClient = (remoteClientId: number) => {
    if (remoteClientId === getLocalAwarenessClientId()) {
      return removeCursor(remoteClientId);
    }

    const state = awareness.getStates().get(remoteClientId);

    if (!state) return removeCursor(remoteClientId);

    metrics.clientDecodeCount += 1;
    const data = readRemoteCursorRecordData(state, 'data', validateCursorData);
    const saved = state.selection;
    let rawSelection: CachedCursor<TCursorData>['rawSelection'] = null;
    try {
      rawSelection = readYjsAwarenessRelativeSelection(saved);
    } catch {
      rawSelection = null;
    }
    const current = cursors.get(remoteClientId);

    if (!current) {
      const resolved = resolveSelection(rawSelection);

      cursors.set(remoteClientId, {
        anchor: resolved.anchor,
        cursor: createRemoteCursor(remoteClientId, resolved.selection, data),
        focus: resolved.focus,
        rawSelection,
      });

      return true;
    }

    const selectionChanged = !areRelativeSelectionsEqual(
      current.rawSelection,
      rawSelection
    );
    const dataChanged = !areCursorDataEqual(current.cursor.data, data);

    if (!selectionChanged && !dataChanged) return false;

    if (selectionChanged) {
      const resolved = resolveSelection(rawSelection);

      releaseCursorAnchors(current);
      current.anchor = resolved.anchor;
      current.focus = resolved.focus;
      current.rawSelection = rawSelection;
      current.cursor = createRemoteCursor(
        remoteClientId,
        resolved.selection,
        data
      );
    } else {
      current.cursor = createRemoteCursor(
        remoteClientId,
        current.cursor.selection,
        data
      );
    }

    return true;
  };

  const publish = (changedClientIds: ReadonlySet<number>) => {
    if (changedClientIds.size === 0) return;

    const idsChanged =
      cursors.size !== cursorIdSet.size ||
      [...changedClientIds].some(
        (changedClientId) =>
          cursors.has(changedClientId) !== cursorIdSet.has(changedClientId)
      );

    if (idsChanged) {
      const nextIds = [...cursors.keys()].sort((a, b) => a - b);

      cursorIds = Object.freeze(nextIds);
      cursorIdSet = new Set(nextIds);
      metrics.idsPublicationCount += 1;
    }

    cursorList = null;
    metrics.clientPublicationCount += changedClientIds.size;

    for (const remoteClientId of changedClientIds) {
      const listeners = cursorListeners.get(remoteClientId);

      notify(editor, listeners);
    }
    if (idsChanged) notify(editor, idsListeners);
    notify(editor, cursorsListeners);
  };

  const rebuild = () => {
    const changedClientIds = new Set(cursors.keys());

    for (const cached of cursors.values()) releaseCursorAnchors(cached);
    cursors.clear();

    for (const remoteClientId of getSortedAwarenessClientIds(
      awareness,
      getLocalAwarenessClientId()
    )) {
      decodeClient(remoteClientId);
      changedClientIds.add(remoteClientId);
    }

    publish(changedClientIds);
  };

  const handleAwarenessChange = (event: YjsAwarenessChange) => {
    const changedClientIds = new Set<number>();

    for (const remoteClientId of event.removed) {
      if (removeCursor(remoteClientId)) changedClientIds.add(remoteClientId);
    }
    for (const remoteClientId of new Set([...event.added, ...event.updated])) {
      if (decodeClient(remoteClientId)) changedClientIds.add(remoteClientId);
    }

    publish(changedClientIds);
  };

  const publishMappedRoots = (
    roots: ReadonlySet<string>,
    options: Readonly<{ fallbackRoots?: ReadonlySet<string> }> = {}
  ) => {
    const changedClientIds = new Set<number>();

    for (const root of roots) {
      const rootCursors = [...cursors.values()].filter(
        (cached) => cached.rawSelection?.root === root
      );
      const ordinary = rootCursors;
      let fallback = options.fallbackRoots?.has(root) ?? false;
      const mapped = new Map<
        CachedCursor<TCursorData>,
        Readonly<{ anchor: Point; focus: Point }>
      >();

      if (!fallback) {
        try {
          for (const cached of ordinary) {
            const anchor = cached.anchor?.resolve() ?? null;
            const focus = cached.focus?.resolve() ?? null;

            if (!anchor || !focus) {
              fallback = true;
              break;
            }
            mapped.set(cached, { anchor, focus });
          }
        } catch {
          fallback = true;
        }
      }

      if (fallback && ordinary.length > 0) {
        metrics.fullFallbackCount += 1;

        for (const cached of ordinary) {
          const resolved = resolveSelection(cached.rawSelection);

          if (
            setCursorSelection(
              cached,
              resolved.selection,
              resolved.anchor,
              resolved.focus
            )
          ) {
            changedClientIds.add(cached.cursor.clientId);
          }
        }
        continue;
      }

      for (const [cached, range] of mapped) {
        const selection = settleRange(getSetSite(editor), range, root);

        if (!selection) {
          if (setCursorSelection(cached, null, null, null)) {
            changedClientIds.add(cached.cursor.clientId);
          }
          continue;
        }
        if (selection.focus !== range.focus && cached.rawSelection) {
          if (cached.focus !== cached.anchor) cached.focus?.release();
          cached.focus = anchorCursorEnd(
            selection.focus,
            cached.rawSelection.range.focus,
            root
          );
        }
        if (
          cached.cursor.selection === null ||
          !RangeApi.equals(cached.cursor.selection, selection)
        ) {
          cached.cursor = createRemoteCursor(
            cached.cursor.clientId,
            selection,
            cached.cursor.data
          );
          changedClientIds.add(cached.cursor.clientId);
        }
      }
    }

    publish(changedClientIds);
  };

  let ownsSelectionField = false;
  const clearSelectionField = (): void => {
    const localState = awareness.getLocalState();

    if (
      localState !== null &&
      'selection' in localState &&
      localState.selection !== null
    ) {
      awareness.setLocalStateField('selection', null);
    }
  };

  const setLocalStateFieldIfChanged = (field: string, value: unknown): void => {
    const localState = awareness.getLocalState();

    if (
      localState !== null &&
      field in localState &&
      areJsonLikeValuesEqual(localState[field], value)
    ) {
      return;
    }

    awareness.setLocalStateField(field, value);
  };

  const setCursorData = (data: TCursorData | null): void => {
    if (data !== null && !validateCursorData(data)) {
      throw new Error('Yjs cursor data does not match its configured schema.');
    }
    setLocalStateFieldIfChanged('data', data);
  };

  const writeSelection = (view: YjsEditor): void => {
    // Peers decode stored places, which a preview shows at its own.
    const selection = withStoredAuthoredRead(view, () => view.read.selection());

    const nextRange =
      selection === null || selection === undefined
        ? null
        : sanitizeYjsSelection(selection);
    const rootKey =
      nextRange === null ? 'main' : normalizeRootKey(nextRange.anchor.root);
    const root = rootFor(rootKey);
    const nextSelection =
      nextRange === null || root === null
        ? null
        : withRootIndex(rootKey, () =>
            createYjsAwarenessSelection(
              root,
              rootKey,
              nextRange,
              childrenFor(rootKey)
            )
          );
    const currentAwarenessSelection = awareness.getLocalState()?.selection;

    if (
      !yjsAwarenessSelectionsEqual(currentAwarenessSelection, nextSelection)
    ) {
      awareness.setLocalStateField('selection', nextSelection);
    }
    ownsSelectionField = true;
  };

  const subscribe = (listeners: Set<() => void>, listener: () => void) => {
    listeners.add(listener);

    return () => listeners.delete(listener);
  };

  const readCursor = (
    remoteClientId: number
  ): YjsRemoteCursor<TCursorData> | null =>
    cursors.get(remoteClientId)?.cursor ?? null;

  rebuild();

  const createSelectionMethods = (view: YjsEditor) => {
    const token = {};
    const publishSelection = () => writeSelection(view);
    const claimSelection = () => {
      selectionOwner = token;
      publishOwnedSelection = publishSelection;
    };

    return {
      claimSelection,
      clearSelection: () => {
        claimSelection();
        clearSelectionField();
      },
      syncSelection: () => {
        claimSelection();
        if (canSyncSelection()) publishSelection();
      },
      releaseSelection: () => {
        if (selectionOwner !== token) return;

        selectionOwner = null;
        publishOwnedSelection = null;
        clearSelectionField();
      },
    };
  };

  const rootSelection = createSelectionMethods(editor);

  const adapter: YjsAwarenessAdapter<TCursorData> = {
    claimSelection: rootSelection.claimSelection,
    forView(view) {
      if (view === editor) return adapter;
      const previous = viewAdapters.get(view);
      if (previous) return previous;
      const selection = createSelectionMethods(view);
      registerEditorViewLifetimeCleanup(view, selection.releaseSelection);
      const scoped = Object.freeze<YjsAwarenessAdapter<TCursorData>>({
        ...adapter,
        claimSelection: selection.claimSelection,
        clearSelection: selection.clearSelection,
        currentSelection: () => view.read.selection(),
        syncSelection: selection.syncSelection,
      });
      viewAdapters.set(view, scoped);
      return scoped;
    },
    clearSelection: rootSelection.clearSelection,
    currentSelection,
    destroy() {
      if (ownsSelectionField) clearSelectionField();
      selectionOwner = null;
      publishOwnedSelection = null;
      for (const cached of cursors.values()) releaseCursorAnchors(cached);
      cursors.clear();
      cursorIdSet.clear();
      cursorListeners.clear();
      cursorsListeners.clear();
      idsListeners.clear();
    },
    getMetrics: () => Object.freeze({ ...metrics }),
    handleAwarenessChange,
    publishMappedRoots,
    publishOwnedSelection: () => {
      if (selectionOwner !== null && canSyncSelection()) {
        publishOwnedSelection?.();
      }
    },
    rebuild,
    remoteCursor: readCursor,
    remoteCursorIds: () => cursorIds,
    remoteCursors: () => {
      if (cursorList === null) {
        cursorList = Object.freeze(
          cursorIds.flatMap((id) => {
            const cursor = cursors.get(id)?.cursor;

            return cursor ? [cursor] : [];
          })
        );
      }

      return cursorList;
    },
    setCursorData,
    subscribeCursor(remoteClientId, listener) {
      const listeners = cursorListeners.get(remoteClientId) ?? new Set();

      listeners.add(listener);
      cursorListeners.set(remoteClientId, listeners);

      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) cursorListeners.delete(remoteClientId);
      };
    },
    subscribeCursors: (listener) => subscribe(cursorsListeners, listener),
    subscribeIds: (listener) => subscribe(idsListeners, listener),
    syncSelection: rootSelection.syncSelection,
  };
  return adapter;
};
