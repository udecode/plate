import React, {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type {
  Editor as EditorType,
  EditorStateField,
  Element as EditorElementNode,
} from '..';
import { useEditor } from '../react';
import { findScrollableAncestor } from '../react/scroll-root';
import type {
  PageLayoutPage,
  PageLayoutSnapshot,
  PageMargins,
  PageSectionSettings,
  PageSettings,
  PageSettingsSource,
} from './index';
import {
  blockFlowFlags,
  buildPageLayoutSnapshot,
  computeIncrementalPageBreaks,
  computePageBreaks,
  computeTableRowSpanGroups,
  DEFAULT_PAGE_GAP,
  DEFAULT_PAGE_SETTINGS,
  flowHintsFromFlags,
  normalizePageMargins,
  pageContentStart,
  type PageSliceState,
  pageTopOffset,
  type ResolvedPageMetrics,
  resolveSectionPageMetrics,
  samePageLayoutSnapshot,
  samePageSettings,
  type SlicerBlockInput,
  type TableRowCellSpan,
  totalPagesHeight,
} from './page-slicer.internal';

export type {
  PageColumns,
  PageLayoutPage,
  PageLayoutSnapshot,
  PageMargins,
  PageOrientation,
  PagePreset,
  PageRect,
  PageSectionBreak,
  PageSectionSettings,
  PageSettings,
  PageSettingsJson,
  PageSettingsSource,
  PageSizePx,
  PageStoryRoots,
} from './index';
export {
  PAGE_SETTINGS_FIELD_KEY,
  pageSettingsCodec,
  paginationPageField,
} from './index';

/** Props passed to page sheet, header, and footer renderers inside `PaginationSurface`. */
export type PaginationRenderPageProps = Readonly<{
  page: PageLayoutPage;
  pageCount: number;
  section?: PageSectionSettings;
  sectionIndex: number;
  sectionPageIndex: number;
  settings: PageSettings;
}>;

/** Props for `PaginationSurface`, the zero-remount native-DOM pagination wrapper over `<EditorContent />`. */
export type PaginationSurfaceProps = Readonly<{
  children: React.ReactNode;
  className?: string;
  editableRef: React.RefObject<HTMLElement | null>;
  enabled?: boolean;
  page?: PageSettingsSource;
  pageGap?: number;
  renderFooter?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderHeader?: (props: PaginationRenderPageProps) => React.ReactNode;
  renderPage?: (props: PaginationRenderPageProps) => React.ReactNode;
  style?: React.CSSProperties;
}>;

// --- Host-keyed PageLayoutSnapshot store (exact mounted Editable identity) ---

type LayoutListener = () => void;

type HostLayoutStore = {
  listeners: Set<LayoutListener>;
  snapshot: PageLayoutSnapshot | null;
};

type RefWatcher = {
  listener: LayoutListener;
  ref: React.RefObject<HTMLElement | null>;
};

const HOST_LAYOUT_STORES = new WeakMap<HTMLElement, HostLayoutStore>();
const ALL_REF_WATCHERS = new Set<RefWatcher>();
const NOOP_SUBSCRIBE = () => () => {};
const GET_ZERO = () => 0;
const GET_NULL = () => null;

const getHostLayoutStore = (host: HTMLElement): HostLayoutStore => {
  let store = HOST_LAYOUT_STORES.get(host);

  if (!store) {
    store = { listeners: new Set(), snapshot: null };
    HOST_LAYOUT_STORES.set(host, store);
  }

  return store;
};

const publishHostLayoutSnapshot = (
  host: HTMLElement,
  next: PageLayoutSnapshot | null
) => {
  const store = getHostLayoutStore(host);

  if (samePageLayoutSnapshot(store.snapshot, next)) return;

  store.snapshot = next;
  store.listeners.forEach((listener) => listener());
  for (const watcher of ALL_REF_WATCHERS) {
    if (next === null || watcher.ref.current === host) {
      watcher.listener();
    }
  }
};

/**
 * Subscribe to the latest committed `PageLayoutSnapshot` for one exact mounted
 * editable element. Returns `null` when pagination is disabled or unmounted.
 */
export function usePageLayout(
  editableRef: React.RefObject<HTMLElement | null>
): PageLayoutSnapshot | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const watcher: RefWatcher = {
        listener: onStoreChange,
        ref: editableRef,
      };

      ALL_REF_WATCHERS.add(watcher);
      const host = editableRef.current;
      const store = host ? getHostLayoutStore(host) : null;

      store?.listeners.add(onStoreChange);

      return () => {
        ALL_REF_WATCHERS.delete(watcher);
        store?.listeners.delete(onStoreChange);
      };
    },
    [editableRef]
  );

  const getSnapshot = useCallback(() => {
    const host = editableRef.current;

    return host ? (HOST_LAYOUT_STORES.get(host)?.snapshot ?? null) : null;
  }, [editableRef]);

  return useSyncExternalStore(subscribe, getSnapshot, GET_NULL);
}

// --- Per-row React-owned table break store ---

type RowBreakStore = {
  clearAll: () => boolean;
  get: (key: string) => number;
  setAll: (next: ReadonlyMap<string, number>) => boolean;
  subscribe: (key: string, listener: () => void) => () => void;
};

const createRowBreakStore = (): RowBreakStore => {
  const values = new Map<string, number>();
  const listenersByKey = new Map<string, Set<() => void>>();

  const notify = (key: string) => {
    listenersByKey.get(key)?.forEach((listener) => listener());
  };

  return {
    clearAll: () => {
      if (values.size === 0) return false;
      const prevKeys = Array.from(values.keys());

      values.clear();
      prevKeys.forEach(notify);
      return true;
    },
    get: (key) => values.get(key) ?? 0,
    setAll: (next) => {
      const changed = new Set<string>();

      for (const [key, prevVal] of values) {
        const nextVal = next.get(key) ?? 0;

        if (Math.abs(prevVal - nextVal) > 0.5) {
          changed.add(key);
        }
      }
      for (const [key, nextVal] of next) {
        const prevVal = values.get(key) ?? 0;

        if (Math.abs(prevVal - nextVal) > 0.5) {
          changed.add(key);
        }
      }

      if (changed.size === 0) return false;

      values.clear();
      for (const [key, val] of next) {
        if (val > 0.5) values.set(key, val);
      }
      changed.forEach(notify);
      return true;
    },
    subscribe: (key, listener) => {
      let set = listenersByKey.get(key);

      if (!set) {
        set = new Set();
        listenersByKey.set(key, set);
      }
      set.add(listener);

      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersByKey.delete(key);
      };
    },
  };
};

const TableRowPageBreakContext = createContext<RowBreakStore | null>(null);

/**
 * Return the view-only page-break spacer height (in CSS pixels) required before
 * a table row element so it starts cleanly at the top of the next page.
 * Returns `0` with zero subscription overhead when pagination is inactive or absent.
 */
export function useTableRowPageBreak(element: EditorElementNode): number {
  const store = useContext(TableRowPageBreakContext);
  const editor = useEditor();
  const key = store ? editor.key(element) : '';

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      store && key ? store.subscribe(key, onStoreChange) : NOOP_SUBSCRIBE(),
    [key, store]
  );

  const getSnapshot = useCallback(
    () => (store && key ? store.get(key) : 0),
    [key, store]
  );

  return useSyncExternalStore(subscribe, getSnapshot, GET_ZERO);
}

// --- CSP-safe, Shadow-DOM-safe adoptedStyleSheets management ---

type StyleRoot = Document | ShadowRoot;

const BASE_SHEETS = new WeakMap<
  StyleRoot,
  { count: number; sheet: CSSStyleSheet }
>();

const BASE_PAGINATION_CSS = `@media screen {
  [data-editor-paged-id] {
    position: relative !important;
    box-sizing: border-box !important;
    width: var(--editor-page-width) !important;
    height: auto !important;
    min-height: var(--editor-paged-height, var(--editor-page-height)) !important;
    padding-top: var(--editor-page-margin-top) !important;
    padding-right: var(--editor-page-margin-right) !important;
    padding-bottom: var(--editor-page-margin-bottom) !important;
    padding-left: var(--editor-page-margin-left) !important;
    margin-inline: auto !important;
    background-color: transparent !important;
  }
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-gap-row="true"] {
    display: none !important;
  }
}
@media print {
  [data-editor-pagination-shell="true"] {
    min-height: 0 !important;
    height: auto !important;
    overflow: visible !important;
  }
  [data-editor-page-surfaces="true"],
  [data-editor-page-breaks="true"],
  [data-editor-page-gap-row="true"] {
    display: none !important;
  }
}`;

const supportsAdoptedStyleSheets = (root: Node): root is StyleRoot => {
  if (typeof CSSStyleSheet === 'undefined') return false;
  const candidate = root as Partial<StyleRoot>;

  return (
    Array.isArray(candidate.adoptedStyleSheets) &&
    typeof CSSStyleSheet.prototype.replaceSync === 'function'
  );
};

const acquireBaseSheet = (root: StyleRoot): (() => void) => {
  let entry = BASE_SHEETS.get(root);

  if (!entry) {
    const sheet = new CSSStyleSheet();

    sheet.replaceSync(BASE_PAGINATION_CSS);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    entry = { count: 0, sheet };
    BASE_SHEETS.set(root, entry);
  }
  entry.count += 1;

  return () => {
    const current = BASE_SHEETS.get(root);

    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
        (s) => s !== current.sheet
      );
      BASE_SHEETS.delete(root);
    }
  };
};

type InstanceGapSheet = {
  detach: () => void;
  setRootMetrics: (
    pagedId: string,
    metrics: ResolvedPageMetrics,
    totalHeight: number
  ) => void;
  syncBreaks: (
    pagedId: string,
    breaks: ReadonlyMap<string, number>,
    resolveBlockEl: (key: string, index: number) => HTMLElement | undefined,
    indexByKey: ReadonlyMap<string, number>
  ) => void;
  updateBreakMargin: (key: string, marginTopPx: number) => void;
};

const formatRootVars = (
  pagedId: string,
  metrics: ResolvedPageMetrics,
  totalHeight: number
): string =>
  `[data-editor-paged-id="${pagedId}"] {` +
  ` --editor-page-width: ${metrics.pageWidth}px;` +
  ` --editor-page-height: ${metrics.pageHeight}px;` +
  ` --editor-paged-height: ${totalHeight}px;` +
  ` --editor-page-margin-top: ${metrics.margins.top}px;` +
  ` --editor-page-margin-right: ${metrics.margins.right}px;` +
  ` --editor-page-margin-bottom: ${metrics.margins.bottom}px;` +
  ` --editor-page-margin-left: ${metrics.margins.left}px;` +
  ` }`;

const createInstanceGapSheet = (root: StyleRoot | null): InstanceGapSheet => {
  const sheet =
    root && supportsAdoptedStyleSheets(root) ? new CSSStyleSheet() : null;

  if (root && sheet) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  }

  const activeTokens = new Map<
    string,
    {
      el: HTMLElement;
      marginTop: number;
      rule: CSSStyleRule | null;
      token: string;
    }
  >();
  let rootMetricsRule: CSSStyleRule | null = null;
  let lastRootSpec: {
    metrics: ResolvedPageMetrics;
    pagedId: string;
    totalHeight: number;
  } | null = null;
  let tokenSeq = 0;

  const rebuildRules = (pagedId: string) => {
    if (!sheet) return;
    const lines: string[] = [];

    if (lastRootSpec) {
      lines.push(
        formatRootVars(pagedId, lastRootSpec.metrics, lastRootSpec.totalHeight)
      );
    }

    for (const entry of activeTokens.values()) {
      lines.push(
        `[data-editor-paged-id="${pagedId}"]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-gap="${entry.token}"] { margin-top: ${entry.marginTop}px !important; }`
      );
    }

    sheet.replaceSync(
      lines.length > 0 ? `@media screen {\n${lines.join('\n')}\n}` : ''
    );

    const mediaRule = sheet.cssRules[0] as CSSMediaRule | undefined;
    let idx = 0;

    if (lastRootSpec) {
      rootMetricsRule =
        (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
      idx += 1;
    } else {
      rootMetricsRule = null;
    }

    for (const entry of activeTokens.values()) {
      entry.rule =
        (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
      idx += 1;
    }
  };

  return {
    detach: () => {
      for (const entry of activeTokens.values()) {
        entry.el.removeAttribute('data-editor-page-gap');
      }
      activeTokens.clear();
      rootMetricsRule = null;
      lastRootSpec = null;
      if (root && sheet) {
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      }
    },
    setRootMetrics: (pagedId, metrics, totalHeight) => {
      const sameSpec =
        lastRootSpec !== null &&
        lastRootSpec.pagedId === pagedId &&
        lastRootSpec.totalHeight === totalHeight &&
        lastRootSpec.metrics === metrics;

      if (sameSpec && rootMetricsRule) return;

      lastRootSpec = { metrics, pagedId, totalHeight };
      if (rootMetricsRule) {
        rootMetricsRule.style.setProperty(
          '--editor-page-width',
          `${metrics.pageWidth}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-height',
          `${metrics.pageHeight}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-paged-height',
          `${totalHeight}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-top',
          `${metrics.margins.top}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-right',
          `${metrics.margins.right}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-bottom',
          `${metrics.margins.bottom}px`
        );
        rootMetricsRule.style.setProperty(
          '--editor-page-margin-left',
          `${metrics.margins.left}px`
        );
      } else {
        rebuildRules(pagedId);
      }
    },
    syncBreaks: (pagedId, breaks, resolveBlockEl, indexByKey) => {
      let structuralChange = false;

      // Remove breaks no longer active or whose element changed.
      for (const [key, entry] of Array.from(activeTokens)) {
        const targetIdx = indexByKey.get(key);
        const targetEl =
          targetIdx !== undefined ? resolveBlockEl(key, targetIdx) : undefined;

        if (!breaks.has(key) || !targetEl || targetEl !== entry.el) {
          entry.el.removeAttribute('data-editor-page-gap');
          activeTokens.delete(key);
          structuralChange = true;
        }
      }

      // Add new breaks or update existing rule values in place (0 DOM mutations).
      for (const [key, marginTop] of breaks) {
        const targetIdx = indexByKey.get(key);
        const el =
          targetIdx !== undefined ? resolveBlockEl(key, targetIdx) : undefined;

        if (!el) continue;

        const existing = activeTokens.get(key);

        if (existing) {
          if (Math.abs(existing.marginTop - marginTop) > 0.25) {
            existing.marginTop = marginTop;
            if (existing.rule) {
              existing.rule.style.setProperty(
                'margin-top',
                `${marginTop}px`,
                'important'
              );
            } else {
              structuralChange = true;
            }
          }
        } else {
          tokenSeq += 1;
          const token = `g${tokenSeq}`;

          el.setAttribute('data-editor-page-gap', token);
          activeTokens.set(key, { el, marginTop, rule: null, token });
          structuralChange = true;
        }
      }

      if (structuralChange) {
        rebuildRules(pagedId);
      }
    },
    updateBreakMargin: (key, marginTopPx) => {
      const entry = activeTokens.get(key);

      if (!entry) return;
      entry.marginTop = marginTopPx;
      if (entry.rule) {
        entry.rule.style.setProperty(
          'margin-top',
          `${marginTopPx}px`,
          'important'
        );
      }
    },
  };
};

// --- DOM helpers ---

const isStateFieldSource = (
  source: PageSettingsSource
): source is EditorStateField<PageSettings> =>
  typeof source === 'object' && source !== null && 'key' in source;

const resolveZoom = (editable: HTMLElement): number => {
  if (editable.offsetWidth <= 0) return 1;
  const ratio = editable.getBoundingClientRect().width / editable.offsetWidth;

  return Number.isFinite(ratio) && ratio > 0.05 ? ratio : 1;
};

const getDirectBlockKey = (el: HTMLElement, index: number): string => {
  const direct = el.getAttribute('data-editor-node-key');

  if (direct) return direct;
  const nested = el.querySelector<HTMLElement>(
    ':scope [data-editor-node="element"][data-editor-node-key]'
  );

  return nested?.getAttribute('data-editor-node-key') ?? `idx:${index}`;
};

const readBlockFlowHints = (
  el: HTMLElement
): Pick<
  SlicerBlockInput,
  'keepLinesTogether' | 'keepWithNext' | 'pageBreakBefore'
> => {
  const target =
    el.getAttribute('data-editor-node') === 'element'
      ? el
      : (el.querySelector<HTMLElement>(':scope [data-editor-node="element"]') ??
        el);
  const hasAttr = (name: string) =>
    el.getAttribute(name) === 'true' ||
    (target !== el && target.getAttribute(name) === 'true');
  const pageBreakBefore = hasAttr('data-editor-page-break-before');
  const keepWithNext = hasAttr('data-editor-keep-with-next');
  const keepLinesTogether = hasAttr('data-editor-keep-lines-together');

  return {
    ...(keepLinesTogether ? { keepLinesTogether: true } : {}),
    ...(keepWithNext ? { keepWithNext: true } : {}),
    ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
  };
};

const collectDirectBlocks = (editable: HTMLElement) => {
  const elements: HTMLElement[] = [];
  const keys: string[] = [];
  const blockByKey = new Map<string, HTMLElement>();

  for (const child of editable.children) {
    if (
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-editor-root-chrome-ignore')
    ) {
      continue;
    }

    const key = getDirectBlockKey(child, elements.length);

    elements.push(child);
    keys.push(key);
    blockByKey.set(key, child);
  }

  return { blockByKey, elements, keys };
};

const findPaginationScrollContainer = (el: HTMLElement): HTMLElement | null =>
  findScrollableAncestor(el, {
    requireOverflow: true,
    skip: (candidate) => candidate.hasAttribute('data-editor-pagination-shell'),
    startAtParent: true,
  });

type ScrollAnchor = Readonly<{
  el: HTMLElement;
  viewportOffset: number;
}>;

const getRootSelection = (editable: HTMLElement): Selection | null => {
  const rootNode = editable.getRootNode() as Partial<Document>;

  if (typeof rootNode.getSelection === 'function') {
    return rootNode.getSelection();
  }

  return editable.ownerDocument.getSelection();
};

const readActiveBlockAnchor = (
  editable: HTMLElement,
  scroller: HTMLElement | null
): ScrollAnchor | null => {
  const scrollerTop = scroller ? scroller.getBoundingClientRect().top : 0;
  const sel = getRootSelection(editable);

  if (sel && sel.rangeCount > 0 && editable.contains(sel.anchorNode)) {
    let cur: Node | null = sel.anchorNode;

    while (cur && cur.parentNode !== editable) {
      cur = cur.parentNode;
    }
    if (cur instanceof HTMLElement) {
      return {
        el: cur,
        viewportOffset: cur.getBoundingClientRect().top - scrollerTop,
      };
    }
  }

  for (const child of editable.children) {
    if (!(child instanceof HTMLElement)) continue;
    const rect = child.getBoundingClientRect();

    if (rect.bottom > scrollerTop) {
      return { el: child, viewportOffset: rect.top - scrollerTop };
    }
  }

  return null;
};

const restoreScrollAnchor = (
  editable: HTMLElement,
  scroller: HTMLElement | null,
  anchor: ScrollAnchor | null
) => {
  if (!anchor || !anchor.el.isConnected) return;
  const scrollerTop = scroller ? scroller.getBoundingClientRect().top : 0;
  const delta =
    anchor.el.getBoundingClientRect().top - scrollerTop - anchor.viewportOffset;

  if (Math.abs(delta) <= 1) return;
  if (scroller) {
    scroller.scrollTop += delta;
  } else {
    editable.ownerDocument.defaultView?.scrollBy(0, delta);
  }
};

type MeasuredTableMeta = Readonly<{
  firstGroupHeight: number;
  firstRowOffset: number;
  groupStartRow: readonly number[];
  naturalHeight: number;
  rowHeights: readonly number[];
  rowKeys: ReadonlyArray<string | null>;
}>;

/**
 * Return the owned `<table>` ONLY when `blockEl` itself represents a top-level
 * table block (never a table nested inside a columnGroup, callout, or toggle).
 */
const findOwnedTable = (blockEl: HTMLElement): HTMLTableElement | null => {
  const table =
    blockEl instanceof HTMLTableElement
      ? blockEl
      : blockEl.querySelector('table');

  if (!table) return null;
  const closestEditor = table.closest('[data-editor]');

  if (closestEditor && closestEditor !== blockEl.closest('[data-editor]')) {
    return null;
  }

  let cur: HTMLElement | null = table;
  let seenTableElement = false;

  while (cur && cur !== blockEl) {
    if (cur.getAttribute('data-editor-node') === 'element') {
      if (seenTableElement) return null;
      seenTableElement = true;
    }
    cur = cur.parentElement;
  }

  if (
    seenTableElement &&
    blockEl.getAttribute('data-editor-node') === 'element'
  ) {
    return null;
  }

  return table;
};

const measureTableMeta = (
  blockEl: HTMLElement,
  blockRect: DOMRect,
  zoom: number
): MeasuredTableMeta | null => {
  const table = findOwnedTable(blockEl);

  if (!table) return null;

  const tbody = table.tBodies[0];

  if (!tbody) return null;

  const contentRows = Array.from(tbody.children).filter(
    (node): node is HTMLTableRowElement =>
      node instanceof HTMLTableRowElement &&
      node.getAttribute('data-editor-node') === 'element' &&
      !node.hasAttribute('data-editor-root-chrome-ignore')
  );

  if (contentRows.length <= 1) return null;

  const rowSpans: TableRowCellSpan[][] = contentRows.map((tr) =>
    Array.from(tr.cells)
      .filter((cell) => cell.getAttribute('data-editor-node') === 'element')
      .map((cell) => ({
        colSpan: cell.colSpan,
        rowSpan: cell.rowSpan,
      }))
  );
  const groupStartRow = computeTableRowSpanGroups(rowSpans);
  const rowRects = contentRows.map((tr) => tr.getBoundingClientRect());
  const firstRect = rowRects[0];

  if (!firstRect) return null;

  const rowHeights = rowRects.map((rect) => rect.height / zoom);
  let firstGroupHeight = 0;

  for (let r = 0; r < rowHeights.length; r += 1) {
    if (groupStartRow[r] === 0) {
      firstGroupHeight += rowHeights[r] ?? 0;
    } else {
      break;
    }
  }

  return {
    firstGroupHeight,
    firstRowOffset: (firstRect.top - blockRect.top) / zoom,
    groupStartRow,
    naturalHeight: blockRect.height / zoom,
    rowHeights,
    rowKeys: contentRows.map((tr) => tr.getAttribute('data-editor-node-key')),
  };
};

const computeTableBreaksFromMeta = (
  meta: MeasuredTableMeta,
  blockTop: number,
  metrics: ResolvedPageMetrics,
  basePageIndex = 0,
  basePageTop = pageTopOffset(basePageIndex, metrics)
): { addedHeight: number; breaks: Map<string, number> } => {
  const breaks = new Map<string, number>();
  const firstRowTop = blockTop + meta.firstRowOffset;
  const tablePageStart = (p: number) =>
    basePageTop +
    (p - basePageIndex) * metrics.pageStride +
    metrics.margins.top;
  const tablePageEnd = (p: number) => tablePageStart(p) + metrics.contentHeight;
  let pageIndex =
    basePageIndex +
    Math.max(
      0,
      Math.floor(Math.max(0, firstRowTop - basePageTop) / metrics.pageStride)
    );
  let cursorY = firstRowTop;
  let addedHeight = 0;

  const rowStartY = new Array<number>(meta.rowHeights.length);

  for (let r = 0; r < meta.rowHeights.length; r += 1) {
    rowStartY[r] = cursorY;
    const rowH = meta.rowHeights[r] ?? 0;
    const startOfPage = tablePageStart(pageIndex);
    const limit = tablePageEnd(pageIndex);

    if (
      r > 0 &&
      cursorY < startOfPage - 0.5 &&
      (meta.groupStartRow[r] ?? r) === r
    ) {
      const breakKey = meta.rowKeys[r];
      const gapHeight = Math.max(0, Math.round(startOfPage - cursorY));

      if (breakKey && gapHeight > 0 && !breaks.has(breakKey)) {
        breaks.set(breakKey, gapHeight);
        addedHeight += gapHeight;
        cursorY = startOfPage + rowH;
        while (cursorY > tablePageEnd(pageIndex) + 0.5) {
          pageIndex += 1;
        }
        continue;
      }
    }

    if (r > 0 && cursorY + rowH > limit + 0.5) {
      const breakRowIdx = meta.groupStartRow[r] ?? r;
      const breakRowNaturalTop =
        breakRowIdx === r ? cursorY : (rowStartY[breakRowIdx] ?? cursorY);

      if (breakRowIdx > 0 && breakRowNaturalTop > startOfPage + 0.5) {
        const breakKey = meta.rowKeys[breakRowIdx];

        if (breakKey && !breaks.has(breakKey)) {
          pageIndex += 1;
          const targetTop = tablePageStart(pageIndex);
          const gapHeight = Math.max(
            0,
            Math.round(targetTop - breakRowNaturalTop)
          );

          if (gapHeight > 0) {
            breaks.set(breakKey, gapHeight);
            addedHeight += gapHeight;
            let spanHeight = 0;

            for (let k = breakRowIdx; k <= r; k += 1) {
              spanHeight += meta.rowHeights[k] ?? 0;
            }
            cursorY = targetTop + spanHeight;
            while (cursorY > tablePageEnd(pageIndex) + 0.5) {
              pageIndex += 1;
            }
            continue;
          }
        }
      }
    }

    cursorY += rowH;
    while (cursorY > tablePageEnd(pageIndex) + 0.5) {
      pageIndex += 1;
    }
  }

  return { addedHeight, breaks };
};

const MAX_CONVERGENCE_PASSES = 6;

const MAX_INCREMENTAL_DIRTY_INDICES = 256;

const extractDirtyTopLevelIndices = (
  ranges: ReadonlyArray<readonly [number, number]>
): number[] => {
  const dirty = new Set<number>();

  for (const [start, end] of ranges) {
    const low = Math.max(0, start);
    const high = Math.max(low, end);

    if (high - low + 1 > MAX_INCREMENTAL_DIRTY_INDICES) {
      return [];
    }
    for (let index = low; index <= high; index += 1) {
      dirty.add(index);
      if (dirty.size > MAX_INCREMENTAL_DIRTY_INDICES) {
        return [];
      }
    }
  }

  return Array.from(dirty).sort((a, b) => a - b);
};

const clearEditablePaginationAttrs = (editable: HTMLElement) => {
  editable.removeAttribute('data-editor-paged');
  editable.removeAttribute('data-editor-paged-id');
  editable.removeAttribute('data-editor-pagination-measuring');
};

/**
 * Zero-remount native-DOM pagination surface wrapping an ordinary Plite
 * `<EditorContent ref={editableRef} />`. Keeps `{children}` at a stable React
 * slot so toggling `enabled` preserves host DOM identity, focus, caret, IME,
 * scroll anchor, and stateful embeds.
 */
export function PaginationSurface({
  children,
  className,
  editableRef,
  enabled = true,
  page = DEFAULT_PAGE_SETTINGS,
  pageGap = DEFAULT_PAGE_GAP,
  renderFooter,
  renderHeader,
  renderPage,
  style,
}: PaginationSurfaceProps) {
  const editor = useEditor() as EditorType;
  const reactId = useId();
  const pagedId = useMemo(
    () => `p-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [reactId]
  );

  const subscribePageField = useCallback(
    (onStoreChange: () => void) => {
      if (!isStateFieldSource(page)) return NOOP_SUBSCRIBE();

      return editor.subscribeCommit(({ changed }) => {
        if (!changed.hasAny('state') && !changed.hasAny('configuration')) {
          return;
        }
        onStoreChange();
      });
    },
    [editor, page]
  );

  const cachedPageSettingsRef = useRef<PageSettings | null>(null);

  const readPageSettings = useCallback(() => {
    const next = isStateFieldSource(page) ? editor.read.getField(page) : page;
    const cached = cachedPageSettingsRef.current;

    if (cached !== null && samePageSettings(cached, next)) {
      return cached;
    }

    cachedPageSettingsRef.current = next;

    return next;
  }, [editor, page]);

  const rawSettings = useSyncExternalStore(
    subscribePageField,
    readPageSettings,
    readPageSettings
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
      preset: rawSettings.preset,
      ...(rawSettings.sections !== undefined && rawSettings.sections.length > 0
        ? { sections: rawSettings.sections }
        : {}),
      ...(rawSettings.size !== undefined ? { size: rawSettings.size } : {}),
    };
  }, [rawSettings]);
  const metrics = useMemo(
    () => resolveSectionPageMetrics(settings, 0, pageGap),
    [pageGap, settings]
  );

  const rowBreakStore = useMemo(() => createRowBreakStore(), []);
  const sliceStateRef = useRef<PageSliceState | null>(null);
  const hasTableRef = useRef<boolean>(false);
  const hasChromeChildrenRef = useRef<boolean>(false);
  const prevEnabledRef = useRef<boolean>(enabled);
  const pendingToggleAnchorRef = useRef<ScrollAnchor | null>(null);
  const [mountedHost, setMountedHost] = useState<HTMLElement | null>(null);
  const [snapshot, setSnapshot] = useState<PageLayoutSnapshot | null>(() =>
    enabled ? buildPageLayoutSnapshot(1, settings, pageGap) : null
  );

  const publish = useCallback(
    (host: HTMLElement, next: PageLayoutSnapshot | null) => {
      publishHostLayoutSnapshot(host, next);
      setSnapshot((prev) => (samePageLayoutSnapshot(prev, next) ? prev : next));
    },
    []
  );

  // Track host element identity changes (mount / swap / unmount) without flashing
  // `null` on settings or pageGap updates.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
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

            if (nextHost !== host) {
              setMountedHost(nextHost);
            }
          })
        : null;

    if (parent && hostObserver) {
      hostObserver.observe(parent, { childList: true });
    }

    return () => {
      hostObserver?.disconnect();
      clearEditablePaginationAttrs(host);
      sliceStateRef.current = null;
      rowBreakStore.clearAll();
      publish(host, null);
    };
  }, [editableRef, mountedHost, publish, rowBreakStore]);

  useLayoutEffect(() => {
    const editable = mountedHost;

    if (!editable) return undefined;

    const scroller = findPaginationScrollContainer(editable);
    const wasEnabled = prevEnabledRef.current;
    const isToggling = wasEnabled !== enabled;
    const anchor = isToggling
      ? (pendingToggleAnchorRef.current ??
        readActiveBlockAnchor(editable, scroller))
      : null;

    pendingToggleAnchorRef.current = null;
    prevEnabledRef.current = enabled;

    if (!enabled) {
      clearEditablePaginationAttrs(editable);
      sliceStateRef.current = null;
      hasTableRef.current = false;
      rowBreakStore.clearAll();
      publish(editable, null);
      restoreScrollAnchor(editable, scroller, anchor);

      return undefined;
    }

    const rootNode = editable.getRootNode();
    const styleRoot = supportsAdoptedStyleSheets(rootNode) ? rootNode : null;
    const releaseBaseSheet = styleRoot ? acquireBaseSheet(styleRoot) : null;
    const gapSheet = createInstanceGapSheet(styleRoot);

    const applyRootMetrics = (totalHeight: number) => {
      gapSheet.setRootMetrics(pagedId, metrics, totalHeight);
      editable.setAttribute('data-editor-paged', 'true');
      editable.setAttribute('data-editor-paged-id', pagedId);
    };

    applyRootMetrics(
      sliceStateRef.current
        ? totalPagesHeight(sliceStateRef.current.pages, metrics)
        : metrics.pageHeight
    );

    let passScheduled = 0;
    let residualRafId = 0;
    let disposed = false;
    let pendingMode: 'full' | 'incremental' | null = null;
    const pendingDirty = new Set<number>();

    const cancelResidualRaf = () => {
      if (residualRafId) {
        cancelAnimationFrame(residualRafId);
        residualRafId = 0;
      }
    };

    const runLayoutPass = (
      mode: 'full' | 'incremental',
      dirtyIndices: readonly number[] = []
    ) => {
      if (disposed) return;
      cancelResidualRaf();

      const zoom = resolveZoom(editable);
      const prev = sliceStateRef.current;

      // O(1) warm edit fast path BEFORE any full-document DOM walk:
      // verifies height AND collapsed margins of `idx` and `idx + 1` in <= 3 rect reads.
      if (
        mode === 'incremental' &&
        prev &&
        !hasChromeChildrenRef.current &&
        dirtyIndices.length === 1 &&
        editable.children.length === prev.keys.length
      ) {
        const idx = dirtyIndices[0];

        if (idx !== undefined && idx >= 0 && idx < editable.children.length) {
          const el = editable.children[idx];

          if (
            el instanceof HTMLElement &&
            !el.hasAttribute('data-editor-root-chrome-ignore') &&
            getDirectBlockKey(el, idx) === prev.keys[idx] &&
            blockFlowFlags(readBlockFlowHints(el)) ===
              (prev.flowFlags[idx] ?? 0) &&
            !findOwnedTable(el)
          ) {
            const rect = el.getBoundingClientRect();
            const measuredH = rect.height / zoom;
            const prevHeight = prev.heights[idx] ?? 0;

            if (Math.abs(measuredH - prevHeight) <= 0.5) {
              let marginsMatch = true;

              if (idx === 0) {
                const firstOffset = Math.max(
                  0,
                  (rect.top - editable.getBoundingClientRect().top) / zoom -
                    metrics.margins.top
                );

                if (
                  Math.abs(firstOffset - (prev.collapsedMargins[0] ?? 0)) > 0.5
                ) {
                  marginsMatch = false;
                }
              } else {
                const prevEl = editable.children[idx - 1];

                if (prevEl instanceof HTMLElement) {
                  const rawGap =
                    (rect.top - prevEl.getBoundingClientRect().bottom) / zoom;
                  const existingBreak = el.hasAttribute('data-editor-page-gap')
                    ? prev.breaksByKey.get(prev.keys[idx] ?? '')
                    : undefined;
                  const naturalMargin = existingBreak
                    ? rawGap - existingBreak.extraPush
                    : rawGap;

                  if (
                    Math.abs(
                      naturalMargin - (prev.collapsedMargins[idx] ?? 0)
                    ) > 0.5
                  ) {
                    marginsMatch = false;
                  }
                }
              }

              if (marginsMatch && idx + 1 < editable.children.length) {
                const nextEl = editable.children[idx + 1];

                if (nextEl instanceof HTMLElement) {
                  const rawGap =
                    (nextEl.getBoundingClientRect().top - rect.bottom) / zoom;
                  const nextKey = prev.keys[idx + 1] ?? '';
                  const existingNextBreak = nextEl.hasAttribute(
                    'data-editor-page-gap'
                  )
                    ? prev.breaksByKey.get(nextKey)
                    : undefined;
                  const naturalNextMargin = existingNextBreak
                    ? rawGap - existingNextBreak.extraPush
                    : rawGap;

                  if (
                    Math.abs(
                      naturalNextMargin - (prev.collapsedMargins[idx + 1] ?? 0)
                    ) > 0.5
                  ) {
                    marginsMatch = false;
                  }
                }
              }

              if (marginsMatch) {
                return;
              }
            }
          }
        }
      }

      // Fast incremental path for same-length table-free edits (absorbed line wraps):
      // measure ONLY dirty blocks and their immediate neighbors instead of all N blocks.
      const canUseSparseIncremental =
        mode === 'incremental' &&
        prev !== null &&
        !hasTableRef.current &&
        !hasChromeChildrenRef.current &&
        dirtyIndices.length > 0 &&
        editable.children.length === prev.keys.length;

      let sparseItems: SlicerBlockInput[] | null = null;

      if (canUseSparseIncremental && prev) {
        let sparseValid = true;
        const measuredRects = new Map<number, DOMRect>();
        const dirtySet = new Set<number>();

        for (const idx of dirtyIndices) {
          if (idx < 0 || idx >= editable.children.length) {
            sparseValid = false;
            break;
          }
          const el = editable.children[idx];

          if (
            !(el instanceof HTMLElement) ||
            el.hasAttribute('data-editor-root-chrome-ignore') ||
            getDirectBlockKey(el, idx) !== prev.keys[idx] ||
            findOwnedTable(el)
          ) {
            sparseValid = false;
            break;
          }
          dirtySet.add(idx);
          measuredRects.set(idx, el.getBoundingClientRect());
          if (idx > 0 && !measuredRects.has(idx - 1)) {
            const prevEl = editable.children[idx - 1];

            if (prevEl instanceof HTMLElement) {
              measuredRects.set(idx - 1, prevEl.getBoundingClientRect());
            }
          }
          if (
            idx + 1 < editable.children.length &&
            !measuredRects.has(idx + 1)
          ) {
            const nextEl = editable.children[idx + 1];

            if (nextEl instanceof HTMLElement) {
              measuredRects.set(idx + 1, nextEl.getBoundingClientRect());
            }
          }
        }

        if (sparseValid) {
          const count = prev.keys.length;

          sparseItems = new Array<SlicerBlockInput>(count);
          for (let i = 0; i < count; i += 1) {
            const key = prev.keys[i] ?? '';
            const isDirty = dirtySet.has(i);
            const prevWasDirty = i > 0 && dirtySet.has(i - 1);
            const height = isDirty
              ? (measuredRects.get(i)?.height ?? 0) / zoom
              : (prev.heights[i] ?? 0);
            let collapsedMarginTop = prev.collapsedMargins[i] ?? 0;

            if (i === 0 && isDirty) {
              const rect = measuredRects.get(0);

              if (rect) {
                collapsedMarginTop = Math.max(
                  0,
                  (rect.top - editable.getBoundingClientRect().top) / zoom -
                    metrics.margins.top
                );
              }
            } else if (i > 0 && (isDirty || prevWasDirty)) {
              const rect = measuredRects.get(i);
              const prevRect = measuredRects.get(i - 1);
              const targetEl = editable.children[i];

              if (rect && prevRect) {
                const rawGap = (rect.top - prevRect.bottom) / zoom;
                const existingBreak =
                  targetEl instanceof HTMLElement &&
                  targetEl.hasAttribute('data-editor-page-gap')
                    ? prev.breaksByKey.get(key)
                    : undefined;

                collapsedMarginTop = existingBreak
                  ? rawGap - existingBreak.extraPush
                  : rawGap;
              }
            }

            const dirtyEl = isDirty ? editable.children[i] : undefined;
            const flowHints =
              dirtyEl instanceof HTMLElement
                ? readBlockFlowHints(dirtyEl)
                : flowHintsFromFlags(prev.flowFlags[i] ?? 0);

            sparseItems[i] = { ...flowHints, collapsedMarginTop, height, key };
          }
        }
      }

      if (sparseItems && prev) {
        const nextState = computeIncrementalPageBreaks(
          prev,
          sparseItems,
          dirtyIndices,
          metrics,
          settings
        );

        sliceStateRef.current = nextState;

        const nextBreakMargins = new Map<string, number>();
        const indexByKey = new Map<string, number>();

        for (const [key, entry] of nextState.breaksByKey) {
          nextBreakMargins.set(key, entry.appliedMarginTop);
          indexByKey.set(key, entry.index);
        }

        const resolveBlockEl = (_key: string, index: number) => {
          const child = editable.children[index];

          return child instanceof HTMLElement ? child : undefined;
        };

        applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
        gapSheet.syncBreaks(
          pagedId,
          nextBreakMargins,
          resolveBlockEl,
          indexByKey
        );

        if (nextState.breaksByKey.size > 0) {
          for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
            const editableTop = editable.getBoundingClientRect().top;
            let maxResidual = 0;

            for (const [key, entry] of nextState.breaksByKey) {
              const el = resolveBlockEl(key, entry.index);

              if (!el) continue;
              const actualTop =
                (el.getBoundingClientRect().top - editableTop) / zoom;
              const targetPage = nextState.pages[entry.pageIndex];
              const targetTop = targetPage
                ? targetPage.top + targetPage.contentRect.top
                : pageContentStart(entry.pageIndex, metrics);
              const residual = actualTop - targetTop;

              if (Math.abs(residual) > 0.5) {
                const corrected = Math.max(
                  0,
                  entry.appliedMarginTop - residual
                );
                const actualDelta = corrected - entry.appliedMarginTop;

                nextState.breaksByKey.set(key, {
                  ...entry,
                  appliedMarginTop: corrected,
                  extraPush: entry.extraPush + actualDelta,
                });
                gapSheet.updateBreakMargin(key, corrected);
                if (Math.abs(actualDelta) > 0.25) {
                  maxResidual = Math.max(maxResidual, Math.abs(residual));
                }
              }
            }

            if (maxResidual <= 0.5) break;
          }
        }

        publish(
          editable,
          buildPageLayoutSnapshot(
            nextState.pageCount,
            settings,
            pageGap,
            nextState.pages
          )
        );
        return;
      }

      const { blockByKey, elements, keys } = collectDirectBlocks(editable);

      hasChromeChildrenRef.current =
        elements.length !== editable.children.length;

      if (elements.length === 0) {
        hasTableRef.current = false;
        gapSheet.syncBreaks(pagedId, new Map(), () => undefined, new Map());
        rowBreakStore.clearAll();
        sliceStateRef.current = null;
        applyRootMetrics(metrics.pageHeight);
        publish(editable, buildPageLayoutSnapshot(1, settings, pageGap));
        return;
      }

      const hasAnyTable = elements.some((el) => Boolean(findOwnedTable(el)));

      hasTableRef.current = hasAnyTable;

      const useMeasuringGate = mode === 'full' || !prev || hasAnyTable;

      if (useMeasuringGate) {
        gapSheet.setRootMetrics(
          pagedId,
          metrics,
          prev ? totalPagesHeight(prev.pages, metrics) : metrics.pageHeight
        );
        editable.setAttribute('data-editor-pagination-measuring', 'true');
      }

      const rects = elements.map((el) => el.getBoundingClientRect());
      const tableMetaByIndex = new Map<number, MeasuredTableMeta>();

      if (hasAnyTable) {
        for (let i = 0; i < elements.length; i += 1) {
          const blockEl = elements[i];
          const blockRect = rects[i];

          if (!blockEl || !blockRect) continue;
          const meta = measureTableMeta(blockEl, blockRect, zoom);

          if (meta) tableMetaByIndex.set(i, meta);
        }
      }

      if (useMeasuringGate) {
        editable.removeAttribute('data-editor-pagination-measuring');
      }

      const measureEditableTop = editable.getBoundingClientRect().top;
      const items: SlicerBlockInput[] = new Array(elements.length);

      for (let i = 0; i < elements.length; i += 1) {
        const key = keys[i] ?? '';
        const blockEl = elements[i];
        const rect = rects[i];
        const height = (rect?.height ?? 0) / zoom;
        let collapsedMarginTop = 0;

        if (i === 0) {
          collapsedMarginTop = rect
            ? Math.max(
                0,
                (rect.top - measureEditableTop) / zoom - metrics.margins.top
              )
            : 0;
        } else {
          const prevRect = rects[i - 1];
          const rawGap =
            rect && prevRect ? (rect.top - prevRect.bottom) / zoom : 0;

          if (useMeasuringGate) {
            collapsedMarginTop = rawGap;
          } else {
            const existingBreak = blockEl?.hasAttribute('data-editor-page-gap')
              ? prev.breaksByKey.get(key)
              : undefined;

            collapsedMarginTop = existingBreak
              ? rawGap - existingBreak.extraPush
              : rawGap;
          }
        }

        const flowHints = blockEl ? readBlockFlowHints(blockEl) : {};

        items[i] = { ...flowHints, collapsedMarginTop, height, key };
      }

      const nextTableBreaks = new Map<string, number>();

      if (tableMetaByIndex.size > 0) {
        for (const [tableIndex, meta] of tableMetaByIndex) {
          const tableItem = items[tableIndex];

          if (!tableItem) continue;
          const probeItems = items.slice(0, tableIndex + 1);

          probeItems[tableIndex] = {
            ...tableItem,
            height: meta.firstRowOffset + meta.firstGroupHeight,
            splittable: false,
          };
          const probeState = computePageBreaks(probeItems, metrics, settings);
          const tableStartY = probeState.blockTops[tableIndex] ?? 0;
          const tablePageIndex = probeState.blockPages[tableIndex] ?? 0;
          const tablePage = probeState.pages[tablePageIndex];
          const tableSectionMetrics = tablePage
            ? resolveSectionPageMetrics(
                settings,
                tablePage.sectionIndex,
                pageGap
              )
            : metrics;
          const tablePageTop = tablePage
            ? tablePage.top
            : pageTopOffset(tablePageIndex, tableSectionMetrics);
          const pushedWhole = probeState.breaksByKey.has(tableItem.key);
          const { addedHeight, breaks } = computeTableBreaksFromMeta(
            meta,
            tableStartY,
            tableSectionMetrics,
            tablePageIndex,
            tablePageTop
          );

          for (const [rowKey, gapPx] of breaks) {
            nextTableBreaks.set(rowKey, gapPx);
          }

          items[tableIndex] = {
            ...tableItem,
            height: meta.naturalHeight + addedHeight,
            splittable: !pushedWhole && !tableItem.keepLinesTogether,
          };
        }
      }

      const nextState =
        mode === 'incremental' &&
        prev &&
        dirtyIndices.length > 0 &&
        tableMetaByIndex.size === 0
          ? computeIncrementalPageBreaks(
              prev,
              items,
              dirtyIndices,
              metrics,
              settings
            )
          : computePageBreaks(items, metrics, settings);

      sliceStateRef.current = nextState;

      const nextBreakMargins = new Map<string, number>();
      const indexByKey = new Map<string, number>();

      for (const [key, entry] of nextState.breaksByKey) {
        nextBreakMargins.set(key, entry.appliedMarginTop);
        indexByKey.set(key, entry.index);
      }

      applyRootMetrics(totalPagesHeight(nextState.pages, metrics));
      gapSheet.syncBreaks(
        pagedId,
        nextBreakMargins,
        (key) => blockByKey.get(key),
        indexByKey
      );
      const tableBreaksChanged = rowBreakStore.setAll(nextTableBreaks);

      const correctResiduals = () => {
        if (disposed || nextState.breaksByKey.size === 0) return;

        for (let pass = 0; pass < MAX_CONVERGENCE_PASSES; pass += 1) {
          const editableTop = editable.getBoundingClientRect().top;
          let maxResidual = 0;

          for (const [key, entry] of nextState.breaksByKey) {
            const el = blockByKey.get(key);

            if (!el) continue;
            const actualTop =
              (el.getBoundingClientRect().top - editableTop) / zoom;
            const targetPage = nextState.pages[entry.pageIndex];
            const targetTop = targetPage
              ? targetPage.top + targetPage.contentRect.top
              : pageContentStart(entry.pageIndex, metrics);
            const residual = actualTop - targetTop;

            if (Math.abs(residual) > 0.5) {
              const corrected = Math.max(0, entry.appliedMarginTop - residual);
              const actualDelta = corrected - entry.appliedMarginTop;

              nextState.breaksByKey.set(key, {
                ...entry,
                appliedMarginTop: corrected,
                extraPush: entry.extraPush + actualDelta,
              });
              gapSheet.updateBreakMargin(key, corrected);
              if (Math.abs(actualDelta) > 0.25) {
                maxResidual = Math.max(maxResidual, Math.abs(residual));
              }
            }
          }

          if (maxResidual <= 0.5) break;
        }
      };

      // If React needs to insert, resize, or remove table spacer rows first,
      // wait until the next animation frame so residual correction sees the real
      // post-commit table height instead of over/under-adjusting against stale rows.
      if (tableBreaksChanged && typeof requestAnimationFrame === 'function') {
        residualRafId = requestAnimationFrame(() => {
          residualRafId = 0;
          correctResiduals();
        });
      } else {
        correctResiduals();
      }

      syncObservedBlockChildren(elements);
      publish(
        editable,
        buildPageLayoutSnapshot(
          nextState.pageCount,
          settings,
          pageGap,
          nextState.pages
        )
      );
    };

    const schedulePass = (
      mode: 'full' | 'incremental',
      dirtyIndices: readonly number[] = []
    ) => {
      if (mode === 'full' || dirtyIndices.length === 0) {
        pendingMode = 'full';
        pendingDirty.clear();
      } else if (pendingMode !== 'full') {
        pendingMode = 'incremental';
        for (const idx of dirtyIndices) {
          pendingDirty.add(idx);
          if (pendingDirty.size > MAX_INCREMENTAL_DIRTY_INDICES) {
            pendingMode = 'full';
            pendingDirty.clear();
            break;
          }
        }
      }

      if (passScheduled) return;
      passScheduled = requestAnimationFrame(() => {
        passScheduled = 0;
        const nextMode = pendingMode ?? 'full';
        const nextDirty =
          nextMode === 'incremental'
            ? Array.from(pendingDirty).sort((a, b) => a - b)
            : [];

        pendingMode = null;
        pendingDirty.clear();
        runLayoutPass(nextMode, nextDirty);
      });
    };

    const MAX_OBSERVED_DIRECT_BLOCKS = 512;
    const observedBlockEls = new Set<HTMLElement>();
    const childResizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            if (disposed) return;
            const prevState = sliceStateRef.current;

            if (!prevState) {
              schedulePass('full');
              return;
            }
            const currentZoom = resolveZoom(editable);
            const changedIndices: number[] = [];

            for (const entry of entries) {
              const { target } = entry;

              if (!(target instanceof HTMLElement) || !target.isConnected) {
                continue;
              }
              const idx = Array.prototype.indexOf.call(
                editable.children,
                target
              );

              if (idx < 0 || idx >= prevState.heights.length) {
                schedulePass('full');
                return;
              }
              const nextH = target.getBoundingClientRect().height / currentZoom;

              if (Math.abs(nextH - (prevState.heights[idx] ?? 0)) > 0.5) {
                changedIndices.push(idx);
              }
            }
            if (changedIndices.length > 0) {
              schedulePass('incremental', changedIndices);
            }
          })
        : null;

    function syncObservedBlockChildren(blockElements: readonly HTMLElement[]) {
      if (!childResizeObserver) return;
      const shouldObserveAll =
        blockElements.length <= MAX_OBSERVED_DIRECT_BLOCKS;
      const nextObserved = new Set<HTMLElement>();

      for (const el of blockElements) {
        if (
          shouldObserveAll ||
          el.querySelector('img, iframe, video, details, table')
        ) {
          nextObserved.add(el);
          if (!observedBlockEls.has(el)) {
            childResizeObserver.observe(el);
            observedBlockEls.add(el);
          }
        }
      }
      for (const existing of Array.from(observedBlockEls)) {
        if (!nextObserved.has(existing)) {
          childResizeObserver.unobserve(existing);
          observedBlockEls.delete(existing);
        }
      }
    }

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => schedulePass('full'))
        : null;

    resizeObserver?.observe(editable);

    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    const onResize = () => schedulePass('full');
    const onFonts = () => schedulePass('full');
    const onAsyncContentChange = () => schedulePass('full');

    win?.addEventListener('resize', onResize);
    editable.addEventListener('load', onAsyncContentChange, true);
    editable.addEventListener('toggle', onAsyncContentChange, true);
    doc.fonts?.addEventListener?.('loadingdone', onFonts);
    void doc.fonts?.ready.then(() => {
      if (!disposed) schedulePass('full');
    });

    // Synchronous initial pass so first paint already has exact page geometry (no width flash).
    runLayoutPass('full');
    restoreScrollAnchor(editable, scroller, anchor);

    // Schedule post-commit so React and externalText finish updating DOM rects first.
    // If multiple commits coalesce in the same frame and block count changes, escalate
    // to `'full'` so shifted indices from earlier commits are never missed.
    let lastCommitBlockCount = editor.read((state) => state.children.length);
    const unsubscribeCommit = editor.subscribeCommit(({ changed }) => {
      const viewRoot = editor.read((state) => state.view.root());

      if (!changed.has('document', viewRoot)) return;
      const nextBlockCount = editor.read((state) => state.children.length);
      const lengthChanged = nextBlockCount !== lastCommitBlockCount;

      lastCommitBlockCount = nextBlockCount;
      const dirty = extractDirtyTopLevelIndices(
        changed.topLevelRanges(viewRoot)
      );
      const escalateFull =
        dirty.length === 0 || (lengthChanged && pendingDirty.size > 0);

      schedulePass(escalateFull ? 'full' : 'incremental', dirty);
    });

    return () => {
      // Capture scroll anchor BEFORE detaching pagination stylesheets so
      // Paged -> Pageless toggle restores the user's exact viewport position.
      pendingToggleAnchorRef.current = readActiveBlockAnchor(
        editable,
        findPaginationScrollContainer(editable)
      );
      disposed = true;
      if (passScheduled) cancelAnimationFrame(passScheduled);
      cancelResidualRaf();
      unsubscribeCommit();
      resizeObserver?.disconnect();
      childResizeObserver?.disconnect();
      observedBlockEls.clear();
      win?.removeEventListener('resize', onResize);
      editable.removeEventListener('load', onAsyncContentChange, true);
      editable.removeEventListener('toggle', onAsyncContentChange, true);
      doc.fonts?.removeEventListener?.('loadingdone', onFonts);
      gapSheet.detach();
      releaseBaseSheet?.();
    };
  }, [
    editableRef,
    editor,
    enabled,
    metrics,
    mountedHost,
    pageGap,
    pagedId,
    publish,
    rowBreakStore,
    settings,
  ]);

  const pageCount = snapshot?.pageCount ?? 1;
  const pages = snapshot?.pages ?? [];
  const totalHeight = totalPagesHeight(pages, metrics);
  const surfaceWidth = pages.reduce(
    (maxWidth, pageItem) => Math.max(maxWidth, pageItem.width),
    metrics.pageWidth
  );
  const effectivePageGap = snapshot?.pageGap ?? metrics.pageGap;

  return (
    <TableRowPageBreakContext value={rowBreakStore}>
      <div
        className={className}
        data-editor-paged={enabled ? 'true' : undefined}
        data-editor-pagination-shell="true"
        style={
          enabled
            ? {
                minHeight: totalHeight,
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
        {/* Child 0: paper sheets behind editable (z-index: 0, DOM order before children) */}
        {enabled ? (
          <div
            aria-hidden="true"
            data-editor-page-surfaces="true"
            style={{
              height: totalHeight,
              left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
              pointerEvents: 'none',
              position: 'absolute',
              top: 0,
              width: surfaceWidth,
              zIndex: 0,
            }}
          >
            {pages.map((pageItem) => {
              const pageLeft = (surfaceWidth - pageItem.width) / 2;
              const section = settings.sections?.[pageItem.sectionIndex];
              const renderProps: PaginationRenderPageProps = {
                page: pageItem,
                pageCount,
                ...(section !== undefined ? { section } : {}),
                sectionIndex: pageItem.sectionIndex,
                sectionPageIndex: pageItem.sectionPageIndex,
                settings,
              };

              return (
                <div
                  data-editor-page-index={pageItem.index}
                  data-editor-page-surface="true"
                  key={pageItem.index}
                  style={{
                    height: pageItem.height,
                    left: pageLeft,
                    position: 'absolute',
                    top: pageItem.top,
                    width: pageItem.width,
                  }}
                >
                  {renderPage ? (
                    renderPage(renderProps)
                  ) : (
                    <div
                      style={{
                        backgroundColor:
                          'var(--editor-page-surface, var(--background, #ffffff))',
                        boxShadow:
                          'var(--editor-page-shadow, 0 1px 3px rgba(0, 0, 0, 0.08))',
                        height: '100%',
                        width: '100%',
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Child 1: inter-page gutter bands + optional headers & footers */}
        {enabled ? (
          <div
            data-editor-page-breaks="true"
            style={{
              height: totalHeight,
              left: `max(0px, calc(50% - ${surfaceWidth / 2}px))`,
              pointerEvents: 'none',
              position: 'absolute',
              top: 0,
              width: surfaceWidth,
              zIndex: 1,
            }}
          >
            {pages.map((pageItem) => {
              const pageLeft = (surfaceWidth - pageItem.width) / 2;
              const headerHeight = pageItem.contentRect.top;
              const footerHeight = Math.max(
                0,
                pageItem.height -
                  pageItem.contentRect.top -
                  pageItem.contentRect.height
              );
              const section = settings.sections?.[pageItem.sectionIndex];
              const renderProps: PaginationRenderPageProps = {
                page: pageItem,
                pageCount,
                ...(section !== undefined ? { section } : {}),
                sectionIndex: pageItem.sectionIndex,
                sectionPageIndex: pageItem.sectionPageIndex,
                settings,
              };

              return (
                <React.Fragment key={pageItem.index}>
                  {renderHeader ? (
                    <div
                      data-editor-page-header={pageItem.index}
                      style={{
                        height: headerHeight,
                        left: pageLeft,
                        overflow: 'hidden',
                        pointerEvents: 'auto',
                        position: 'absolute',
                        top: pageItem.top,
                        width: pageItem.width,
                      }}
                    >
                      {renderHeader(renderProps)}
                    </div>
                  ) : null}
                  {renderFooter ? (
                    <div
                      data-editor-page-footer={pageItem.index}
                      style={{
                        height: footerHeight,
                        left: pageLeft,
                        overflow: 'hidden',
                        pointerEvents: 'auto',
                        position: 'absolute',
                        top: pageItem.top + pageItem.height - footerHeight,
                        width: pageItem.width,
                      }}
                    >
                      {renderFooter(renderProps)}
                    </div>
                  ) : null}
                  {pageItem.index < pageCount - 1 ? (
                    <div
                      aria-hidden="true"
                      data-editor-page-gutter={pageItem.index}
                      style={{
                        backgroundColor:
                          'var(--editor-page-gutter, transparent)',
                        height: effectivePageGap,
                        left: pageLeft,
                        pointerEvents: 'none',
                        position: 'absolute',
                        top: pageItem.top + pageItem.height,
                        width: pageItem.width,
                      }}
                    />
                  ) : null}
                </React.Fragment>
              );
            })}
          </div>
        ) : null}

        {/* Child 2: {children} ALWAYS at stable child index 2 (zero remount on toggle, InkContent compatible) */}
        {children}
      </div>
    </TableRowPageBreakContext>
  );
}
