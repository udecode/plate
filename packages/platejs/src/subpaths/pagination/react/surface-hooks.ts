import {
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor, Path } from '../../../core';
import { blockCount, fieldGet } from '../../../core';
import {
  type ChromeMarginInsets,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageSettings,
  type PageSettingsSource,
  type ResolvedPageMetrics,
} from '../../../pagination';
import { isPageSettingsStateField } from '../../../pagination/flow-source';
import { totalPagesHeight } from '../../../pagination/layout-adapter';
import {
  readPaginationPluginState,
  subscribePaginationPluginStore,
} from '../../../pagination/plugin-state';
import type {
  PagedViewportPlan,
  PaginationViewportBridge,
  VirtualizedPaginationChildConfig,
} from '../../../react/pagination-bridge';
import { attachChromeBandObservers } from './chrome-observers';
import {
  clearEditablePaginationAttrs,
  findEditableInside,
  sameVirtualizedChildConfig,
} from './dom-helpers';
import {
  restorePageGaps,
  snapshotPageGaps,
  subscribePagedRetainedIndexes,
  syncPagedViewportPins,
} from './page-gaps';
import { observePaginationElementResize } from './resize-pool';
import {
  notifyPrimaryEditableRefListeners,
  registerPrimaryEditableRef,
  samePageSettings,
} from './stores';
import {
  type InternalLayoutIntrospector,
  NOOP,
  type PageSliceState,
  type PaginationState,
  type PendingPagedScrollTo,
  type RowBreakStore,
  type ScrollWindowMetrics,
  useIsomorphicLayoutEffect,
} from './types';
import {
  computePagedViewportIndexes,
  executePagedScrollToPath,
} from './viewport-plan';

export function usePaginationSurfaceSettings(
  editor: Editor | null,
  enabledProp: boolean | undefined,
  pageGapProp: number | undefined,
  pageProp: PageSettingsSource | undefined
): Readonly<{
  enabled: boolean;
  pageGap: number;
  settings: PageSettings;
}> {
  // Subscribe only to PaginationPlugin state when an explicit prop is omitted.
  const needsPluginState =
    enabledProp === undefined ||
    pageGapProp === undefined ||
    pageProp === undefined;
  const cachedPluginStateRef = useRef<PaginationState>({
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  });

  const subscribePluginState = useCallback(
    (onStoreChange: () => void) =>
      needsPluginState
        ? subscribePaginationPluginStore(editor, onStoreChange)
        : NOOP,
    [editor, needsPluginState]
  );

  const readPluginStateSnapshot = useCallback((): PaginationState => {
    if (!needsPluginState) return cachedPluginStateRef.current;
    const next = readPaginationPluginState(editor);
    const prev = cachedPluginStateRef.current;
    if (
      prev.enabled === next.enabled &&
      prev.pageGap === next.pageGap &&
      samePageSettings(prev.page, next.page)
    ) {
      return prev;
    }
    cachedPluginStateRef.current = next;
    return next;
  }, [editor, needsPluginState]);

  const pluginState = useSyncExternalStore(
    subscribePluginState,
    readPluginStateSnapshot,
    readPluginStateSnapshot
  );

  // Subscribe to `pageProp` (EditorStateField / static / getter) without subscribing to document edits.
  const cachedPageSettingsRef = useRef<PageSettings | null>(null);

  const subscribePageSource = useCallback(
    (onStoreChange: () => void) => {
      if (!editor) return NOOP;
      if (isPageSettingsStateField(pageProp)) {
        return editor.subscribe((commit) => {
          if (
            commit.changed.hasAny('state', 'configuration', 'records') ||
            commit.dirtyStateKeys?.includes(pageProp.key)
          ) {
            onStoreChange();
          }
        });
      }
      return NOOP;
    },
    [editor, pageProp]
  );

  const readPageSettings = useCallback((): PageSettings => {
    let resolved: PageSettings | null | undefined;
    if (isPageSettingsStateField(pageProp)) {
      resolved = editor ? fieldGet(editor, pageProp) : pageProp.initial();
    } else if (typeof pageProp === 'function') {
      resolved = pageProp();
    } else {
      resolved = pageProp;
    }
    const next = resolved ?? pluginState.page ?? DEFAULT_PAGE_SETTINGS;
    const cached = cachedPageSettingsRef.current;
    if (cached !== null && samePageSettings(cached, next)) {
      return cached;
    }
    cachedPageSettingsRef.current = next;
    return next;
  }, [editor, pageProp, pluginState.page]);

  const settings = useSyncExternalStore(
    subscribePageSource,
    readPageSettings,
    readPageSettings
  );

  return {
    enabled: enabledProp ?? pluginState.enabled,
    pageGap: pageGapProp ?? pluginState.pageGap,
    settings,
  };
}

export function useFitContainerLayout(
  fitToContainer: boolean,
  enabled: boolean,
  snapshot: PageLayoutSnapshot | null,
  surfaceWidth: number,
  totalHeight: number,
  pageCount: number
) {
  const fitContainerRef = useRef<HTMLDivElement | null>(null);
  const fitContentRef = useRef<HTMLDivElement | null>(null);
  const [fitContainerWidth, setFitContainerWidth] = useState(0);
  const [fitContentHeight, setFitContentHeight] = useState(0);

  const isPagedForFit = fitToContainer && enabled && snapshot !== null;
  const fitHorizontalGutter = 16;
  const fitZoom =
    isPagedForFit && fitContainerWidth > 0 && fitContainerWidth < surfaceWidth
      ? Math.min(
          1,
          Math.max(
            0.2,
            (fitContainerWidth - fitHorizontalGutter) /
              Math.max(1, surfaceWidth)
          )
        )
      : 1;
  const isFitZoomed = isPagedForFit && Math.abs(fitZoom - 1) > 1e-4;
  const fitUnscaledWidth = isFitZoomed
    ? Math.max(surfaceWidth, Math.floor((fitContainerWidth - 0.5) / fitZoom))
    : surfaceWidth;
  const effectiveFitHeight =
    fitContentHeight > 0 ? fitContentHeight : totalHeight;
  const fitScaledHeight =
    isFitZoomed && effectiveFitHeight > 0
      ? Math.ceil(effectiveFitHeight * fitZoom)
      : 0;

  useIsomorphicLayoutEffect(() => {
    if (!fitToContainer) return undefined;
    const container = fitContainerRef.current;
    if (!container) return undefined;

    const update = () => {
      const next = container.clientWidth;
      setFitContainerWidth((prev) => (prev === next ? prev : next));
    };

    if (typeof ResizeObserver === 'undefined') {
      update();
      return undefined;
    }
    const stopResize = observePaginationElementResize([container], update);
    update();
    return stopResize;
  }, [fitToContainer]);

  useIsomorphicLayoutEffect(() => {
    if (!isFitZoomed) return undefined;
    const content = fitContentRef.current;
    if (!content) return undefined;

    const update = () => {
      const next = content.offsetHeight;
      setFitContentHeight((prev) => (prev === next ? prev : next));
    };

    return observePaginationElementResize([content], update, {
      immediate: true,
    });
  }, [fitUnscaledWidth, isFitZoomed, pageCount, totalHeight]);

  return {
    fitContainerRef,
    fitContentRef,
    fitScaledHeight,
    fitUnscaledWidth,
    fitZoom,
    isFitZoomed,
  };
}

export function useMountedEditableHost({
  breakMarginSigRef,
  editableRef,
  editor,
  indexByKeyRef,
  publish,
  rowBreakStore,
  sliceStateRef,
  surfaceRef,
}: Readonly<{
  breakMarginSigRef: RefObject<Map<string, string>>;
  editableRef: RefObject<HTMLElement | null> | undefined;
  editor: Editor | null;
  indexByKeyRef: RefObject<Map<string, number>>;
  publish: (
    host: HTMLElement,
    next: PageLayoutSnapshot | null,
    nextIntrospector?: InternalLayoutIntrospector | null
  ) => void;
  rowBreakStore: RowBreakStore;
  sliceStateRef: RefObject<PageSliceState | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
}>) {
  const internalHostRef = useRef<HTMLElement | null>(null);
  const [mountedHost, setMountedHost] = useState<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (!editor) return undefined;
    return registerPrimaryEditableRef(editor, internalHostRef);
  }, [editor, internalHostRef]);

  // Track mounted editable host element without remounting children.
  useIsomorphicLayoutEffect(() => {
    const currentHost =
      (editableRef?.current?.isConnected ? editableRef.current : null) ??
      findEditableInside(surfaceRef.current, editor) ??
      editableRef?.current ??
      null;
    const prevRefHost = internalHostRef.current;
    internalHostRef.current = currentHost;
    if (currentHost !== mountedHost || currentHost !== prevRefHost) {
      if (currentHost !== mountedHost) setMountedHost(currentHost);
      notifyPrimaryEditableRefListeners(editor);
    }
  });

  // Watch host parent for host replacement and clean up on host unmount.
  useIsomorphicLayoutEffect(() => {
    const host = mountedHost;
    if (!host) return undefined;

    const parent = host.parentElement;
    const hostObserver =
      parent && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            const nextHost =
              editableRef?.current ??
              findEditableInside(surfaceRef.current, editor);
            internalHostRef.current = nextHost;
            if (nextHost !== host) setMountedHost(nextHost);
          })
        : null;

    if (parent && hostObserver) {
      hostObserver.observe(parent, { childList: true });
    }

    const breakMarginSig = breakMarginSigRef.current;
    const indexByKey = indexByKeyRef.current;

    return () => {
      hostObserver?.disconnect();
      clearEditablePaginationAttrs(host);
      sliceStateRef.current = null;
      breakMarginSig.clear();
      indexByKey.clear();
      rowBreakStore.clearAll();
      publish(host, null, null);
    };
  }, [
    breakMarginSigRef,
    editableRef,
    editor,
    indexByKeyRef,
    mountedHost,
    publish,
    rowBreakStore,
    sliceStateRef,
    surfaceRef,
  ]);

  return { internalHostRef, mountedHost };
}

export function useChromeBandInsets({
  breaksRef,
  editableRef,
  editor,
  enabled,
  hasChromeBands,
  mountedHost,
  settings,
  visiblePages,
}: Readonly<{
  breaksRef: RefObject<HTMLDivElement | null>;
  editableRef: RefObject<HTMLElement | null> | undefined;
  editor: Editor | null;
  enabled: boolean;
  hasChromeBands: boolean;
  mountedHost: HTMLElement | null;
  settings: PageSettings;
  visiblePages: readonly PageLayoutPage[];
}>): ChromeMarginInsets {
  const [chromeInsets, setChromeInsets] = useState<ChromeMarginInsets>({
    footerHeight: 0,
    headerHeight: 0,
  });
  const lastChromeInsetsRef = useRef<ChromeMarginInsets>(chromeInsets);
  const chromeEpochRef = useRef<{ changes: number }>({ changes: 0 });
  const prevChromeEpochInputsRef = useRef<{
    enabled: boolean;
    hasChromeBands: boolean;
    mountedHost: HTMLElement | null;
    settings: PageSettings;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (enabled && hasChromeBands) return;
    if (
      (lastChromeInsetsRef.current.headerHeight ?? 0) !== 0 ||
      (lastChromeInsetsRef.current.footerHeight ?? 0) !== 0
    ) {
      const zero: ChromeMarginInsets = { footerHeight: 0, headerHeight: 0 };
      lastChromeInsetsRef.current = zero;
      setChromeInsets(zero);
    }
  }, [enabled, hasChromeBands]);

  // Measure dynamic header/footer intrinsic height and expand effective top/bottom margins.
  useIsomorphicLayoutEffect(() => {
    const prev = prevChromeEpochInputsRef.current;
    if (
      !prev ||
      prev.enabled !== enabled ||
      prev.hasChromeBands !== hasChromeBands ||
      prev.mountedHost !== mountedHost ||
      prev.settings !== settings
    ) {
      chromeEpochRef.current.changes = 0;
      prevChromeEpochInputsRef.current = {
        enabled,
        hasChromeBands,
        mountedHost,
        settings,
      };
    }

    if (!enabled || !hasChromeBands) return undefined;

    const breaksEl = breaksRef.current;
    if (!breaksEl) return undefined;

    return attachChromeBandObservers({
      breaksEl,
      editableRef,
      editor,
      epochRef: chromeEpochRef,
      lastInsetsRef: lastChromeInsetsRef,
      mountedHost,
      setChromeInsets,
    });
  }, [
    breaksRef,
    editableRef,
    editor,
    enabled,
    hasChromeBands,
    mountedHost,
    settings,
    visiblePages,
  ]);

  return chromeInsets;
}

export function useVirtualizedPaginationBridge({
  editableRef,
  editor,
  enabled,
  measuredHeightsRef,
  metrics,
  mountedHost,
  pendingScrollToRef,
  scrollWindow,
  scrollWindowRef,
  setScrollWindow,
  sliceStateRef,
  virtualizedSyncRef,
}: Readonly<{
  editableRef: RefObject<HTMLElement | null> | undefined;
  editor: Editor | null;
  enabled: boolean;
  measuredHeightsRef: RefObject<Map<string, number>>;
  metrics: ResolvedPageMetrics;
  mountedHost: HTMLElement | null;
  pendingScrollToRef: RefObject<PendingPagedScrollTo | null>;
  scrollWindow: ScrollWindowMetrics;
  scrollWindowRef: RefObject<ScrollWindowMetrics>;
  setScrollWindow: React.Dispatch<React.SetStateAction<ScrollWindowMetrics>>;
  sliceStateRef: RefObject<PageSliceState | null>;
  virtualizedSyncRef: RefObject<(() => void) | null>;
}>) {
  const [virtualizedChild, setVirtualizedChild] =
    useState<VirtualizedPaginationChildConfig | null>(null);
  const virtualizedChildRef = useRef<VirtualizedPaginationChildConfig | null>(
    null
  );
  const [pagedPlanState, setPagedPlanState] = useState<{
    pendingIndex: number | undefined;
    sliceState: PageSliceState | null;
    version: number;
  }>({ pendingIndex: undefined, sliceState: null, version: 0 });

  const syncPagedPlanSnapshot = useCallback(
    (forceBump = false) => {
      if (
        !virtualizedChildRef.current ||
        virtualizedChildRef.current.printing
      ) {
        return;
      }
      const nextSlice = sliceStateRef.current;
      const nextPendingIndex = pendingScrollToRef.current?.index;
      setPagedPlanState((prev) => {
        if (
          !forceBump &&
          prev.sliceState === nextSlice &&
          prev.pendingIndex === nextPendingIndex
        ) {
          return prev;
        }
        return {
          pendingIndex: nextPendingIndex,
          sliceState: nextSlice,
          version: prev.version + 1,
        };
      });
    },
    [pendingScrollToRef, sliceStateRef]
  );

  const registerVirtualizedChild = useCallback(
    (config: VirtualizedPaginationChildConfig | null) => {
      if (sameVirtualizedChildConfig(virtualizedChildRef.current, config)) {
        return;
      }
      virtualizedChildRef.current = config;
      setVirtualizedChild(config);
      setPagedPlanState((prev) => ({
        pendingIndex: pendingScrollToRef.current?.index,
        sliceState: sliceStateRef.current,
        version: prev.version + 1,
      }));
    },
    [pendingScrollToRef, sliceStateRef]
  );

  const virtualizedScrollElement =
    virtualizedChild?.scrollElement &&
    !virtualizedChild.scrollElement.hasAttribute('data-editor-pagination-shell')
      ? virtualizedChild.scrollElement
      : null;
  const hasVirtualizedChild = Boolean(
    virtualizedChild && !virtualizedChild.printing
  );

  const pagedViewportPlan = useMemo<PagedViewportPlan | null>(() => {
    const {
      pendingIndex: pendingIdx,
      sliceState,
      version: planVersion,
    } = pagedPlanState;
    void planVersion;
    if (!enabled || !virtualizedChild || virtualizedChild.printing || !editor) {
      return null;
    }
    const activeRoot =
      virtualizedChild.rootElement?.getAttribute('data-editor-root') ||
      editor.state.root ||
      'main';
    const normRoot = activeRoot === 'main' ? undefined : activeRoot;
    const count = blockCount(editor, normRoot);

    if (count === 0) {
      return {
        coordinateSpace: 'paged',
        indexes: [],
        reveal: () => false,
        scrollToPath: () => false,
        totalSize: metrics.pageHeight,
      };
    }

    const indexes = computePagedViewportIndexes(
      count,
      sliceState,
      scrollWindow,
      virtualizedChild,
      pendingIdx
    );

    const scrollToPath: PagedViewportPlan['scrollToPath'] = (
      path: Path,
      align = 'auto',
      scrollMarginTop = 0
    ) => {
      const latestChild = virtualizedChildRef.current;
      return executePagedScrollToPath({
        align,
        count,
        editor,
        host: latestChild?.rootElement ?? editableRef?.current ?? mountedHost,
        latestChild,
        latestState: sliceStateRef.current,
        measuredHeights: measuredHeightsRef.current,
        metrics,
        normRoot,
        onScrollWindow: (nextWin) => {
          scrollWindowRef.current = nextWin;
          setScrollWindow((prev) =>
            Math.abs(prev.scrollTop - nextWin.scrollTop) < 1 &&
            Math.abs(prev.viewportHeight - nextWin.viewportHeight) < 1
              ? prev
              : nextWin
          );
        },
        path,
        scrollMarginTop,
        setPendingScrollTo: (next) => {
          pendingScrollToRef.current = next;
        },
        syncPagedPlanSnapshot,
      });
    };

    return {
      coordinateSpace: 'paged',
      indexes,
      reveal: (path: Path) => scrollToPath(path, 'center', 72),
      scrollToPath,
      totalSize: sliceState
        ? totalPagesHeight(sliceState.pages, metrics)
        : count * virtualizedChild.estimatedBlockSize,
    };
  }, [
    editableRef,
    editor,
    enabled,
    measuredHeightsRef,
    metrics,
    mountedHost,
    pagedPlanState,
    pendingScrollToRef,
    scrollWindow,
    scrollWindowRef,
    setScrollWindow,
    sliceStateRef,
    syncPagedPlanSnapshot,
    virtualizedChild,
  ]);

  const notifyMountedBlocksChanged = useCallback(() => {
    virtualizedSyncRef.current?.();
  }, [virtualizedSyncRef]);

  const editableRootName =
    mountedHost?.getAttribute('data-editor-root') ||
    editor?.state.root ||
    'main';

  const paginationBridge = useMemo<PaginationViewportBridge>(
    () => ({
      editor,
      enabled,
      notifyMountedBlocksChanged,
      pagedViewportPlan,
      registerVirtualizedChild,
      restorePageGaps,
      root: editableRootName,
      snapshotPageGaps,
      subscribePagedRetainedIndexes,
      syncPagedViewportPins,
    }),
    [
      editableRootName,
      editor,
      enabled,
      notifyMountedBlocksChanged,
      pagedViewportPlan,
      registerVirtualizedChild,
    ]
  );

  return {
    hasVirtualizedChild,
    paginationBridge,
    syncPagedPlanSnapshot,
    virtualizedChildRef,
    virtualizedScrollElement,
  };
}
