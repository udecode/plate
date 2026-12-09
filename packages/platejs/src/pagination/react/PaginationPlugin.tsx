'use client';

import {
  PaginationSurface,
  type PaginationRenderFloatProps,
  type PaginationRenderFootnotesProps,
  type PaginationRenderPageProps,
  useLayoutIntrospector as usePliteLayoutIntrospector,
  usePageLayout as usePlitePageLayout,
  usePageOfBlock as usePlitePageOfBlock,
  useRunningMarker as usePliteRunningMarker,
  useTableRowPageBreak,
} from 'plitejs/pagination/react';
import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import {
  DEFAULT_PAGE_SETTINGS,
  type LayoutIntrospector,
  type PageBlockLocation,
  type PageFlowSource,
  type PageInsertionBudget,
  type PageLayoutSnapshot,
  type PageRunningMarkerPolicy,
  type PageSettings,
  type PageSettingsSource,
  pageSettingsCodec,
  paginationPageField,
} from '..';
import { getViewPresentation, type RootKey } from '../../facade';
import {
  resolveContributedFootnotesRenderer,
  resolveContributedPaginationFlow,
  setPagedFootnoteHostActive,
  setPagedFootnoteOrdinals,
} from '../../internal/plugin/pagedFootnotes.internal';
import { setPagedLayoutIntrospector } from '../../internal/plugin/pagedLayout.internal';
import {
  definePlugin,
  useEditableRef,
  useEditor,
  usePluginStore,
  useStateFieldValue,
  useViewStore,
  type WrapContentProps,
} from '../../react/core';

const DEFAULT_PAGE_GAP = 24;
const FIT_HORIZONTAL_GUTTER = 16;
const MIN_FIT_ZOOM = 0.2;
const FIT_ZOOM_EPSILON = 1e-4;

const resolveFallbackPageWidth = (source: PageSettingsSource): number => {
  if (typeof source !== 'object' || source === null || !('preset' in source)) {
    return 816;
  }

  const rawW = source.size
    ? source.size.widthPx
    : source.preset === 'a4'
      ? 794
      : 816;
  const rawH = source.size
    ? source.size.heightPx
    : source.preset === 'a4'
      ? 1123
      : 1056;

  const isLandscape =
    source.orientation === 'landscape' ||
    source.sections?.some((section) => section.orientation === 'landscape') ===
      true;

  return isLandscape ? Math.max(rawW, rawH) : Math.min(rawW, rawH);
};

function PaginationFitContainer({
  children,
  editableRef,
  enabled,
  page,
}: Readonly<{
  children: React.ReactNode;
  editableRef: React.RefObject<HTMLElement | null>;
  enabled: boolean;
  page: PageSettingsSource;
}>) {
  const layout = usePlitePageLayout(editableRef);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [contentHeight, setContentHeight] = useState(0);

  const isPaged = enabled && layout !== null;
  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    resolveFallbackPageWidth(page);
  const fitZoom =
    isPaged &&
    containerWidth > 0 &&
    containerWidth < pageWidth + FIT_HORIZONTAL_GUTTER
      ? Math.min(
          1,
          Math.max(
            MIN_FIT_ZOOM,
            (containerWidth - FIT_HORIZONTAL_GUTTER) / pageWidth
          )
        )
      : 1;
  const isZoomed = isPaged && Math.abs(fitZoom - 1) > FIT_ZOOM_EPSILON;
  const unscaledWidth = isZoomed
    ? Math.max(pageWidth, Math.floor((containerWidth - 0.5) / fitZoom))
    : pageWidth;
  const scaledHeight =
    isZoomed && contentHeight > 0 ? Math.ceil(contentHeight * fitZoom) : 0;

  useLayoutEffect(() => {
    const container = containerRef.current;

    if (!container) return undefined;

    const update = () => {
      const next = container.clientWidth;

      setContainerWidth((prev) => (prev === next ? prev : next));
    };

    if (typeof ResizeObserver === 'undefined') {
      update();

      return undefined;
    }

    const observer = new ResizeObserver(update);

    observer.observe(container);
    update();

    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!isZoomed) return undefined;

    const content = contentRef.current;

    if (!content) return undefined;

    const update = () => {
      const next = content.offsetHeight;

      setContentHeight((prev) => (prev === next ? prev : next));
    };

    if (typeof ResizeObserver === 'undefined') {
      update();

      return undefined;
    }

    const observer = new ResizeObserver(update);

    observer.observe(content);
    update();

    return () => observer.disconnect();
  }, [isZoomed, layout?.pageCount, unscaledWidth]);

  return (
    <div
      ref={containerRef}
      style={{
        marginInline: 'auto',
        minWidth: 0,
        position: 'relative',
        width: '100%',
      }}
    >
      <div
        data-page-fit-sizer=""
        style={
          isZoomed
            ? {
                height: scaledHeight > 0 ? `${scaledHeight}px` : undefined,
                position: 'relative',
                width: '100%',
              }
            : { position: 'relative' }
        }
      >
        <div
          data-page-fit-content=""
          data-page-zoom={String(fitZoom)}
          ref={contentRef}
          style={
            isZoomed
              ? {
                  left: '50%',
                  position: 'absolute',
                  top: 0,
                  transform: `translateX(-50%) scale(${fitZoom})`,
                  transformOrigin: 'top center',
                  width: `${unscaledWidth}px`,
                }
              : undefined
          }
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** Configurable defaults for `PaginationPlugin` via `.configure({ initialState })`. */
export type PaginationState = Readonly<{
  enabled: boolean;
  page: PageSettings;
  pageGap: number;
}>;

/** Per-view presentation overrides for `PaginationPlugin` (null falls back to `initialState`). */
export type PaginationViewState = {
  enabled: boolean | null;
  pageGap: number | null;
};

/** Props for `PaginationContent`, the `slots.wrapContent` wrapper of `PaginationPlugin`. */
export type PaginationContentProps = WrapContentProps &
  Readonly<{
    budget?: PageInsertionBudget;
    className?: string;
    /** Controlled override for paged vs pageless layout on this matched root (keeps `<Editable>` mounted). */
    enabled?: boolean;
    /**
     * Scale paged sheets to fit narrow containers on screen while keeping
     * `<Editable>` mounted across `Paged <-> Pageless` toggles. Treat as a
     * mount-time setting (defaults to `false`).
     */
    fitToContainer?: boolean;
    flow?: PageFlowSource;
    /** Select which top-level roots mount `<PaginationSurface>`. Defaults to `root === 'main'`. */
    matchRoot?: (root: RootKey) => boolean;
    page?: PageSettingsSource;
    renderFloat?: (props: PaginationRenderFloatProps) => React.ReactNode;
    renderFooter?: (props: PaginationRenderPageProps) => React.ReactNode;
    renderFootnotes?: (
      props: PaginationRenderFootnotesProps
    ) => React.ReactNode;
    renderHeader?: (props: PaginationRenderPageProps) => React.ReactNode;
    renderPage?: (props: PaginationRenderPageProps) => React.ReactNode;
    style?: React.CSSProperties;
  }>;

// Track mounted primary editable refs per Plate editor presentation as a stack
// so `usePageLayout()` works anywhere inside `<EditorRoot>` and falls back cleanly
// when a secondary primary editable unmounts.
type PrimaryRefEntry = {
  listeners: Set<() => void>;
  refs: Array<React.RefObject<HTMLElement | null>>;
};

const PRIMARY_EDITABLE_REFS = new WeakMap<object, PrimaryRefEntry>();
const EMPTY_REF: React.RefObject<HTMLElement | null> = { current: null };
const NOOP_SUBSCRIBE = () => () => {};

const getPrimaryRefEntry = (editor: object): PrimaryRefEntry => {
  let entry = PRIMARY_EDITABLE_REFS.get(editor);

  if (!entry) {
    entry = { listeners: new Set(), refs: [] };
    PRIMARY_EDITABLE_REFS.set(editor, entry);
  }

  return entry;
};

const getActivePrimaryRef = (
  editor: object
): React.RefObject<HTMLElement | null> => {
  const refs = PRIMARY_EDITABLE_REFS.get(editor)?.refs;

  return refs && refs.length > 0 ? (refs.at(-1) ?? EMPTY_REF) : EMPTY_REF;
};

const registerPrimaryEditableRef = (
  editor: object,
  ref: React.RefObject<HTMLElement | null>
): (() => void) => {
  const entry = getPrimaryRefEntry(editor);

  entry.refs = entry.refs.filter((existing) => existing !== ref);
  entry.refs.push(ref);
  entry.listeners.forEach((listener) => listener());

  return () => {
    const nextRefs = entry.refs.filter((existing) => existing !== ref);

    if (nextRefs.length !== entry.refs.length) {
      entry.refs = nextRefs;
      entry.listeners.forEach((listener) => listener());
    }
  };
};

const PaginationContentNestingContext = createContext(false);

/** Return whether this component is already mounted inside an active `PaginationContent` surface. */
export function useIsInsidePagination(): boolean {
  return useContext(PaginationContentNestingContext);
}

function PaginationFootnoteOrdinalsBridge({
  editableRef,
  enabled,
}: Readonly<{
  editableRef: React.RefObject<HTMLElement | null>;
  enabled: boolean;
}>) {
  const editor = useEditor();
  const layout = usePlitePageLayout(editableRef);
  const introspector = usePliteLayoutIntrospector(editableRef);
  const lastHostRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const host = editableRef.current;

    if (lastHostRef.current && lastHostRef.current !== host) {
      setPagedLayoutIntrospector(editor, lastHostRef.current, null);
    }
    lastHostRef.current = host;
    setPagedLayoutIntrospector(editor, host, enabled ? introspector : null);
  }, [editableRef, editor, enabled, introspector]);

  useLayoutEffect(() => {
    if (!enabled || !layout) {
      setPagedFootnoteOrdinals(editor, null);

      return undefined;
    }

    const ordinals = new Map<string, number>();

    for (const page of layout.pages) {
      let pageOrdinal = 1;

      for (const item of page.footnotes ?? []) {
        if (item.continuedFromPrev && ordinals.has(item.id)) continue;
        ordinals.set(item.id, pageOrdinal);
        pageOrdinal += 1;
      }
    }

    setPagedFootnoteOrdinals(editor, ordinals);

    return undefined;
  }, [editor, enabled, layout]);

  useLayoutEffect(
    () => () => {
      setPagedLayoutIntrospector(editor, lastHostRef.current, null);
      lastHostRef.current = null;
      setPagedFootnoteOrdinals(editor, null);
    },
    [editor]
  );

  return null;
}

/**
 * `slots.wrapContent` component for `PaginationPlugin`. Wraps matched top-level
 * `<EditorContent />` roots (default `'main'`) in a zero-remount
 * `PaginationSurface` and passes unmatched or nested roots straight through
 * untouched.
 */
export function PaginationContent({
  budget,
  children,
  className,
  enabled: enabledOverride,
  fitToContainer = false,
  flow,
  matchRoot,
  page: pageOverride,
  renderFloat,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
}: PaginationContentProps) {
  const editor = useEditor();
  const editableRef = useEditableRef();
  const alreadyNested = useContext(PaginationContentNestingContext);

  const currentRoot: RootKey =
    editor.read((state) => state.view.root()) ?? 'main';
  const isPaginatedRoot =
    !alreadyNested &&
    (matchRoot ? matchRoot(currentRoot) : currentRoot === 'main');
  const presentation = getViewPresentation(editor);

  const defaultEnabled = usePluginStore(
    PaginationPlugin,
    (state) => state.enabled
  );
  const defaultPage = usePluginStore(PaginationPlugin, (state) => state.page);
  const defaultPageGap = usePluginStore(
    PaginationPlugin,
    (state) => state.pageGap
  );
  const viewEnabled = useViewStore(PaginationPlugin, (state) => state.enabled);
  const viewPageGap = useViewStore(PaginationPlugin, (state) => state.pageGap);
  const persistedPage = useStateFieldValue(paginationPageField);

  useLayoutEffect(() => {
    if (!isPaginatedRoot) return undefined;

    return registerPrimaryEditableRef(presentation, editableRef);
  }, [editableRef, isPaginatedRoot, presentation]);

  const enabled = enabledOverride ?? viewEnabled ?? defaultEnabled;

  useLayoutEffect(() => {
    if (!isPaginatedRoot) return undefined;

    setPagedFootnoteHostActive(editor, enabled);

    return () => {
      setPagedFootnoteHostActive(editor, false);
    };
  }, [editor, enabled, isPaginatedRoot]);

  if (!isPaginatedRoot) {
    return <>{children}</>;
  }

  const pageGap = viewPageGap ?? defaultPageGap;
  const effectivePage = pageOverride ?? persistedPage ?? defaultPage;
  const effectiveFlow = flow ?? resolveContributedPaginationFlow(editor);
  const contributedFootnotesRenderer =
    renderFootnotes === undefined
      ? resolveContributedFootnotesRenderer(editor)
      : undefined;
  const effectiveRenderFootnotes =
    renderFootnotes ??
    (contributedFootnotesRenderer
      ? (props: PaginationRenderFootnotesProps) =>
          contributedFootnotesRenderer({
            footnotes: props.footnotes,
            pageCount: props.pageCount,
            pageIndex: props.page.index,
            rect: props.rect,
            sectionIndex: props.sectionIndex,
            sectionPageIndex: props.sectionPageIndex,
          }) as React.ReactNode
      : undefined);

  const surface = (
    <PaginationSurface
      budget={budget}
      className={className}
      editableRef={editableRef}
      enabled={enabled}
      flow={effectiveFlow}
      page={effectivePage}
      pageGap={pageGap}
      renderFloat={renderFloat}
      renderFooter={renderFooter}
      renderFootnotes={effectiveRenderFootnotes}
      renderHeader={renderHeader}
      renderPage={renderPage}
      style={style}
    >
      {children}
    </PaginationSurface>
  );

  return (
    <PaginationContentNestingContext value={true}>
      <PaginationFootnoteOrdinalsBridge
        editableRef={editableRef}
        enabled={enabled}
      />
      {fitToContainer ? (
        <PaginationFitContainer
          editableRef={editableRef}
          enabled={enabled}
          page={effectivePage}
        >
          {surface}
        </PaginationFitContainer>
      ) : (
        surface
      )}
    </PaginationContentNestingContext>
  );
}

/**
 * Native-DOM live pagination plugin for standard `<EditorContent />`.
 * Keeps `<Editable>` mounted across Pageless <-> Paged toggles while
 * persisting page preset/margins in the shared `layout.page` state field.
 */
export const PaginationPlugin = definePlugin('pagination', {
  initialState: {
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  } as PaginationState,
  initialViewState: (): PaginationViewState => ({
    enabled: null,
    pageGap: null,
  }),
  schema: ({ plugins }) => ({
    roots: {
      'footer:*': plugins.blockContent(),
      'header:*': plugins.blockContent(),
    },
  }),
  slots: {
    wrapContent: PaginationContent,
  },
  stateFields: [paginationPageField],
}).extend(({ store }) => ({
  activate: ({ afterPublish, editor }) => {
    afterPublish(() => {
      if (editor.read.getField(paginationPageField) !== null) return;
      const initialPage = pageSettingsCodec.decode(store.get('page'));

      if (
        JSON.stringify(initialPage) === JSON.stringify(DEFAULT_PAGE_SETTINGS)
      ) {
        return;
      }

      try {
        editor.update({ history: 'skip' }, (tx) => {
          tx.setField(paginationPageField, initialPage);
        });
      } catch {
        // Opening sync sessions and propose-only views keep store.get('page')
        // as their read fallback until an explicit setPage() call.
      }
    });
  },
  api: ({ editor, viewStore }) => ({
    /** Return the current effective `PageSettings` (persisted state field or configured default). */
    getPage: (): PageSettings =>
      editor.read.getField(paginationPageField) ?? store.get('page'),
    /** Return the current effective page gap in CSS pixels for this view. */
    getPageGap: (): number => viewStore.get().pageGap ?? store.get('pageGap'),
    /** Return whether paged mode is currently enabled in this view. */
    isEnabled: (): boolean => viewStore.get().enabled ?? store.get('enabled'),
    /** Enable or disable paged mode in this view without remounting `<Editable>`. */
    setEnabled: (enabled: boolean) => {
      viewStore.set({ enabled });
    },
    /** Update persisted document `PageSettings` (validated via `pageSettingsCodec`). */
    setPage: (page: PageSettings) => {
      const validated = pageSettingsCodec.decode(page);

      editor.update((tx) => {
        tx.setField(paginationPageField, validated);
      });
    },
    /** Update the vertical inter-page gap in CSS pixels for this view. */
    setPageGap: (pageGap: number) => {
      if (!Number.isFinite(pageGap) || pageGap < 0) {
        throw new Error('Invalid page gap.');
      }
      viewStore.set({ pageGap });
    },
    /** Toggle paged mode in this view without remounting `<Editable>`. */
    toggle: () => {
      const current = viewStore.get().enabled ?? store.get('enabled');

      viewStore.set({ enabled: !current });
    },
  }),
}));

function useResolvedEditableRef(
  editableRef?: React.RefObject<HTMLElement | null>
): React.RefObject<HTMLElement | null> {
  const editor = useEditor();
  const presentation = getViewPresentation(editor);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (editableRef) return NOOP_SUBSCRIBE();
      const entry = getPrimaryRefEntry(presentation);

      entry.listeners.add(onStoreChange);

      return () => {
        entry.listeners.delete(onStoreChange);
      };
    },
    [editableRef, presentation]
  );

  const getSnapshot = useCallback(
    () => editableRef ?? getActivePrimaryRef(presentation),
    [editableRef, presentation]
  );

  const primaryRef = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_REF
  );

  return editableRef ?? primaryRef;
}

/**
 * Subscribe to the committed `PageLayoutSnapshot` for an explicit `editableRef`,
 * or for the primary mounted `<EditorContent />` of the enclosing `<EditorRoot>`
 * when omitted. Returns `null` when pagination is disabled or unmounted.
 */
export function usePageLayout(
  editableRef?: React.RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  return usePlitePageLayout(useResolvedEditableRef(editableRef));
}

/**
 * Subscribe to the committed `LayoutIntrospector` for an explicit `editableRef`
 * or the primary mounted `<EditorContent />` when omitted.
 */
export function useLayoutIntrospector(
  editableRef?: React.RefObject<HTMLElement | null>
): LayoutIntrospector | null {
  return usePliteLayoutIntrospector(useResolvedEditableRef(editableRef));
}

/**
 * Subscribe reactively to one block's resolved `PageBlockLocation` (display page
 * number and page range), re-rendering only when that block's location changes.
 */
export function usePageOfBlock(
  key: string | null | undefined,
  editableRef?: React.RefObject<HTMLElement | null>
): PageBlockLocation | null {
  return usePlitePageOfBlock(key, useResolvedEditableRef(editableRef));
}

/**
 * Subscribe reactively to the active `STYLEREF` running marker for a page and kind.
 */
export function useRunningMarker(
  pageIndex: number,
  kind: string,
  options?: Readonly<{
    editableRef?: React.RefObject<HTMLElement | null>;
    policy?: PageRunningMarkerPolicy;
  }>
): string | null {
  const resolvedRef = useResolvedEditableRef(options?.editableRef);

  return usePliteRunningMarker(pageIndex, kind, {
    editableRef: resolvedRef,
    ...(options?.policy !== undefined ? { policy: options.policy } : {}),
  });
}

export { useTableRowPageBreak };
