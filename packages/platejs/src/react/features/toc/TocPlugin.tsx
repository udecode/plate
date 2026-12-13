'use client';

import React, {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { NodeKey } from '../../../core';
import { projectEditorView, withMountedPresentation } from '../../../facade';
import {
  BaseTocPlugin,
  type Heading,
  readTocHeadings,
} from '../../../features/toc/lib';
import {
  readTocFoldDecorationsWithPlaceholder,
  resolveTocHeadingBlockKey,
  subscribeExistingTocOutline,
} from '../../../features/toc/lib/tocOutline.internal';
import {
  getPagedBlockLocation,
  subscribePagedBlockLocation,
} from '../../../internal/plugin/pagedLayout.internal';
import type {
  FoldController,
  FoldRegionInfo,
  FoldSnapshot,
  HoistState,
} from '../../../outline';
import type { PageBlockLocation } from '../../../pagination/react';
import {
  type Editor,
  EditorRoot,
  NavigationFeedbackPlugin,
  toReactPlugin,
  useEditor,
  useEditorEditableElement,
  useEditorReadOnly,
  useEditorScrollElement,
  useEditorSelector,
  useOptionalEditor,
  usePluginStore,
  type ViewElementAttributes,
  type WrapRootProps,
} from '../../core';
import { PlateMountedView } from '../../internal/plate-context';

const NOOP_SUBSCRIBE = () => () => {};
const GET_NULL = () => null;
const EMPTY_DECORATIONS = Object.freeze([]);
const EMPTY_HEADINGS: readonly Heading[] = Object.freeze([]);
const MISSING_TOC_EDITOR_ERROR =
  'TOC hooks require an active Plate editor or an explicit editor argument.';

const SCROLL_CLEAR_KEYS = new Set([
  ' ',
  'ArrowDown',
  'ArrowUp',
  'End',
  'Home',
  'PageDown',
  'PageUp',
]);

const sameTocHeadings = (
  previous: readonly Heading[],
  next: readonly Heading[]
): boolean =>
  previous === next ||
  (previous.length === next.length &&
    previous.every(
      (item, index) =>
        item.key === next[index]?.key &&
        item.level === next[index]?.level &&
        item.pageNumber === next[index]?.pageNumber &&
        item.title === next[index]?.title
    ));

const isElementHiddenForScrollSpy = (element: HTMLElement): boolean => {
  if (!element.isConnected) return true;
  if (
    typeof element.checkVisibility === 'function' &&
    !element.checkVisibility({ visibilityProperty: true })
  ) {
    return true;
  }
  if (element.closest('[hidden]')) return true;
  if (
    typeof window !== 'undefined' &&
    typeof window.getComputedStyle === 'function'
  ) {
    const style = window.getComputedStyle(element);

    if (style.display === 'none' || style.visibility === 'hidden') return true;
  }

  return false;
};

const resolveScrollContainerElement = (
  scrollContainer:
    | HTMLElement
    | RefObject<HTMLElement | null>
    | null
    | undefined,
  fallback: HTMLElement | null
): HTMLElement | null => {
  if (scrollContainer === undefined) return fallback;
  if (scrollContainer === null) return null;

  return 'current' in scrollContainer
    ? scrollContainer.current
    : scrollContainer;
};

/** Renderer for a collapsed heading section's block-replace placeholder widget. */
export type TocFoldPlaceholderRenderer = (
  region: FoldRegionInfo,
  controller: FoldController
) => ReactNode;

/** Options for `navigateToTocHeading`. */
export type TocNavigationOptions = Readonly<{
  /** Scroll behavior override. Defaults to `'auto'` under reduced motion, otherwise `'smooth'`. */
  behavior?: ScrollBehavior;
  /** Attributes applied by `NavigationFeedbackPlugin.api.flashTarget`, or `null` to skip flashing. */
  flashAttributes?: ViewElementAttributes | null;
  /** Whether to scroll the heading into view (default `true`). */
  scroll?: boolean;
  /** Top scroll margin in pixels (default `80`). */
  topOffset?: number;
}>;

/** Options for `useTocActiveHeading`. */
export type TocActiveHeadingOptions = Readonly<{
  /** Explicit editor or root view to observe (defaults to active `useEditor()`). */
  editor?: Editor;
  /** Pause scroll/resize listeners while hidden (default `true`). */
  enabled?: boolean;
  /** Default flash attributes forwarded by the returned `navigate` helper. */
  flashAttributes?: ViewElementAttributes | null;
  /** Scroll container element or ref (defaults to `useEditorScrollElement(editor)`). */
  scrollContainer?: HTMLElement | RefObject<HTMLElement | null> | null;
  /** Top activation threshold and default scroll margin in pixels (default `80`). */
  topOffset?: number;
}>;

/** Return value of `useTocActiveHeading`. */
export type TocActiveHeadingResult = Readonly<{
  /** Currently active visible heading key, or `null` when no listed heading is visible. */
  activeKey: NodeKey | null;
  /** Pins `key` as active until manual user scroll/input and navigates to it with the hook's editor and offset. */
  navigate: (key: NodeKey, options?: TocNavigationOptions) => boolean;
}>;

/**
 * Reveals collapsed ancestors (Details, folded outline sections, or out-of-section
 * hoists on non-lens hosts), scrolls to the heading respecting reduced motion, and
 * flashes it when `NavigationFeedbackPlugin` is installed.
 *
 * Returns `true` when `key` was accepted for navigation (scrolling and flashing may
 * run on the next animation frame when reveal mounts new DOM), or `false` when `key`
 * cannot be resolved in `editor`.
 */
export function navigateToTocHeading(
  editor: Editor,
  key: NodeKey,
  options?: TocNavigationOptions
): boolean {
  const scroll = options?.scroll ?? true;
  const topOffset = options?.topOffset ?? 80;
  const flashAttributes = options?.flashAttributes;
  const revealed = editor.api.dom.reveal(key);

  if (!revealed && !editor.read.nodes.get(key)) return false;

  const navigate = () => {
    const entry = editor.read.nodes.get(key);

    if (!entry) return;

    if (scroll) {
      const view = editor.api.dom.resolveWindow() ?? globalThis;
      const reducedMotion =
        typeof view?.matchMedia === 'function' &&
        view.matchMedia('(prefers-reduced-motion: reduce)').matches;

      editor.api.dom.scrollIntoView(entry[1], {
        behavior: options?.behavior ?? (reducedMotion ? 'auto' : 'smooth'),
        block: 'start',
        scrollMargin: { top: topOffset },
        scrollMode: 'always',
      });
    }

    if (flashAttributes !== null) {
      const navigation = editor.plugin(NavigationFeedbackPlugin);

      if (navigation.installed) {
        navigation.api.flashTarget(
          flashAttributes === undefined
            ? { key }
            : { attributes: flashAttributes, key }
        );
      }
    }
  };

  const view = editor.api.dom.resolveWindow() ?? globalThis;

  if (revealed && typeof view?.requestAnimationFrame === 'function') {
    view.requestAnimationFrame(navigate);
  } else {
    navigate();
  }

  return true;
}

function TocFoldPlaceholderHost({
  controller,
  region,
}: {
  controller: FoldController;
  region: FoldRegionInfo;
}) {
  const renderPlaceholder = usePluginStore(
    TocPlugin,
    (state) => state.renderFoldPlaceholder
  );

  return renderPlaceholder ? renderPlaceholder(region, controller) : null;
}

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
})).extend({
  decorate: {
    read: ({ editor: view, entry }) => {
      if (entry[1].length !== 1) return EMPTY_DECORATIONS;

      const toc = view.plugin(BaseTocPlugin);
      const snap = toc.api.foldSnapshot();

      if (!snap || snap.collapsedIntervals.length === 0) {
        return EMPTY_DECORATIONS;
      }

      const fold = toc.api.foldController();

      return readTocFoldDecorationsWithPlaceholder(
        view,
        entry,
        fold,
        (region) => <TocFoldPlaceholderHost controller={fold} region={region} />
      );
    },
    static: false,
  },
});

/**
 * Subscribe reactively to the document's TOC heading list in document order.
 * Uses `BaseTocPlugin.read.headings()` when installed (respecting app read
 * overrides) and falls back to `readTocHeadings` when only `BaseHeadingPlugin`
 * is installed.
 */
export function useTocHeadings(editor?: Editor): readonly Heading[] {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = editor ?? contextEditor;

  if (!resolvedEditor) {
    throw new Error(MISSING_TOC_EDITOR_ERROR);
  }

  return useEditorSelector(
    resolvedEditor,
    (currentEditor) => {
      const toc = currentEditor.plugin(BaseTocPlugin);
      const headings = toc.installed
        ? toc.read.headings()
        : currentEditor.read((state) =>
            readTocHeadings({ editor: currentEditor, state })
          );

      if (headings.length === 0) return EMPTY_HEADINGS;

      return headings;
    },
    {
      dependsOn: 'document',
      equalityFn: sameTocHeadings,
    }
  );
}

/**
 * Track the active visible heading for floating/sidebar outlines via
 * rAF-throttled scroll-spy, document commit, pagination layout, and outline
 * fold/hoist observation, returning a bound `navigate` helper that pins clicked
 * headings until manual user scroll or navigation input.
 */
export function useTocActiveHeading(
  headings: ReadonlyArray<Pick<Heading, 'key'>>,
  options?: TocActiveHeadingOptions
): TocActiveHeadingResult {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;

  if (!resolvedEditor) {
    throw new Error(MISSING_TOC_EDITOR_ERROR);
  }

  const defaultScrollElement = useEditorScrollElement(resolvedEditor);
  const editableElement = useEditorEditableElement(resolvedEditor);
  const enabled = options?.enabled ?? true;
  const topOffset = options?.topOffset ?? 80;
  const flashAttributes = options?.flashAttributes;
  const scrollContainer = options?.scrollContainer;
  const [activeKey, setActiveKey] = useState<NodeKey | null>(null);
  const pinnedKeyRef = useRef<NodeKey | null>(null);

  useEffect(() => {
    pinnedKeyRef.current = null;
  }, [resolvedEditor]);

  useEffect(() => {
    if (!enabled) {
      pinnedKeyRef.current = null;

      return undefined;
    }

    if (
      pinnedKeyRef.current &&
      !headings.some((heading) => heading.key === pinnedKeyRef.current)
    ) {
      pinnedKeyRef.current = null;
    }

    const container = resolveScrollContainerElement(
      scrollContainer,
      defaultScrollElement
    );
    let scheduled = false;
    let frame = 0;

    const update = () => {
      scheduled = false;
      frame = 0;

      if (pinnedKeyRef.current) {
        setActiveKey(pinnedKeyRef.current);
        return;
      }

      const scrolls = Boolean(
        container && container.scrollHeight > container.clientHeight
      );
      const top =
        (scrolls && container ? container.getBoundingClientRect().top : 0) +
        topOffset;
      let firstVisibleKey: NodeKey | null = null;
      let nextKey: NodeKey | null = null;

      for (const heading of headings) {
        const entry = resolvedEditor.read.nodes.get(heading.key);
        const element =
          entry && resolvedEditor.api.dom.resolveDOMNode(entry[0]);

        if (!element || isElementHiddenForScrollSpy(element)) continue;
        if (firstVisibleKey === null) firstVisibleKey = heading.key;
        if (element.getBoundingClientRect().top > top + 1) break;
        nextKey = heading.key;
      }

      setActiveKey(nextKey ?? firstVisibleKey);
    };

    let frameView:
      | { cancelAnimationFrame?: (handle: number) => void }
      | undefined;

    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      const view = resolvedEditor.api.dom.resolveWindow() ?? globalThis;

      if (typeof view?.requestAnimationFrame === 'function') {
        frameView = view;
        frame = view.requestAnimationFrame(update);
      } else {
        update();
      }
    };

    const clearPinAndSchedule = () => {
      if (pinnedKeyRef.current) {
        pinnedKeyRef.current = null;
      }
      schedule();
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (SCROLL_CLEAR_KEYS.has(event.key)) {
        clearPinAndSchedule();
      }
    };

    schedule();
    const stopCommit = resolvedEditor.subscribeCommit(schedule);
    const stopPaged = subscribePagedBlockLocation(resolvedEditor, schedule);
    const stopOutline = subscribeExistingTocOutline(resolvedEditor, schedule);

    container?.addEventListener('scroll', schedule, { passive: true });
    container?.addEventListener('wheel', clearPinAndSchedule, {
      passive: true,
    });
    container?.addEventListener('touchstart', clearPinAndSchedule, {
      passive: true,
    });
    container?.addEventListener('pointerdown', clearPinAndSchedule, {
      passive: true,
    });
    container?.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('wheel', clearPinAndSchedule, { passive: true });
    window.addEventListener('touchstart', clearPinAndSchedule, {
      passive: true,
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', schedule);

    return () => {
      const cancelView = frameView ?? globalThis;

      if (frame && typeof cancelView.cancelAnimationFrame === 'function') {
        cancelView.cancelAnimationFrame(frame);
      }
      stopCommit();
      stopPaged();
      stopOutline();
      container?.removeEventListener('scroll', schedule);
      container?.removeEventListener('wheel', clearPinAndSchedule);
      container?.removeEventListener('touchstart', clearPinAndSchedule);
      container?.removeEventListener('pointerdown', clearPinAndSchedule);
      container?.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('wheel', clearPinAndSchedule);
      window.removeEventListener('touchstart', clearPinAndSchedule);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', schedule);
    };
  }, [
    defaultScrollElement,
    editableElement,
    enabled,
    headings,
    resolvedEditor,
    scrollContainer,
    topOffset,
  ]);

  const navigate = useCallback(
    (key: NodeKey, navOptions?: TocNavigationOptions): boolean => {
      const accepted = navigateToTocHeading(resolvedEditor, key, {
        flashAttributes,
        topOffset,
        ...navOptions,
      });

      if (accepted) {
        pinnedKeyRef.current = key;
        setActiveKey(key);
      }

      return accepted;
    },
    [flashAttributes, resolvedEditor, topOffset]
  );

  return { activeKey, navigate };
}

/**
 * Subscribe reactively to the current view's outline `FoldSnapshot` owned by
 * `BaseTocPlugin`. Returns `null` when `BaseTocPlugin` is not installed.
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
 * `BaseTocPlugin`. Returns `null` when `BaseTocPlugin` is not installed.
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

      return currentEditor.read((state) =>
        resolveTocHeadingBlockKey(state, key)
      );
    },
    { dependsOn: 'document' }
  );

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      blockKey
        ? subscribePagedBlockLocation(editor, onStoreChange)
        : NOOP_SUBSCRIBE(),
    [blockKey, editor]
  );

  const getSnapshot = useCallback(
    () =>
      blockKey ? getPagedBlockLocation(editor, blockKey, editableRef) : null,
    [blockKey, editableRef, editor]
  );

  const liveLocation = useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
  const tocInstalled = editor.plugin(BaseTocPlugin).installed;
  const subscribeIntrospector = useCallback(
    (onStoreChange: () => void) =>
      tocInstalled
        ? editor.plugin(BaseTocPlugin).store.subscribe(onStoreChange)
        : NOOP_SUBSCRIBE(),
    [editor, tocInstalled]
  );
  const getIntrospector = useCallback(
    () =>
      tocInstalled
        ? editor.plugin(BaseTocPlugin).store.get('layoutIntrospector')
        : null,
    [editor, tocInstalled]
  );
  const configuredIntrospector = useSyncExternalStore(
    subscribeIntrospector,
    getIntrospector,
    GET_NULL
  );

  if (liveLocation) return liveLocation;
  if (!key || !tocInstalled || !configuredIntrospector) return null;

  return editor
    .plugin(BaseTocPlugin)
    .read.pageOfHeading(key, configuredIntrospector);
}
