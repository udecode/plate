import React, {
  type ReactElement,
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { blockOf, type NodeKey, rangeOf, selectionOf } from '../../../core';
import type { PageLayoutSnapshot } from '../../../pagination';
import { findPageRangeInBounds } from '../../../pagination/layout-adapter';
import { useOptionalEditor } from '../../../react/context';
import {
  createSharedPaginationResizeHandle,
  subscribeEditableDomMutations,
} from './dom-helpers';
import { usePageLayout, usePageOfBlock, useResolvedEditableRef } from './hooks';
import { useEditableRef } from './pagination-layout.internal';
import { PaginationContext } from './stores';
import {
  GET_NULL,
  NOOP,
  type PageBox,
  type PageOverlayProps,
  useIsomorphicLayoutEffect,
  type UsePageBoxOptions,
  type ViewportRect,
} from './types';

const ATTR_FILTER = ['class', 'data-editor-zoom', 'data-page-zoom', 'style'];

const makePageBox = (
  mode: 'paged' | 'pageless',
  pageIndex: number,
  pageRect: ViewportRect,
  contentRect: ViewportRect,
  clipRect: ViewportRect | null,
  scaleX: number,
  scaleY: number,
  effectiveScale: number,
  trapped: boolean
): PageBox =>
  Object.freeze({
    clipRect,
    contentRect,
    effectiveScale,
    margins: Object.freeze({
      bottom: Math.max(0, pageRect.bottom - contentRect.bottom),
      left: Math.max(0, contentRect.left - pageRect.left),
      right: Math.max(0, pageRect.right - contentRect.right),
      top: Math.max(0, contentRect.top - pageRect.top),
    }),
    mode,
    pageIndex,
    pageRect,
    scaleX,
    scaleY,
    trapped,
    visibleContentRect: intersectOpt(contentRect, clipRect),
    visiblePageRect: intersectOpt(pageRect, clipRect),
  });

const createViewportRect = (
  left: number,
  top: number,
  right: number,
  bottom: number
): ViewportRect => {
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return {
    bottom: top + height,
    height,
    left,
    right: left + width,
    top,
    width,
    x: left,
    y: top,
  };
};

function cutViewportRect(
  rect: ViewportRect,
  clip: ViewportRect
): ViewportRect | null {
  const left = Math.max(rect.left, clip.left);
  const top = Math.max(rect.top, clip.top);
  const right = Math.min(rect.right, clip.right);
  const bottom = Math.min(rect.bottom, clip.bottom);
  if (right <= left || bottom <= top) return null;
  return createViewportRect(left, top, right, bottom);
}

const createReactPortal = (
  children: ReactElement,
  containerInfo: Element
): ReactElement =>
  ({
    $$typeof: Symbol.for('react.portal'),
    children,
    containerInfo,
    implementation: null,
    key: null,
  }) as unknown as ReactElement;

const isHTMLElementNode = (
  value: unknown,
  win?: (Window & typeof globalThis) | null
): value is HTMLElement =>
  (win?.HTMLElement ? value instanceof win.HTMLElement : false) ||
  (typeof HTMLElement !== 'undefined' && value instanceof HTMLElement);

function getFlatTreeParentElement(el: Element): HTMLElement | null {
  if (el.assignedSlot?.parentElement) return el.assignedSlot.parentElement;
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root && 'host' in root && isHTMLElementNode((root as ShadowRoot).host)
    ? ((root as ShadowRoot).host as HTMLElement)
    : null;
}

function isCssContainingBlock(style: CSSStyleDeclaration | undefined): boolean {
  if (!style) return false;
  return (
    (style.transform !== '' && style.transform !== 'none') ||
    (style.filter !== '' && style.filter !== 'none') ||
    (style.perspective !== '' && style.perspective !== 'none') ||
    style.contain.includes('layout') ||
    style.contain.includes('paint')
  );
}

function clipsCssAxes(
  style: CSSStyleDeclaration | undefined,
  _el?: HTMLElement
): {
  readonly x: boolean;
  readonly y: boolean;
} {
  if (!style) return { x: false, y: false };
  const clips = (v: string) =>
    v === 'hidden' || v === 'clip' || v === 'scroll' || v === 'auto';
  return {
    x: clips(style.overflowX || style.overflow),
    y: clips(style.overflowY || style.overflow),
  };
}

type CachedClip = Readonly<{
  axes: Readonly<{ x: boolean; y: boolean }>;
  el: HTMLElement;
  explicitlyCollapsed: boolean;
}>;
type HostClass = Readonly<{
  clipAncestors: readonly CachedClip[];
  pad: Readonly<{ bottom: number; left: number; right: number; top: number }>;
  surfaces: HTMLElement | null;
  trap: HTMLElement | null;
}>;
type PageBoxSub = {
  fallbackPageIndex: number;
  lastBox: PageBox | null;
  notify: (b: PageBox | null) => void;
  pageIndex: number | 'visible';
};
type HostPageBoxStore = {
  classification: HostClass | null;
  cleanup: () => void;
  layout: PageLayoutSnapshot | null;
  subscribers: Set<PageBoxSub>;
  sync: (reason: string) => void;
};

const HOST_STORES = new WeakMap<HTMLElement, HostPageBoxStore>();
const normScale = (v: number) =>
  Number.isFinite(v) && v > 0.01 ? Math.round(v * 10_000) / 10_000 : 1;
const sameRect = (
  a: ViewportRect | null | undefined,
  b: ViewportRect | null | undefined
) =>
  (a ?? null) === (b ?? null) ||
  Boolean(
    a &&
    b &&
    a.left === b.left &&
    a.top === b.top &&
    a.width === b.width &&
    a.height === b.height
  );

const isSamePageBox = (a: PageBox | null, b: PageBox | null): boolean =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.mode === b.mode &&
    a.pageIndex === b.pageIndex &&
    a.effectiveScale === b.effectiveScale &&
    a.scaleX === b.scaleX &&
    a.scaleY === b.scaleY &&
    a.trapped === b.trapped &&
    a.margins.top === b.margins.top &&
    a.margins.right === b.margins.right &&
    a.margins.bottom === b.margins.bottom &&
    a.margins.left === b.margins.left &&
    sameRect(a.pageRect, b.pageRect) &&
    sameRect(a.contentRect, b.contentRect) &&
    sameRect(a.clipRect, b.clipRect) &&
    sameRect(a.visiblePageRect, b.visiblePageRect) &&
    sameRect(a.visibleContentRect, b.visibleContentRect)
  );

const intersectOpt = (
  a: ViewportRect,
  b: ViewportRect | null
): ViewportRect | null => (b ? cutViewportRect(a, b) : a);

function classifyHost(editable: HTMLElement): HostClass {
  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  let trap: HTMLElement | null = null;
  const clipAncestors: CachedClip[] = [];
  for (
    let p = getFlatTreeParentElement(editable);
    p && p !== doc.body && p !== doc.documentElement;
    p = getFlatTreeParentElement(p)
  ) {
    if (!isHTMLElementNode(p, view)) continue;
    const cs = view?.getComputedStyle?.(p);
    if (isCssContainingBlock(cs) || isCssContainingBlock(p.style)) trap = p;
    const axes = clipsCssAxes(cs, p);
    if (axes.x || axes.y) {
      clipAncestors.push({
        axes,
        el: p,
        explicitlyCollapsed:
          cs?.display === 'none' ||
          p.style.width === '0px' ||
          p.style.height === '0px',
      });
    }
  }
  const ecs = view?.getComputedStyle?.(editable);
  const pf = (v: string | undefined) => Number.parseFloat(v || '0') || 0;
  const shell = editable.closest<HTMLElement>(
    '[data-editor-pagination-shell="true"]'
  );
  return {
    clipAncestors,
    pad: {
      bottom: pf(ecs?.paddingBottom),
      left: pf(ecs?.paddingLeft),
      right: pf(ecs?.paddingRight),
      top: pf(ecs?.paddingTop),
    },
    surfaces:
      shell?.querySelector<HTMLElement>(
        ':scope > [data-editor-page-surfaces="true"]'
      ) ?? null,
    trap,
  };
}

function measureClipRect(cls: HostClass, doc: Document): ViewportRect | null {
  const vw =
    doc.documentElement.clientWidth || doc.defaultView?.innerWidth || 0;
  const vh =
    doc.documentElement.clientHeight || doc.defaultView?.innerHeight || 0;
  let [l, t, r, b] =
    vw > 0 && vh > 0
      ? [0, 0, vw, vh]
      : [-Infinity, -Infinity, Infinity, Infinity];
  let hasBounds = vw > 0 && vh > 0;
  for (const c of cls.clipAncestors) {
    if (!c.el.isConnected) continue;
    const rect = c.el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0 && !c.explicitlyCollapsed) continue;
    if (c.axes.x) {
      l = Math.max(l, rect.left);
      r = Math.min(r, rect.right);
      hasBounds = true;
    }
    if (c.axes.y) {
      t = Math.max(t, rect.top);
      b = Math.min(b, rect.bottom);
      hasBounds = true;
    }
  }
  if (!hasBounds || ![l, t, r, b].every(Number.isFinite)) return null;
  return r <= l || b <= t
    ? createViewportRect(l, t, l, t)
    : createViewportRect(l, t, r, b);
}

function computeSubBox(
  cls: HostClass,
  clipRect: ViewportRect | null,
  containerRect: DOMRect | null,
  editableRect: DOMRect,
  trapRect: DOMRect | null,
  layout: PageLayoutSnapshot | null,
  surfaceW: number,
  totalH: number,
  editable: HTMLElement,
  sub: PageBoxSub
): { box: PageBox | null; pageSurface: HTMLElement | null } {
  const trapped = cls.trap !== null;
  const trackVisible = sub.pageIndex === 'visible';
  const targetIdx: number =
    typeof sub.pageIndex === 'number' ? sub.pageIndex : sub.fallbackPageIndex;

  const measurePage = (idx: number) => {
    const page = layout?.pages[idx];
    if (!page) return null;
    const ps =
      cls.surfaces?.querySelector<HTMLElement>(
        `:scope > [data-editor-page-surface="true"][data-editor-page-index="${idx}"]`
      ) ?? null;
    const sr = ps?.getBoundingClientRect();
    if (sr && sr.width > 0 && sr.height > 0) {
      return {
        idx,
        ps,
        rect: createViewportRect(sr.left, sr.top, sr.right, sr.bottom),
        sx: page.width > 0 ? normScale(sr.width / page.width) : 1,
        sy: page.height > 0 ? normScale(sr.height / page.height) : 1,
      };
    }
    if (containerRect && containerRect.width > 0 && containerRect.height > 0) {
      const sw = surfaceW || page.width;
      const th = totalH || page.height;
      const sx = sw > 0 ? normScale(containerRect.width / sw) : 1;
      const sy = th > 0 ? normScale(containerRect.height / th) : sx;
      const pl = containerRect.left + ((sw - page.width) / 2) * sx;
      const pt = containerRect.top + page.top * sy;
      return {
        idx,
        ps,
        rect: createViewportRect(
          pl,
          pt,
          pl + page.width * sx,
          pt + page.height * sy
        ),
        sx,
        sy,
      };
    }
    if (editableRect.width <= 0 || editableRect.height <= 0) return null;
    const sx = page.width > 0 ? normScale(editableRect.width / page.width) : 1;
    const sy =
      editable.offsetHeight > 0
        ? normScale(editableRect.height / editable.offsetHeight)
        : totalH > 0
          ? normScale(editableRect.height / totalH)
          : sx;
    const pt = editableRect.top + page.top * sy;
    return {
      idx,
      ps,
      rect: createViewportRect(
        editableRect.left,
        pt,
        editableRect.left + page.width * sx,
        pt + page.height * sy
      ),
      sx,
      sy,
    };
  };

  if (layout && layout.pages.length > 0) {
    let chosen: ReturnType<typeof measurePage> = null;
    if (trackVisible) {
      const count = layout.pages.length;
      let indices: number[];
      if (count <= 6) {
        indices = Array.from({ length: count }, (_, i) => i);
      } else if (
        clipRect &&
        totalH > 0 &&
        ((containerRect && containerRect.height > 0) || editableRect.height > 0)
      ) {
        const originTop =
          containerRect && containerRect.height > 0
            ? containerRect.top
            : editableRect.top;
        const sy =
          (containerRect && containerRect.height > 0
            ? containerRect.height
            : editableRect.height) / totalH;
        const r =
          sy > 0.001
            ? findPageRangeInBounds(
                layout.pages,
                (clipRect.top - originTop) / sy,
                (clipRect.bottom - originTop) / sy,
                2
              )
            : null;
        indices = r
          ? Array.from(
              { length: r.endIndex - r.startIndex + 1 },
              (_, k) => r.startIndex + k
            )
          : [Math.max(0, Math.min(sub.fallbackPageIndex, count - 1))];
      } else {
        indices = [Math.max(0, Math.min(sub.fallbackPageIndex, count - 1))];
      }
      let bestOverlap = 0;
      for (const idx of indices) {
        const cand = measurePage(idx);
        if (!cand) continue;
        if (!clipRect) {
          if (idx === sub.fallbackPageIndex || !chosen) {
            chosen = cand;
            if (idx === sub.fallbackPageIndex) break;
          }
          continue;
        }
        const ov =
          Math.min(cand.rect.bottom, clipRect.bottom) -
          Math.max(cand.rect.top, clipRect.top);
        if (
          ov > bestOverlap + 0.5 ||
          (ov > 0 &&
            Math.abs(ov - bestOverlap) <= 0.5 &&
            idx === sub.fallbackPageIndex)
        ) {
          bestOverlap = ov;
          chosen = cand;
        }
      }
      chosen ??= measurePage(
        Math.max(0, Math.min(sub.fallbackPageIndex, count - 1))
      );
    } else {
      chosen = measurePage(targetIdx);
    }
    const page = chosen ? layout.pages[chosen.idx] : null;
    if (!chosen || !page) return { box: null, pageSurface: null };
    const { rect: pageRect, sx: scaleX, sy: scaleY } = chosen;
    const cl = pageRect.left + page.contentRect.left * scaleX;
    const ct = pageRect.top + page.contentRect.top * scaleY;
    const contentRect = createViewportRect(
      cl,
      ct,
      cl + page.contentRect.width * scaleX,
      ct + page.contentRect.height * scaleY
    );
    return {
      box: makePageBox(
        'paged',
        chosen.idx,
        pageRect,
        contentRect,
        clipRect,
        scaleX,
        scaleY,
        page.width > 0 ? normScale(pageRect.width / page.width) : scaleY,
        trapped
      ),
      pageSurface: chosen.ps,
    };
  }

  if (
    (!trackVisible && targetIdx !== 0) ||
    editableRect.width <= 0 ||
    editableRect.height <= 0
  ) {
    return { box: null, pageSurface: null };
  }
  const scaleX =
    editable.offsetWidth > 0
      ? normScale(editableRect.width / editable.offsetWidth)
      : cls.trap && cls.trap.offsetWidth > 0 && trapRect
        ? normScale(trapRect.width / cls.trap.offsetWidth)
        : 1;
  const scaleY =
    editable.offsetHeight > 0
      ? normScale(editableRect.height / editable.offsetHeight)
      : cls.trap && cls.trap.offsetHeight > 0 && trapRect
        ? normScale(trapRect.height / cls.trap.offsetHeight)
        : 1;
  const pageRect = createViewportRect(
    editableRect.left,
    editableRect.top,
    editableRect.right,
    editableRect.bottom
  );
  const cl = pageRect.left + cls.pad.left * scaleX;
  const ct = pageRect.top + cls.pad.top * scaleY;
  const contentRect = createViewportRect(
    cl,
    ct,
    Math.max(cl, pageRect.right - cls.pad.right * scaleX),
    Math.max(ct, pageRect.bottom - cls.pad.bottom * scaleY)
  );
  return {
    box: makePageBox(
      'pageless',
      0,
      pageRect,
      contentRect,
      clipRect,
      scaleX,
      scaleY,
      scaleX,
      trapped
    ),
    pageSurface: null,
  };
}

function acquireStore(
  editable: HTMLElement,
  initialLayout: PageLayoutSnapshot | null
): HostPageBoxStore {
  const existing = HOST_STORES.get(editable);
  if (existing) {
    existing.layout = initialLayout;
    return existing;
  }

  const doc = editable.ownerDocument;
  const view = doc.defaultView;
  const rootNode = editable.getRootNode();
  const shadowRoot =
    view && rootNode instanceof view.ShadowRoot ? rootNode : null;
  const MutObs =
    view?.MutationObserver ??
    (typeof MutationObserver === 'function' ? MutationObserver : null);
  const NodeCtor = view?.Node ?? (typeof Node === 'function' ? Node : null);

  let cachedLayout: PageLayoutSnapshot | null = null;
  let cachedSW = 0;
  let cachedTH = 0;
  const observedResize = new Set<HTMLElement>();
  const observedMut = new Set<HTMLElement>();
  let observedSurfaces: HTMLElement | null = null;

  const store: HostPageBoxStore = {
    classification: null,
    cleanup: NOOP,
    layout: initialLayout,
    subscribers: new Set(),
    sync: NOOP,
  };

  const resizeHandle = createSharedPaginationResizeHandle(() =>
    store.sync('resize')
  );
  const mutObs = MutObs ? new MutObs(() => store.sync('mutation')) : null;
  const stopEditableWatch = subscribeEditableDomMutations(
    editable,
    (records) => {
      if (
        records.some(
          (r) =>
            r.type === 'attributes' &&
            r.target === editable &&
            r.attributeName !== null &&
            ATTR_FILTER.includes(r.attributeName)
        )
      ) {
        store.sync('mutation');
      }
    },
    { attributeFilter: ATTR_FILTER }
  );

  const sync = (reason: string) => {
    if (!editable.isConnected) {
      for (const sub of store.subscribers) {
        if (sub.lastBox !== null) {
          sub.lastBox = null;
          sub.notify(null);
        }
      }
      return;
    }
    if (reason !== 'scroll' || !store.classification) {
      store.classification = classifyHost(editable);
      if (mutObs) {
        const nextMut = new Set<HTMLElement>();
        for (
          let p = editable.parentElement;
          p && p !== doc.body && p !== doc.documentElement;
          p = p.parentElement
        ) {
          nextMut.add(p);
        }
        const changed =
          observedSurfaces !== store.classification.surfaces ||
          nextMut.size !== observedMut.size ||
          Array.from(nextMut).some((t) => !observedMut.has(t));
        if (changed) {
          mutObs.disconnect();
          observedMut.clear();
          observedSurfaces = store.classification.surfaces;
          for (const t of nextMut) {
            mutObs.observe(t, {
              attributeFilter: ATTR_FILTER,
              attributes: true,
            });
            observedMut.add(t);
          }
          if (observedSurfaces) {
            mutObs.observe(observedSurfaces, { childList: true });
          }
        }
      }
    }

    const { classification: cls, layout } = store;
    if (layout !== cachedLayout) {
      cachedLayout = layout;
      const last = layout?.pages.at(-1);
      cachedTH = last ? last.top + last.height : 0;
      cachedSW = layout
        ? layout.pages.reduce((m, p) => Math.max(m, p.width), 0)
        : 0;
    }

    const clipRect = measureClipRect(cls, doc);
    const containerRect = cls.surfaces?.getBoundingClientRect() ?? null;
    const editableRect = editable.getBoundingClientRect();
    const trapRect =
      !layout && cls.trap ? cls.trap.getBoundingClientRect() : null;

    const desiredResize = new Set<HTMLElement>([editable]);
    if (editable.parentElement) desiredResize.add(editable.parentElement);
    if (cls.surfaces) desiredResize.add(cls.surfaces);
    if (cls.trap) {
      desiredResize.add(cls.trap);
      if (cls.trap.parentElement) desiredResize.add(cls.trap.parentElement);
    }
    for (const c of cls.clipAncestors) desiredResize.add(c.el);

    const cache = new Map<
      string,
      { box: PageBox | null; pageSurface: HTMLElement | null }
    >();
    for (const sub of store.subscribers) {
      const ck =
        sub.pageIndex === 'visible'
          ? `v:${sub.fallbackPageIndex}`
          : `p:${sub.pageIndex}`;
      let res = cache.get(ck);
      if (!res) {
        res = computeSubBox(
          cls,
          clipRect,
          containerRect,
          editableRect,
          trapRect,
          layout,
          cachedSW,
          cachedTH,
          editable,
          sub
        );
        cache.set(ck, res);
      }
      if (res.pageSurface) desiredResize.add(res.pageSurface);
      if (!isSamePageBox(sub.lastBox, res.box)) {
        sub.lastBox = res.box;
        sub.notify(res.box);
      }
    }

    for (const el of Array.from(observedResize)) {
      if (!desiredResize.has(el)) {
        resizeHandle.untrack(el);
        observedResize.delete(el);
      }
    }
    for (const el of desiredResize) {
      if (!observedResize.has(el)) {
        resizeHandle.track(el);
        observedResize.add(el);
      }
    }
  };

  store.sync = sync;
  const onResize = () => sync('resize');
  const onTransition = () => sync('transition');
  const onScroll = (e: Event) => {
    const t = e.target;
    if (
      !t ||
      t === view ||
      t === doc ||
      t === shadowRoot ||
      t === doc.documentElement ||
      t === doc.body ||
      t === editable ||
      (NodeCtor && t instanceof NodeCtor && t.contains(editable))
    ) {
      sync('scroll');
    }
  };
  const passive = { capture: true, passive: true } as const;
  const toggleListeners = (bind: boolean) => {
    if (bind) {
      view?.addEventListener('resize', onResize, { passive: true });
      view?.addEventListener('scroll', onScroll, passive);
      shadowRoot?.addEventListener('scroll', onScroll, passive);
      doc.addEventListener('transitionend', onTransition, passive);
      doc.addEventListener('animationend', onTransition, passive);
    } else {
      view?.removeEventListener('resize', onResize);
      view?.removeEventListener('scroll', onScroll, true);
      shadowRoot?.removeEventListener('scroll', onScroll, true);
      doc.removeEventListener('transitionend', onTransition, true);
      doc.removeEventListener('animationend', onTransition, true);
    }
  };
  toggleListeners(true);

  store.cleanup = () => {
    resizeHandle.disconnect();
    observedResize.clear();
    mutObs?.disconnect();
    observedMut.clear();
    stopEditableWatch();
    toggleListeners(false);
  };

  HOST_STORES.set(editable, store);
  return store;
}

/** Measures viewport geometry and margins for the visible or specified page box. */
export function usePageBox(options?: UsePageBoxOptions): PageBox | null {
  const ctx = useContext(PaginationContext);
  const editor = useOptionalEditor();
  const editorEditableRef = useEditableRef();
  const resolvedEditableRef = useResolvedEditableRef(options?.editableRef);
  const layout = usePageLayout(options?.editableRef);
  const enabled = options?.enabled ?? true;
  const pageTarget = options?.pageIndex ?? 'visible';
  const trackActive = enabled && pageTarget === 'active' && editor !== null;

  const subscribeActive = useCallback(
    (onChange: () => void) =>
      trackActive && editor ? editor.subscribe(() => onChange()) : NOOP,
    [editor, trackActive]
  );
  const getActiveKey = useCallback((): NodeKey | null => {
    if (!trackActive || !editor) return null;
    const sel = selectionOf(editor);
    if (sel?.kind === 'node') return sel.keys[0] ?? null;
    const range = rangeOf(sel);
    return range ? (blockOf(editor, range.focus)?.key ?? null) : null;
  }, [editor, trackActive]);
  const activeKey = useSyncExternalStore(
    subscribeActive,
    getActiveKey,
    GET_NULL
  );
  const activeLoc = usePageOfBlock(
    trackActive ? activeKey : null,
    resolvedEditableRef
  );
  const fallbackIdx =
    activeLoc?.pageIndex ?? Math.max(0, (ctx?.visiblePageNumber ?? 1) - 1);
  const targetIdx: number | 'visible' =
    pageTarget === 'visible'
      ? 'visible'
      : typeof pageTarget === 'number'
        ? pageTarget
        : fallbackIdx;

  const cellRef = useRef<{
    box: PageBox | null;
    listeners: Set<() => void>;
  } | null>(null);
  cellRef.current ??= { box: null, listeners: new Set() };
  const subscribe = useCallback((l: () => void) => {
    cellRef.current?.listeners.add(l);
    return () => {
      cellRef.current?.listeners.delete(l);
    };
  }, []);
  const getSnapshot = useCallback(
    () => (enabled ? (cellRef.current?.box ?? null) : null),
    [enabled]
  );

  const bindRef = useRef<{
    cleanup: (() => void) | null;
    editable: HTMLElement | null;
    enabled: boolean;
    fallbackIdx: number;
    isConnected: boolean;
    layout: PageLayoutSnapshot | null;
    store: HostPageBoxStore | null;
    sub: PageBoxSub | null;
    targetIdx: number | 'visible';
  } | null>(null);

  useIsomorphicLayoutEffect(() => {
    const cell = cellRef.current;
    if (!cell) return;
    const emit = (next: PageBox | null) => {
      if (isSamePageBox(cell.box, next)) return;
      cell.box = next;
      for (const l of cell.listeners) l();
    };
    const p = resolvedEditableRef?.current;
    const f = ctx?.hostRef.current ?? editorEditableRef?.current;
    const editable = enabled
      ? p?.isConnected
        ? p
        : f?.isConnected
          ? f
          : (p ?? f ?? null)
      : null;
    const isConnected = editable?.isConnected ?? false;
    const prev = bindRef.current;

    if (
      prev &&
      prev.editable === editable &&
      prev.enabled === enabled &&
      prev.isConnected === isConnected
    ) {
      if (
        prev.layout === layout &&
        prev.fallbackIdx === fallbackIdx &&
        prev.targetIdx === targetIdx
      ) {
        return;
      }
      if (prev.store && prev.sub) {
        prev.layout = layout;
        prev.fallbackIdx = fallbackIdx;
        prev.targetIdx = targetIdx;
        prev.store.layout = layout;
        prev.sub.fallbackPageIndex = fallbackIdx;
        prev.sub.pageIndex = targetIdx;
        prev.store.sync('layout');
        emit(prev.sub.lastBox);
        return;
      }
    }

    prev?.cleanup?.();
    if (!enabled || !editable) {
      bindRef.current = null;
      emit(null);
      return;
    }

    const store = acquireStore(editable, layout);
    const sub: PageBoxSub = {
      fallbackPageIndex: fallbackIdx,
      lastBox: null,
      notify: emit,
      pageIndex: targetIdx,
    };
    store.subscribers.add(sub);
    store.layout = layout;
    bindRef.current = {
      cleanup: () => {
        store.subscribers.delete(sub);
        if (store.subscribers.size === 0) {
          store.cleanup();
          HOST_STORES.delete(editable);
        }
      },
      editable,
      enabled,
      fallbackIdx,
      isConnected,
      layout,
      store,
      sub,
      targetIdx,
    };
    store.sync('layout');
    emit(sub.lastBox);
  });

  useIsomorphicLayoutEffect(
    () => () => {
      bindRef.current?.cleanup?.();
      bindRef.current = null;
    },
    []
  );
  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

/** Positions overlay content anchored to a specific page frame or content box. */
export function PageOverlay({
  anchor = 'page',
  children,
  className,
  dataSlot = 'page-overlay',
  editableRef,
  enabled = true,
  pageIndex,
  style,
  ...rest
}: PageOverlayProps): ReactElement | null {
  const targetRef = useResolvedEditableRef(editableRef);
  const box = usePageBox({ editableRef, enabled, pageIndex });
  const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);

  useIsomorphicLayoutEffect(() => {
    const next =
      enabled && box?.trapped
        ? (targetRef?.current?.ownerDocument?.body ??
          (typeof document !== 'undefined' ? document.body : null))
        : null;
    setPortalHost((prev) => (prev === next ? prev : next));
  }, [box?.trapped, enabled, targetRef]);

  if (!enabled || !box) return null;
  const rect =
    anchor === 'content'
      ? box.contentRect
      : anchor === 'visible-content'
        ? (box.visibleContentRect ?? null)
        : anchor === 'visible-page'
          ? (box.visiblePageRect ?? null)
          : box.pageRect;
  if (!rect) return null;
  const content = typeof children === 'function' ? children(box) : children;
  if (content == null) return null;

  const target = box.trapped
    ? (portalHost ?? (typeof document !== 'undefined' ? document.body : null))
    : null;
  const overlay = React.createElement(
    'div',
    {
      ...rest,
      className,
      'data-page-overlay': 'true',
      'data-page-overlay-anchor': anchor,
      ...(target ? { 'data-page-overlay-portaled': 'true' } : {}),
      'data-slot': dataSlot,
      style: {
        height: rect.height,
        left: rect.left,
        position: 'fixed',
        top: rect.top,
        width: rect.width,
        ...style,
      },
    },
    content
  );
  return target ? createReactPortal(overlay, target) : overlay;
}
