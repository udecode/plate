import React, {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { isEditorIndex } from '../../core/index-definition';
import { pinIndexTarget } from '../../core/index-engine';
import type {
  Editor as EditorType,
  EditorStateField,
  NodeKey,
  RootKey,
} from '../../index';
import { createHeightMap, type HeightMap } from '../../layout/height-map';
import { useEditorContext } from '../../react';
import {
  type HeightMapAnchorHost,
  type PaginationViewportBridge,
  PaginationViewportBridgeContext,
  registerHeightMapAnchorHost,
  type VirtualizedGridHost,
  type VirtualizedPaginationChildConfig,
} from '../../react/viewport-bridge';
import type { EditableViewportPlan } from '../../react/viewport-plan';
import { subscribeAttachedMemoryGovernor } from '../../telemetry/internal';
import { createPaginationFrameCache } from '../frame-cache.internal';
import type {
  PageFlowSnapshot,
  PageInsertionBudget,
  PageLayoutSnapshot,
  PageMargins,
  PageSettings,
} from '../index';
import {
  type InternalLayoutIntrospector,
  sameLayoutIntrospector,
} from '../introspector.internal';
import { totalPagesHeight } from '../page-transitions.internal';
import {
  type ChromeMarginInsets,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  normalizePageMargins,
  resolveSectionPageMetrics,
  samePageSettings,
  withEffectiveChromeMargins,
} from '../settings.internal';
import type { PageSliceState } from '../slice-types.internal';
import {
  buildPageLayoutSnapshot,
  samePageLayoutSnapshot,
} from '../snapshot.internal';
import { attachChromeBandObservers } from './chrome-insets';
import type {
  BlockMargins,
  PaginationSurfaceProps,
  PendingPagedScrollTo,
  ScrollAnchor,
  ScrollWindowMetrics,
} from './contracts';
import { attachPaginationController } from './layout-controller';
import type { LayoutPassRefs } from './layout-pass';
import { NOOP_SUBSCRIBE, publishHostLayoutState } from './layout-store';
import {
  clearEditablePaginationAttrs,
  isSingletonIndexSource,
  isStateFieldSource,
} from './measure-dom';
import { PaginationOverlays } from './page-overlays';
import {
  createRowBreakStore,
  TableRowPageBreakContext,
  type VirtualGridHostState,
} from './table-breaks';
import { buildPagedViewportPlan, findVisiblePageRange } from './viewport-plan';

/**
 * Zero-remount native-DOM pagination surface wrapping an ordinary Plite
 * `<EditorContent ref={editableRef} />`. Keeps `{children}` at a stable React
 * slot so toggling `enabled` preserves host DOM identity, focus, caret, IME,
 * scroll anchor, and stateful embeds.
 */
export function PaginationSurface({
  budget,
  children,
  className,
  editableRef,
  enabled = true,
  flow,
  page = DEFAULT_PAGE_SETTINGS,
  pageGap = DEFAULT_PAGE_GAP,
  renderFooter,
  renderFootnotes,
  renderHeader,
  renderPage,
  style,
}: PaginationSurfaceProps) {
  const contextEditor = useEditorContext();
  const editor = contextEditor as unknown as EditorType;
  const reactId = useId();
  const pagedId = useMemo(
    () => `p-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [reactId]
  );

  const subscribePageSource = useCallback(
    (onStoreChange: () => void) => {
      if (isSingletonIndexSource(page)) {
        const unpin = pinIndexTarget(editor, page, undefined, onStoreChange);
        const unsubCommit = editor.subscribeCommit(({ changed }) => {
          if (changed.hasAny('configuration')) onStoreChange();
        });

        return () => {
          unsubCommit();
          unpin();
        };
      }
      if (isStateFieldSource(page)) {
        return editor.subscribeCommit(({ changed }) => {
          if (!changed.hasAny('state') && !changed.hasAny('configuration')) {
            return;
          }
          onStoreChange();
        });
      }

      return NOOP_SUBSCRIBE();
    },
    [editor, page]
  );

  const cachedPageSettingsRef = useRef<PageSettings | null>(null);

  const readPageSettings = useCallback(() => {
    let resolved: PageSettings | null;

    if (isSingletonIndexSource(page)) {
      resolved = editor.read.index(page);
    } else if (isStateFieldSource(page)) {
      resolved = editor.read.getField(
        page as EditorStateField<PageSettings | null>
      );
    } else {
      resolved = page;
    }
    const next = resolved ?? DEFAULT_PAGE_SETTINGS;
    const cached = cachedPageSettingsRef.current;

    if (cached !== null && samePageSettings(cached, next)) return cached;
    cachedPageSettingsRef.current = next;

    return next;
  }, [editor, page]);

  const rawSettings = useSyncExternalStore(
    subscribePageSource,
    readPageSettings,
    readPageSettings
  );

  const subscribeFlowSource = useCallback(
    (onStoreChange: () => void) => {
      if (!flow || !isEditorIndex(flow)) return NOOP_SUBSCRIBE();
      const unpin = pinIndexTarget(editor, flow, undefined, onStoreChange);
      const unsubCommit = editor.subscribeCommit(({ changed }) => {
        if (changed.hasAny('configuration')) onStoreChange();
      });

      return () => {
        unsubCommit();
        unpin();
      };
    },
    [editor, flow]
  );

  const readFlowSnapshot = useCallback((): PageFlowSnapshot | null => {
    if (!flow || !isEditorIndex(flow)) return null;

    return editor.read.index(flow) ?? null;
  }, [editor, flow]);

  const flowSnapshot = useSyncExternalStore(
    subscribeFlowSource,
    readFlowSnapshot,
    readFlowSnapshot
  );

  const settings = useMemo<PageSettings>(() => {
    const normalized = normalizePageMargins(rawSettings.margins);
    const margins: PageMargins =
      normalized.top === normalized.right &&
      normalized.top === normalized.bottom &&
      normalized.top === normalized.left
        ? normalized.top
        : {
            bottom: normalized.bottom,
            left: normalized.left,
            right: normalized.right,
            top: normalized.top,
          };

    return {
      ...(rawSettings.columns !== undefined
        ? { columns: rawSettings.columns }
        : {}),
      ...(rawSettings.differentFirstPage !== undefined
        ? { differentFirstPage: rawSettings.differentFirstPage }
        : {}),
      ...(rawSettings.differentOddEven !== undefined
        ? { differentOddEven: rawSettings.differentOddEven }
        : {}),
      ...(rawSettings.footerRoots !== undefined
        ? { footerRoots: rawSettings.footerRoots }
        : {}),
      ...(rawSettings.headerRoots !== undefined
        ? { headerRoots: rawSettings.headerRoots }
        : {}),
      margins,
      ...(rawSettings.orientation !== undefined
        ? { orientation: rawSettings.orientation }
        : {}),
      ...(rawSettings.pageNumbering !== undefined
        ? { pageNumbering: rawSettings.pageNumbering }
        : {}),
      preset: rawSettings.preset,
      ...(rawSettings.sections !== undefined && rawSettings.sections.length > 0
        ? { sections: rawSettings.sections }
        : {}),
      ...(rawSettings.size !== undefined ? { size: rawSettings.size } : {}),
    };
  }, [rawSettings]);

  const [chromeInsets, setChromeInsets] = useState<ChromeMarginInsets>({
    footerHeight: 0,
    headerHeight: 0,
  });
  const [isPrinting, setIsPrinting] = useState(false);
  const breaksRef = useRef<HTMLDivElement | null>(null);
  const hasChromeBands = Boolean(renderHeader || renderFooter);
  const hidePlacedInsertions = Boolean(renderFootnotes);
  const layoutSettings = useMemo(
    () =>
      enabled && hasChromeBands
        ? withEffectiveChromeMargins(settings, chromeInsets, pageGap)
        : settings,
    [chromeInsets, enabled, hasChromeBands, pageGap, settings]
  );
  const metrics = useMemo(
    () => resolveSectionPageMetrics(layoutSettings, 0, pageGap),
    [layoutSettings, pageGap]
  );

  const rowBreakStore = useMemo(() => createRowBreakStore(), []);
  const frameCache = useMemo(() => createPaginationFrameCache(), []);
  const frameCacheRef = useRef(frameCache);

  frameCacheRef.current = frameCache;

  useLayoutEffect(() => {
    if (!editor) return undefined;
    let unregisterPool: (() => void) | null = null;
    const poolId = `pagination-frame-cache:${editor.id}:${reactId}`;

    const unsubscribe = subscribeAttachedMemoryGovernor(editor, (governor) => {
      unregisterPool?.();
      unregisterPool = null;
      if (!governor) return;
      unregisterPool = governor.registerPool({
        evictBytes: (targetBytes) => frameCache.evictBytes(targetBytes),
        id: poolId,
        pinnedBytes: () => 0,
        tier: 0,
        usedBytes: () => frameCache.usedBytes,
      });
    });

    return () => {
      unsubscribe();
      unregisterPool?.();
      unregisterPool = null;
    };
  }, [editor, frameCache, reactId]);

  const flowSnapshotRef = useRef<PageFlowSnapshot | null>(flowSnapshot);
  const budgetRef = useRef<PageInsertionBudget | undefined>(budget);
  const definitionHeightsRef = useRef<Map<string, number>>(new Map());
  const introspectionIterRef = useRef<number>(1);
  const introspectionFeedbackRef = useRef<boolean>(false);
  const heightMapRef = useRef<HeightMap | null>(null);
  const blockHashByKeyRef = useRef<Map<string, string>>(new Map());
  const measuredKeysRef = useRef<Set<string>>(new Set());
  const indexByKeyRef = useRef<Map<string, number>>(new Map());
  const fontEpochRef = useRef<number>(0);
  const anchorListenersRef = useRef<Set<() => void>>(new Set());
  const sliceStateRef = useRef<PageSliceState | null>(null);
  const breakMarginSigRef = useRef<Map<string, string>>(new Map());
  const blockMarginsRef = useRef<Map<string, BlockMargins>>(new Map());
  const virtualizedSyncRef = useRef<(() => void) | null>(null);
  const virtualConvergenceRef = useRef<number>(0);
  const pendingScrollToRef = useRef<PendingPagedScrollTo | null>(null);
  const lastProgrammaticScrollRef = useRef<number | null>(null);
  const pendingScrollTargetRef = useRef<number | null>(null);
  const hasTableRef = useRef<boolean>(false);
  const hasChromeChildrenRef = useRef<boolean>(false);
  const prevEnabledRef = useRef<boolean>(enabled);
  const pendingToggleAnchorRef = useRef<ScrollAnchor | null>(null);
  const gridState = useMemo<VirtualGridHostState>(
    () => ({
      activeHosts: new Set<VirtualizedGridHost>(),
      pushedRows: new WeakMap<VirtualizedGridHost, Map<number, NodeKey>>(),
    }),
    []
  );

  flowSnapshotRef.current = flowSnapshot;
  budgetRef.current = budget;

  const [mountedHost, setMountedHost] = useState<HTMLElement | null>(null);
  const [virtualizedChild, setVirtualizedChild] =
    useState<VirtualizedPaginationChildConfig | null>(null);
  const virtualizedChildRef = useRef<VirtualizedPaginationChildConfig | null>(
    null
  );

  virtualizedChildRef.current = virtualizedChild;

  const [scrollWindow, setScrollWindow] = useState<ScrollWindowMetrics>({
    scrollTop: 0,
    viewportHeight: 1200,
  });
  const scrollWindowRef = useRef(scrollWindow);

  scrollWindowRef.current = scrollWindow;

  const hasVirtualizedChild =
    virtualizedChild !== null && !virtualizedChild.printing;
  const virtualizedScrollElement =
    virtualizedChild?.scrollElement &&
    !virtualizedChild.scrollElement.hasAttribute('data-editor-pagination-shell')
      ? virtualizedChild.scrollElement
      : null;
  const [pagedPlanVersion, setPagedPlanVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<PageLayoutSnapshot | null>(() =>
    enabled
      ? buildPageLayoutSnapshot(1, settings, pageGap, undefined, true)
      : null
  );
  const [introspector, setIntrospector] =
    useState<InternalLayoutIntrospector | null>(null);
  const editableRoot: RootKey =
    editor.read((state) => state.view.root()) ?? 'main';

  const layoutRefs = useMemo<LayoutPassRefs>(
    () => ({
      blockHashByKeyRef,
      blockMarginsRef,
      breakMarginSigRef,
      budgetRef,
      definitionHeightsRef,
      flowSnapshotRef,
      fontEpochRef,
      frameCacheRef,
      hasChromeChildrenRef,
      hasTableRef,
      heightMapRef,
      indexByKeyRef,
      introspectionFeedbackRef,
      introspectionIterRef,
      lastProgrammaticScrollRef,
      measuredKeysRef,
      pendingScrollTargetRef,
      pendingScrollToRef,
      sliceStateRef,
      virtualConvergenceRef,
      virtualizedChildRef,
    }),
    []
  );

  const notifyAnchorListeners = useCallback(() => {
    anchorListenersRef.current.forEach((listener) => listener());
  }, []);

  const registerVirtualizedChild = useCallback(
    (config: VirtualizedPaginationChildConfig | null) => {
      setVirtualizedChild((prev) => {
        if (prev === config) return prev;
        if (
          prev &&
          config &&
          prev.estimatedBlockSize === config.estimatedBlockSize &&
          prev.overscan === config.overscan &&
          prev.printing === config.printing &&
          prev.rootElement === config.rootElement &&
          prev.scrollElement === config.scrollElement &&
          prev.retainedIndexes.length === config.retainedIndexes.length &&
          prev.retainedIndexes.every(
            (idx, i) => idx === config.retainedIndexes[i]
          )
        ) {
          return prev;
        }

        return config;
      });
    },
    []
  );

  const publish = useCallback(
    (
      host: HTMLElement,
      next: PageLayoutSnapshot | null,
      nextIntrospector: InternalLayoutIntrospector | null = null
    ) => {
      publishHostLayoutState(host, next, nextIntrospector);
      setSnapshot((prev) => (samePageLayoutSnapshot(prev, next) ? prev : next));
      setIntrospector((prev) =>
        sameLayoutIntrospector(prev, nextIntrospector) ? prev : nextIntrospector
      );
    },
    []
  );

  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Intentionally runs after every commit to detect ref replacement.
  useLayoutEffect(() => {
    const currentHost = editableRef.current;

    if (currentHost !== mountedHost) {
      setMountedHost(currentHost);
    }
  });

  useLayoutEffect(() => {
    const host = mountedHost;

    if (!host) return undefined;
    const parent = host.parentElement;
    const hostObserver =
      parent && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            const nextHost = editableRef.current;

            if (nextHost !== host) setMountedHost(nextHost);
          })
        : null;

    if (parent && hostObserver) {
      hostObserver.observe(parent, { childList: true });
    }

    const blockMargins = blockMarginsRef.current;
    const breakMarginSig = breakMarginSigRef.current;
    const measuredKeys = measuredKeysRef.current;
    const indexByKey = indexByKeyRef.current;

    return () => {
      hostObserver?.disconnect();
      clearEditablePaginationAttrs(host);
      sliceStateRef.current = null;
      breakMarginSig.clear();
      blockMargins.clear();
      heightMapRef.current = null;
      measuredKeys.clear();
      indexByKey.clear();
      rowBreakStore.clearAll();
      publish(host, null);
    };
  }, [editableRef, mountedHost, publish, rowBreakStore]);

  useLayoutEffect(() => {
    const editable = mountedHost;

    if (!enabled || !editable) return undefined;

    const host: HeightMapAnchorHost = {
      getBlockRect: (topLevelIndex) => {
        const state = sliceStateRef.current;

        if (state && topLevelIndex >= 0 && topLevelIndex < state.keys.length) {
          const top = state.blockTops[topLevelIndex] ?? 0;
          const height = state.heights[topLevelIndex] ?? 0;
          const key = state.keys[topLevelIndex] ?? '';
          const pageIndex = state.blockPages[topLevelIndex] ?? 0;
          const pageEntry = state.pages[pageIndex];

          return {
            estimated: !measuredKeysRef.current.has(key),
            height,
            left:
              state.blockLefts?.[topLevelIndex] ??
              pageEntry?.contentRect.left ??
              metrics.margins.left,
            top,
            width:
              state.blockWidths?.[topLevelIndex] ??
              pageEntry?.contentRect.width ??
              metrics.contentWidth,
          };
        }

        const map = heightMapRef.current;

        if (!map) return null;
        const block = map.blockAtIndex(topLevelIndex);

        if (!block) return null;

        return {
          estimated: !block.measured,
          height: block.height,
          left: metrics.margins.left,
          top: metrics.margins.top + block.top,
          width: metrics.contentWidth,
        };
      },
      getHeightMap: () =>
        heightMapRef.current ?? createHeightMap([], { defaultBlockHeight: 32 }),
      mode: 'paged',
      subscribe: (listener) => {
        const listeners = anchorListenersRef.current;

        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };

    return registerHeightMapAnchorHost(editable, host);
  }, [enabled, metrics, mountedHost]);

  useLayoutEffect(() => {
    const editable = mountedHost;

    if (!editable) return undefined;

    return attachPaginationController({
      editable,
      editor,
      enabled,
      gridState,
      hidePlacedInsertions,
      layoutSettings,
      metrics,
      notifyAnchorListeners,
      pageGap,
      pagedId,
      pendingToggleAnchorRef,
      prevEnabledRef,
      publish,
      refs: layoutRefs,
      rowBreakStore,
      scrollWindowRef,
      setIsPrinting,
      setPagedPlanVersion,
      setScrollWindow,
      settings,
      virtualizedScrollElement,
      virtualizedSyncRef,
    });
  }, [
    budget,
    editor,
    enabled,
    flowSnapshot,
    gridState,
    hasVirtualizedChild,
    hidePlacedInsertions,
    layoutRefs,
    layoutSettings,
    metrics,
    mountedHost,
    notifyAnchorListeners,
    pageGap,
    pagedId,
    publish,
    rowBreakStore,
    settings,
    virtualizedScrollElement,
  ]);

  const pagedViewportPlan = useMemo<EditableViewportPlan | null>(() => {
    void pagedPlanVersion;
    if (!enabled || !virtualizedChild || virtualizedChild.printing) {
      return null;
    }

    return buildPagedViewportPlan({
      blockMarginsRef,
      editableRef,
      editor,
      heightMapRef,
      lastProgrammaticScrollRef,
      measuredKeysRef,
      metrics,
      mountedHost,
      pendingScrollTargetRef,
      pendingScrollToRef,
      scrollWindow,
      scrollWindowRef,
      setPagedPlanVersion,
      setScrollWindow,
      sliceStateRef,
      virtualizedChild,
      virtualizedChildRef,
    });
  }, [
    editableRef,
    editor,
    enabled,
    metrics,
    mountedHost,
    pagedPlanVersion,
    scrollWindow,
    virtualizedChild,
  ]);

  useLayoutEffect(() => {
    if (!enabled || !pagedViewportPlan) return;
    virtualizedSyncRef.current?.();
  }, [enabled, pagedViewportPlan]);

  const paginationBridge = useMemo<PaginationViewportBridge>(
    () => ({
      editor: contextEditor,
      pagedViewportPlan,
      registerVirtualizedChild,
      root: editableRoot,
    }),
    [contextEditor, editableRoot, pagedViewportPlan, registerVirtualizedChild]
  );

  const pageCount = snapshot?.pageCount ?? 1;
  const pages = useMemo(() => snapshot?.pages ?? [], [snapshot?.pages]);
  const totalHeight = totalPagesHeight(pages, metrics);
  const surfaceWidth = useMemo(
    () =>
      pages.reduce(
        (maxWidth, pageItem) => Math.max(maxWidth, pageItem.width),
        metrics.pageWidth
      ),
    [metrics.pageWidth, pages]
  );
  const effectivePageGap = snapshot?.pageGap ?? metrics.pageGap;
  const visiblePageRange = useMemo(
    () =>
      findVisiblePageRange(
        pages,
        scrollWindow.scrollTop,
        scrollWindow.viewportHeight
      ),
    [pages, scrollWindow.scrollTop, scrollWindow.viewportHeight]
  );
  const visiblePages = useMemo(
    () =>
      isPrinting
        ? pages
        : visiblePageRange.endIndex < visiblePageRange.startIndex
          ? []
          : pages.slice(
              visiblePageRange.startIndex,
              visiblePageRange.endIndex + 1
            ),
    [isPrinting, pages, visiblePageRange.endIndex, visiblePageRange.startIndex]
  );
  const printPageTops = useMemo(() => {
    const tops: number[] = new Array(pages.length);
    let cursor = 0;

    for (let i = 0; i < pages.length; i += 1) {
      tops[i] = cursor;
      cursor += pages[i]?.contentRect.height ?? 0;
    }

    return tops;
  }, [pages]);
  const hasRenderedFootnotes = Boolean(
    enabled &&
    renderFootnotes &&
    pages.some((p) => p.footnotes && p.footnotes.length > 0)
  );

  const chromeEpochRef = useRef({ changes: 0 });
  const lastChromeInsetsRef = useRef<ChromeMarginInsets>({
    footerHeight: 0,
    headerHeight: 0,
  });
  const prevChromeEpochInputsRef = useRef<{
    enabled: boolean;
    hasChromeBands: boolean;
    mountedHost: HTMLElement | null;
    settings: PageSettings;
  } | null>(null);

  useLayoutEffect(() => {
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
    editableRef,
    editor,
    enabled,
    hasChromeBands,
    mountedHost,
    settings,
    visiblePages,
  ]);

  return (
    <TableRowPageBreakContext value={rowBreakStore}>
      <div
        className={className}
        data-editor-has-footnotes={hasRenderedFootnotes ? 'true' : undefined}
        data-editor-paged={enabled ? 'true' : undefined}
        data-editor-pagination-shell="true"
        style={
          enabled
            ? {
                minHeight: totalHeight,
                ...(hasVirtualizedChild
                  ? { overflowAnchor: 'none' as const }
                  : {}),
                overflowX: 'auto',
                position: 'relative',
                width: '100%',
                ...style,
              }
            : {
                display: 'contents',
                ...style,
              }
        }
      >
        {enabled ? (
          <PaginationOverlays
            breaksRef={breaksRef}
            effectivePageGap={effectivePageGap}
            introspector={introspector}
            pageCount={pageCount}
            printPageTops={printPageTops}
            renderFooter={renderFooter}
            renderFootnotes={renderFootnotes}
            renderHeader={renderHeader}
            renderPage={renderPage}
            settings={settings}
            surfaceWidth={surfaceWidth}
            totalHeight={totalHeight}
            visiblePages={visiblePages}
          />
        ) : null}

        {/* Child 2: {children} ALWAYS at stable child index 2 (zero remount on toggle, InkContent compatible).
            PaginationViewportBridgeContext wraps ONLY `{children}`, never headers/footers/page sheets. */}
        <PaginationViewportBridgeContext value={paginationBridge}>
          {children}
        </PaginationViewportBridgeContext>
      </div>
    </TableRowPageBreakContext>
  );
}
