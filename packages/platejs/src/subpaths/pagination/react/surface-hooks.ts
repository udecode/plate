import {
  type RefObject,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../../core';
import { fieldGet } from '../../../core';
import {
  type ChromeMarginInsets,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  type PageLayoutPage,
  type PageLayoutSnapshot,
  type PageSettings,
  type PageSettingsSource,
} from '../../../pagination';
import { isPageSettingsStateField } from '../../../pagination/flow-source';
import {
  readPaginationPluginState,
  subscribePaginationPluginStore,
} from '../../../pagination/plugin-state';
import type {
  PaginationViewportBridge,
  VirtualizedPaginationChildConfig,
} from '../../../react/pagination-bridge';
import { attachChromeBandObservers } from './chrome-observers';
import {
  clearEditablePaginationAttrs,
  findEditableInside,
  observePaginationElementResize,
  sameVirtualizedChildConfig,
} from './dom-helpers';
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
  useIsomorphicLayoutEffect,
} from './types';

export function usePaginationSurfaceSettings(
  editor: Editor | null,
  enabledProp: boolean | undefined,
  pageGapProp: number | undefined,
  pageProp: PageSettingsSource | undefined
): Readonly<{ enabled: boolean; pageGap: number; settings: PageSettings }> {
  const needsPlugin =
    enabledProp === undefined ||
    pageGapProp === undefined ||
    pageProp === undefined;
  const cachedPluginRef = useRef<PaginationState>({
    enabled: true,
    page: DEFAULT_PAGE_SETTINGS,
    pageGap: DEFAULT_PAGE_GAP,
  });

  const subPlugin = useCallback(
    (cb: () => void) =>
      needsPlugin ? subscribePaginationPluginStore(editor, cb) : NOOP,
    [editor, needsPlugin]
  );
  const readPlugin = useCallback((): PaginationState => {
    if (!needsPlugin) return cachedPluginRef.current;
    const next = readPaginationPluginState(editor);
    const prev = cachedPluginRef.current;
    if (
      prev.enabled === next.enabled &&
      prev.pageGap === next.pageGap &&
      samePageSettings(prev.page, next.page)
    ) {
      return prev;
    }
    cachedPluginRef.current = next;
    return next;
  }, [editor, needsPlugin]);
  const pluginState = useSyncExternalStore(subPlugin, readPlugin, readPlugin);

  const cachedPageRef = useRef<PageSettings | null>(null);
  const subPage = useCallback(
    (cb: () => void) =>
      editor && isPageSettingsStateField(pageProp)
        ? editor.subscribe((c) => {
            if (
              c.changed.hasAny('state', 'configuration', 'records') ||
              c.dirtyStateKeys?.includes(pageProp.key)
            ) {
              cb();
            }
          })
        : NOOP,
    [editor, pageProp]
  );
  const readPage = useCallback((): PageSettings => {
    const resolved = isPageSettingsStateField(pageProp)
      ? editor
        ? fieldGet(editor, pageProp)
        : pageProp.initial()
      : typeof pageProp === 'function'
        ? pageProp()
        : pageProp;
    const next = resolved ?? pluginState.page ?? DEFAULT_PAGE_SETTINGS;
    if (
      cachedPageRef.current &&
      samePageSettings(cachedPageRef.current, next)
    ) {
      return cachedPageRef.current;
    }
    cachedPageRef.current = next;
    return next;
  }, [editor, pageProp, pluginState.page]);
  const settings = useSyncExternalStore(subPage, readPage, readPage);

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
  const fitZoom =
    isPagedForFit && fitContainerWidth > 0 && fitContainerWidth < surfaceWidth
      ? Math.min(
          1,
          Math.max(0.2, (fitContainerWidth - 16) / Math.max(1, surfaceWidth))
        )
      : 1;
  const isFitZoomed = isPagedForFit && Math.abs(fitZoom - 1) > 1e-4;
  const fitUnscaledWidth = isFitZoomed
    ? Math.max(surfaceWidth, Math.floor((fitContainerWidth - 0.5) / fitZoom))
    : surfaceWidth;
  const effH = fitContentHeight > 0 ? fitContentHeight : totalHeight;
  const fitScaledHeight =
    isFitZoomed && effH > 0 ? Math.ceil(effH * fitZoom) : 0;

  useIsomorphicLayoutEffect(() => {
    const container = fitToContainer ? fitContainerRef.current : null;
    if (!container) return undefined;
    const update = () => {
      const n = container.clientWidth;
      setFitContainerWidth((p) => (p === n ? p : n));
    };
    if (typeof ResizeObserver === 'undefined') {
      update();
      return undefined;
    }
    const stop = observePaginationElementResize([container], update);
    update();
    return stop;
  }, [fitToContainer]);

  useIsomorphicLayoutEffect(() => {
    const content = isFitZoomed ? fitContentRef.current : null;
    if (!content) return undefined;
    return observePaginationElementResize(
      [content],
      () => {
        const n = content.offsetHeight;
        setFitContentHeight((p) => (p === n ? p : n));
      },
      { immediate: true }
    );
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
    nextIntro?: InternalLayoutIntrospector | null
  ) => void;
  sliceStateRef: RefObject<PageSliceState | null>;
  surfaceRef: RefObject<HTMLDivElement | null>;
}>) {
  const internalHostRef = useRef<HTMLElement | null>(null);
  const [mountedHost, setMountedHost] = useState<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(
    () =>
      editor ? registerPrimaryEditableRef(editor, internalHostRef) : undefined,
    [editor]
  );

  useIsomorphicLayoutEffect(() => {
    const cur =
      (editableRef?.current?.isConnected ? editableRef.current : null) ??
      findEditableInside(surfaceRef.current, editor) ??
      editableRef?.current ??
      null;
    const prev = internalHostRef.current;
    internalHostRef.current = cur;
    if (cur !== mountedHost || cur !== prev) {
      if (cur !== mountedHost) setMountedHost(cur);
      notifyPrimaryEditableRefListeners(editor);
    }
  });

  useIsomorphicLayoutEffect(() => {
    const host = mountedHost;
    if (!host) return undefined;
    const obs =
      host.parentElement && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            const next =
              editableRef?.current ??
              findEditableInside(surfaceRef.current, editor);
            internalHostRef.current = next;
            if (next !== host) setMountedHost(next);
          })
        : null;
    if (host.parentElement) {
      obs?.observe(host.parentElement, { childList: true });
    }
    const sigs = breakMarginSigRef.current;
    const idxMap = indexByKeyRef.current;
    return () => {
      obs?.disconnect();
      clearEditablePaginationAttrs(host);
      sliceStateRef.current = null;
      sigs.clear();
      idxMap.clear();
      publish(host, null, null);
    };
  }, [
    breakMarginSigRef,
    editableRef,
    editor,
    indexByKeyRef,
    mountedHost,
    publish,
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
  const lastRef = useRef<ChromeMarginInsets>(chromeInsets);
  const epochRef = useRef<{ changes: number }>({ changes: 0 });
  const prevRef = useRef<{
    enabled: boolean;
    hasChromeBands: boolean;
    mountedHost: HTMLElement | null;
    settings: PageSettings;
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    if (enabled && hasChromeBands) return;
    if (
      (lastRef.current.headerHeight ?? 0) !== 0 ||
      (lastRef.current.footerHeight ?? 0) !== 0
    ) {
      const zero: ChromeMarginInsets = { footerHeight: 0, headerHeight: 0 };
      lastRef.current = zero;
      setChromeInsets(zero);
    }
  }, [enabled, hasChromeBands]);

  useIsomorphicLayoutEffect(() => {
    const p = prevRef.current;
    if (
      !p ||
      p.enabled !== enabled ||
      p.hasChromeBands !== hasChromeBands ||
      p.mountedHost !== mountedHost ||
      p.settings !== settings
    ) {
      epochRef.current.changes = 0;
      prevRef.current = { enabled, hasChromeBands, mountedHost, settings };
    }
    if (!enabled || !hasChromeBands || !breaksRef.current) return undefined;
    return attachChromeBandObservers({
      breaksEl: breaksRef.current,
      editableRef,
      editor,
      epochRef,
      lastInsetsRef: lastRef,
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
  editor,
  enabled,
  mountedHost,
  virtualizedSyncRef,
}: Readonly<{
  editor: Editor | null;
  enabled: boolean;
  mountedHost: HTMLElement | null;
  virtualizedSyncRef: RefObject<(() => void) | null>;
}>) {
  const [vChild, setVChild] = useState<VirtualizedPaginationChildConfig | null>(
    null
  );
  const vChildRef = useRef<VirtualizedPaginationChildConfig | null>(null);

  const registerVirtualizedChild = useCallback(
    (config: VirtualizedPaginationChildConfig | null) => {
      if (sameVirtualizedChildConfig(vChildRef.current, config)) return;
      vChildRef.current = config;
      setVChild(config);
    },
    []
  );

  const notifyMountedBlocksChanged = useCallback(() => {
    virtualizedSyncRef.current?.();
  }, [virtualizedSyncRef]);
  const root =
    mountedHost?.getAttribute('data-editor-root') ||
    editor?.state.root ||
    'main';
  const paginationBridge = useMemo<PaginationViewportBridge>(
    () => ({
      editor,
      enabled,
      notifyMountedBlocksChanged,
      pagedViewportPlan: null,
      registerVirtualizedChild,
      root,
    }),
    [
      editor,
      enabled,
      notifyMountedBlocksChanged,
      registerVirtualizedChild,
      root,
    ]
  );

  return {
    hasVirtualizedChild: Boolean(vChild && !vChild.printing),
    paginationBridge,
    virtualizedChildRef: vChildRef,
    virtualizedScrollElement:
      vChild?.scrollElement &&
      !vChild.scrollElement.hasAttribute('data-editor-pagination-shell')
        ? vChild.scrollElement
        : null,
  };
}
