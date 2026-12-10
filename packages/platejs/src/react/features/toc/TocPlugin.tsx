'use client';

import React, {
  type ReactNode,
  type RefObject,
  useCallback,
  useSyncExternalStore,
} from 'react';

import type { NodeKey } from '../../../core';
import { projectEditorView, withMountedPresentation } from '../../../facade';
import { BaseTocPlugin } from '../../../features/toc/lib';
import {
  getPagedBlockLocation,
  subscribePagedBlockLocation,
} from '../../../internal/plugin/pagedLayout.internal';
import {
  createFoldDecorationSource,
  type FoldController,
  type FoldRegionInfo,
  type FoldSnapshot,
  type HoistState,
} from '../../../outline';
import type { PageBlockLocation } from '../../../pagination/react';
import {
  type Editor,
  EditorRoot,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
  type WrapRootProps,
} from '../../core';
import { PlateMountedView } from '../../internal/plate-context';

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL = () => null;
const EMPTY_DECORATIONS = Object.freeze([]);

/** Renderer for a collapsed heading section's block-replace placeholder widget. */
export type TocFoldPlaceholderRenderer = (
  region: FoldRegionInfo,
  controller: FoldController
) => ReactNode;

/**
 * Projects `children` through the current view's active outline hoist lens while
 * preserving Plate's mounted editing area scope (`PlateMountedView`) so caret
 * slots (floating toolbars, slash menus) continue working inside hoisted views.
 */
export function TocHoistLensView({ children, editableRef }: WrapRootProps) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const hoistState = useTocHoistState();
  const activeLens = hoistState?.status === 'active' ? hoistState.lens : null;
  const surfaceEditor = React.useMemo(
    () =>
      activeLens
        ? withMountedPresentation(
            projectEditorView(editor, {
              lens: activeLens,
              root: editor.read.view.root(),
            }),
            editor
          )
        : null,
    [activeLens, editor]
  );

  if (!surfaceEditor) return children;

  return (
    <EditorRoot
      editor={surfaceEditor}
      readOnly={readOnly}
      suppressInstanceWarning
    >
      <PlateMountedView editableRef={editableRef}>{children}</PlateMountedView>
    </EditorRoot>
  );
}

/** React table of contents plugin adapted from `BaseTocPlugin` with view-local heading folding and outline hoisting. */
export const TocPlugin = toReactPlugin(BaseTocPlugin, () => ({
  initialState: {
    renderFoldPlaceholder: null as TocFoldPlaceholderRenderer | null,
  },
  slots: {
    wrapRoot: TocHoistLensView,
  },
})).extend(({ store }) => {
  const reactSources = new WeakMap<
    FoldController,
    ReturnType<typeof createFoldDecorationSource<Editor, ReactNode>>
  >();

  return {
    decorate: {
      read: ({ editor: view, entry }) => {
        if (entry[1].length !== 1) return EMPTY_DECORATIONS;

        const toc = view.plugin(BaseTocPlugin);
        const snap = toc.api.foldSnapshot();

        if (!snap || snap.collapsedIntervals.length === 0) {
          return EMPTY_DECORATIONS;
        }

        const fold = toc.api.foldController();
        let source = reactSources.get(fold);

        if (!source) {
          source = createFoldDecorationSource<Editor, ReactNode>(fold, {
            attributes: {
              'data-editor-outline-fold': 'true',
            },
            id: 'toc-outline-fold',
            renderPlaceholder: (region) =>
              store.get('renderFoldPlaceholder')?.(region, fold) ?? null,
          });
          reactSources.set(fold, source);
        }

        return source.read({ editor: view, entry });
      },
      static: false,
    },
  };
});

/**
 * Subscribe reactively to the current view's outline `FoldSnapshot` owned by
 * `TocPlugin`. Returns `null` when `TocPlugin` is not installed.
 */
export function useTocFoldSnapshot(): FoldSnapshot | null {
  const editor = useEditor();
  const toc = editor.plugin(BaseTocPlugin);
  const { installed } = toc;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed
        ? editor
            .plugin(BaseTocPlugin)
            .api.foldController()
            .subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [editor, installed]
  );

  const getSnapshot = useCallback(
    () =>
      installed
        ? editor.plugin(BaseTocPlugin).api.foldController().snapshot()
        : null,
    [editor, installed]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/**
 * Subscribe reactively to the current view's outline `HoistState` owned by
 * `TocPlugin`. Returns `null` when `TocPlugin` is not installed.
 */
export function useTocHoistState(): HoistState | null {
  const editor = useEditor();
  const toc = editor.plugin(BaseTocPlugin);
  const { installed } = toc;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      installed
        ? editor
            .plugin(BaseTocPlugin)
            .api.hoistController()
            .subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [editor, installed]
  );

  const getSnapshot = useCallback(
    () =>
      installed
        ? editor.plugin(BaseTocPlugin).api.hoistController().snapshot()
        : null,
    [editor, installed]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/**
 * Subscribe reactively to one TOC heading's resolved `PageBlockLocation`
 * (including headings nested inside containers like `details` or `blockquote`).
 * Returns `null` when pagination is inactive or the heading is unplaced.
 */
export function useTocHeadingPage(
  key: NodeKey | null | undefined,
  editableRef?: RefObject<HTMLElement | null>
): PageBlockLocation | null {
  const editor = useEditor();
  const blockKey = useEditorSelector(
    (currentEditor) => {
      if (!key) return null;
      const toc = currentEditor.plugin(BaseTocPlugin);

      return toc.installed ? toc.read.blockKey(key) : key;
    },
    { dependsOn: 'document' }
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!blockKey) return NOOP_SUBSCRIBE();

      return subscribePagedBlockLocation(
        editor,
        blockKey,
        onStoreChange,
        editableRef
      );
    },
    [blockKey, editableRef, editor]
  );

  const getSnapshot = useCallback(
    () =>
      blockKey ? getPagedBlockLocation(editor, blockKey, editableRef) : null,
    [blockKey, editableRef, editor]
  );

  const liveLocation = useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
  const configuredIntrospector = usePluginStore(
    TocPlugin,
    (state) => state.layoutIntrospector
  );

  if (liveLocation) return liveLocation;
  if (!key || !configuredIntrospector) return null;

  return editor
    .plugin(BaseTocPlugin)
    .read.pageOfHeading(key, configuredIntrospector);
}
