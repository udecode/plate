import { useCallback, useSyncExternalStore } from 'react';

import {
  PathApi,
  RangeApi,
  type Range,
  type Value,
  type DecorationSource,
  type MarkDecoration,
} from '..';
import { rootNodesOf } from '../core/change/document-index';
import { subscribeEditorDOMScope } from '../dom/plugin/dom-editor';
import {
  getSnapshot as editorGetSnapshot,
  toInternalRoot,
} from './editable/runtime-editor-api';
import { canUseNativeViewSelection } from './editable/selection-projected-dom';
import type { ReactRuntimeEditor } from './plugin/react-editor';
import {
  createPliteViewBoundaryRootMap,
  getPliteBoundaryPoint,
  getPliteDescendantAtPath,
  getPliteViewBoundaryOwnerKey,
  resolvePliteViewBoundarySegmentEndpoint,
  type PliteViewBoundaryRangeEndpoint,
  type PliteViewBoundaryRangeSegment,
  type PliteViewBoundaryOwner,
} from './view-boundary-graph';
import {
  isPliteViewSelectionCollapsed,
  readPliteViewSelection,
  subscribePliteViewSelection,
} from './view-selection';

const VIEW_SELECTION_DECORATION_SOURCE_ID = 'core:view-selection';

const VIEW_SELECTION_ATTRIBUTES = Object.freeze({
  'data-editor-view-selection': 'true',
  style: Object.freeze({
    backgroundColor: 'Highlight',
    color: 'HighlightText',
  }),
});
const EMPTY_DECORATIONS = Object.freeze([]) as readonly MarkDecoration[];

const rootPointForSegment = (
  point: Range['anchor'],
  root: PliteViewBoundaryRangeSegment['root']
): Range['anchor'] => ({
  ...(root === 'main' ? {} : { root }),
  offset: point.offset,
  path: [...point.path],
});

const resolveEndpoint = <V extends Value>(
  editor: ReactRuntimeEditor<V>,
  viewRoot: string,
  getRoots: () => ReturnType<typeof createPliteViewBoundaryRootMap>,
  segment: PliteViewBoundaryRangeSegment,
  endpoint: PliteViewBoundaryRangeEndpoint
) => {
  if (endpoint.kind === 'point') {
    return rootPointForSegment(endpoint.point, segment.root);
  }
  if (endpoint.node.text) {
    return rootPointForSegment(
      { offset: endpoint.node.text[endpoint.edge], path: endpoint.node.path },
      endpoint.node.root
    );
  }
  if (endpoint.node.root === viewRoot) {
    const node = getPliteDescendantAtPath(
      rootNodesOf(editorGetSnapshot(editor), 'children'),
      endpoint.node.path
    );
    const point =
      node &&
      getPliteBoundaryPoint(node, [...endpoint.node.path], endpoint.edge);

    return point ? rootPointForSegment(point, endpoint.node.root) : null;
  }

  return resolvePliteViewBoundarySegmentEndpoint(getRoots(), segment, endpoint);
};

const readDecorations = <V extends Value>(
  editor: ReactRuntimeEditor<V>,
  ownerKey: string | null
): readonly MarkDecoration[] => {
  const selection = readPliteViewSelection(editor);

  if (
    !selection ||
    isPliteViewSelectionCollapsed(selection) ||
    canUseNativeViewSelection(editor, selection)
  ) {
    return EMPTY_DECORATIONS;
  }

  const viewRoot = toInternalRoot(editor.read((state) => state.view.root()));
  let cachedRoots: ReturnType<typeof createPliteViewBoundaryRootMap> | null =
    null;
  const getRoots = () =>
    (cachedRoots ??= editor.read((state) => ({
      ...createPliteViewBoundaryRootMap(state.value()),
      [viewRoot]: state.children(),
    })));
  const decorations = selection.segments.parts.flatMap((segment, index) => {
    if (segment.root !== viewRoot || segment.ownerKey !== ownerKey) {
      return [];
    }

    const anchor = resolveEndpoint(
      editor,
      viewRoot,
      getRoots,
      segment,
      segment.start
    );
    const focus = resolveEndpoint(
      editor,
      viewRoot,
      getRoots,
      segment,
      segment.end
    );

    if (!anchor || !focus) return [];

    const range = { anchor, focus };

    if (RangeApi.isCollapsed(range)) return [];

    return [
      Object.freeze({
        attributes: VIEW_SELECTION_ATTRIBUTES,
        key: `${VIEW_SELECTION_DECORATION_SOURCE_ID}:${segment.root}:${
          segment.ownerKey ?? 'main'
        }:${index}`,
        range,
      }),
    ];
  });

  return decorations.length === 0
    ? EMPTY_DECORATIONS
    : Object.freeze(decorations);
};

const getInputKeys = <V extends Value>(
  editor: ReactRuntimeEditor<V>,
  decorations: readonly MarkDecoration[]
) => {
  const snapshot = editorGetSnapshot(editor);

  return decorations.flatMap(({ range }) => {
    const [start] = RangeApi.edges(range);
    const nodeKey = snapshot.index.keyAt(start.path);

    return nodeKey ? [nodeKey] : [];
  });
};

export const createPliteViewSelectionDecorationSource = <V extends Value>(
  editor: ReactRuntimeEditor<V>,
  owner: PliteViewBoundaryOwner | null = null
): DecorationSource<unknown> => {
  const ownerKey = owner ? getPliteViewBoundaryOwnerKey(owner) : null;
  let cachedSelection = readPliteViewSelection(editor);
  let cachedDecorations = readDecorations(editor, ownerKey);
  const resolveDecorations = () => {
    const selection = readPliteViewSelection(editor);

    if (selection !== cachedSelection) {
      cachedSelection = selection;
      cachedDecorations = readDecorations(editor, ownerKey);
    }

    return cachedDecorations;
  };

  return Object.freeze({
    id: VIEW_SELECTION_DECORATION_SOURCE_ID,
    observe: ({ refresh }) => {
      let previousInputKeys = getInputKeys(editor, cachedDecorations);
      const update = (forceInvalidate = false) => {
        cachedSelection = readPliteViewSelection(editor);
        cachedDecorations = readDecorations(editor, ownerKey);
        const nextInputKeys = getInputKeys(editor, cachedDecorations);

        refresh({
          nodeKeys: forceInvalidate
            ? 'all'
            : [...new Set([...previousInputKeys, ...nextInputKeys])],
        });
        previousInputKeys = nextInputKeys;
      };
      update();
      const stopSelection = subscribePliteViewSelection(
        editor,
        (notification) => update(notification?.forceInvalidate)
      );
      const stopDOM = subscribeEditorDOMScope(editor, () => update());
      return () => {
        stopSelection();
        stopDOM();
      };
    },
    read: ({ entry: [, path] }) =>
      resolveDecorations().filter(({ range }) =>
        PathApi.equals(RangeApi.edges(range)[0].path, path)
      ),
  });
};

const getNoViewSelection = () => false;

export const usePliteViewSelectionPresence = (editor: object) => {
  const subscribe = useCallback(
    (listener: () => void) => subscribePliteViewSelection(editor, listener),
    [editor]
  );
  const getSnapshot = useCallback(
    () => readPliteViewSelection(editor) !== null,
    [editor]
  );

  return useSyncExternalStore(subscribe, getSnapshot, getNoViewSelection);
};
