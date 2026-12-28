import { setRuntimeStyle } from '../../../dom/dom-tree';
import type { ResolvedPageMetrics } from '../../../pagination';
import { NOOP } from './types';

export type StyleRoot = Document | ShadowRoot;

const BASE_SHEETS = new WeakMap<
  StyleRoot,
  { count: number; sheet: CSSStyleSheet }
>();
const SAFE_PAGED_ID_RE = /^[A-Za-z0-9_-]+$/;
const sanitizePagedId = (id: string) =>
  SAFE_PAGED_ID_RE.test(id) ? id : id.replace(/[^A-Za-z0-9_-]/g, '');
const finitePx = (v: number, fb = 0) => (Number.isFinite(v) ? v : fb);

const BASE_PAGINATION_CSS = `@media screen {
  [data-editor-paged-id] { position: relative !important; box-sizing: border-box !important; max-width: none !important; height: auto !important; margin-inline: auto !important; background-color: transparent !important; overflow-anchor: none !important; }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]):not([data-editor-paged-placer="true"]) > [data-editor-page-gap] { margin-top: var(--editor-page-gap) !important; }
  [data-editor-paged-id][data-editor-col-width] > :not([data-editor-col-span="all"]):not([data-editor-root-chrome-ignore="true"]) { width: var(--editor-col-width-default) !important; box-sizing: border-box !important; }
  [data-editor-paged-id] > [data-editor-sec-col-width="true"]:not([data-editor-col-span="all"]) { width: var(--editor-sec-col-width) !important; box-sizing: border-box !important; }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]):not([data-editor-paged-placer="true"]) > [data-editor-page-col="true"] { position: absolute !important; left: var(--editor-col-left) !important; top: var(--editor-col-top) !important; width: var(--editor-col-width) !important; margin-top: 0 !important; box-sizing: border-box !important; }
  :not([data-editor-pagination-measuring="true"]) > [data-editor-child-gap="true"],
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]) [data-editor-child-gap="true"] { margin-top: var(--editor-child-gap) !important; }
  [data-editor-page-cut="p"] { display: flow-root !important; }
  [data-editor-page-cut="li"] { display: list-item !important; }
  [data-editor-page-cut="code"] { display: block !important; width: max-content !important; min-width: 100% !important; white-space: pre-wrap !important; }
  [data-editor-page-cut]::before { content: "" !important; float: left !important; width: 100% !important; height: var(--editor-cut-h, 0px) !important; shape-outside: var(--editor-cut-poly, none) !important; pointer-events: none !important; }
  [data-editor-page-cut-measuring="true"]::before,
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-cut]::before,
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-gap-row="true"],
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-header-mirror="true"] { display: none !important; }
  [data-editor-paged-id] [data-editor-zero-width] { padding-inline-start: 1px; }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-placed-insertion="true"] { display: none !important; }
  [data-editor-page-header-mirror="true"] { user-select: none !important; -webkit-user-select: none !important; }
  [data-editor-page-header-mirror="true"] :is(th, td) { position: relative !important; top: auto !important; }
  [data-editor-paged-id][data-editor-paged-placer="true"] > [data-editor-viewport-boundary="true"] { display: none !important; }
  [data-editor-paged-id] [data-editor-page-break="true"] { height: 0 !important; min-height: 0 !important; margin-top: 0 !important; margin-bottom: 0 !important; padding-top: 0 !important; padding-bottom: 0 !important; overflow: visible !important; }
}
@media print {
  [data-editor-pagination-shell="true"] { min-height: 0 !important; height: auto !important; overflow: visible !important; }
  [data-editor-paged-id] { width: auto !important; height: auto !important; min-height: 0 !important; padding: 0 !important; overflow: visible !important; }
  [data-editor-page-surfaces="true"], [data-editor-page-breaks="true"], [data-editor-page-gap-row="true"], [data-editor-page-header-mirror="true"], [data-editor-column-separator="true"], [data-editor-page-cut]::before { display: none !important; }
  [data-editor-page-col="true"] { position: static !important; left: auto !important; top: auto !important; width: auto !important; }
  [data-editor-paged-id][data-editor-col-width] > :not([data-editor-root-chrome-ignore="true"]) { width: auto !important; }
  [data-editor-child-gap="true"] { margin-top: 0 !important; }
  [data-editor-paged-id] > [data-virtual-slot="true"] { position: static !important; left: auto !important; right: auto !important; top: auto !important; width: auto !important; transform: none !important; visibility: visible !important; }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-breaks="true"] { display: block !important; left: 0 !important; width: 100% !important; height: auto !important; }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-breaks="true"] > :not([data-editor-page-footnotes]) { display: none !important; }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-footnotes] { left: 0 !important; width: 100% !important; top: var(--editor-fn-print-top) !important; height: var(--editor-fn-print-height) !important; }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] > [data-editor-page-placed-insertion="true"] { display: none !important; }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] > [data-editor-page-gap] { break-before: page !important; page-break-before: always !important; }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] [data-editor-page-break-start="true"] { break-before: page !important; page-break-before: always !important; }
  [data-editor-paged-id] [data-editor-page-break="true"], [data-editor-paged-id] [data-editor-page-break-after="true"], [data-editor-paged-id] [data-page-break-after="true"] { break-after: page !important; page-break-after: always !important; }
  [data-editor-paged-id] [data-editor-page-break-before="true"] { break-before: page !important; page-break-before: always !important; }
  [data-editor-paged-id] :is(h1, h2, h3, h4, h5, h6) { break-after: avoid !important; page-break-after: avoid !important; }
  [data-editor-paged-id] table[data-editor-repeat-header-rows] > thead { display: table-header-group !important; }
}`;

const PRINT_STYLE_REGISTRY = new WeakMap<
  Document,
  { el: HTMLStyleElement; entries: Map<symbol, string> }
>();

/** Attaches a head-prepended `@media print` `@page` stylesheet for standalone `PaginationSurface` instances. */
export function attachPaginationPrintStyle(
  doc: Document | null | undefined,
  css: string
): () => void {
  if (!doc?.head || !css) return NOOP;
  let state = PRINT_STYLE_REGISTRY.get(doc);
  if (!state) {
    const el = doc.createElement('style');
    el.setAttribute('data-editor-pagination-print', 'true');
    doc.head.prepend(el);
    state = { el, entries: new Map() };
    PRINT_STYLE_REGISTRY.set(doc, state);
  }
  const token = Symbol('pagination-print');
  state.entries.set(token, css);
  const nextText = Array.from(state.entries.values()).join('\n');
  if (state.el.textContent !== nextText) {
    state.el.textContent = nextText;
  }
  return () => {
    const cur = PRINT_STYLE_REGISTRY.get(doc);
    if (!cur) return;
    cur.entries.delete(token);
    if (cur.entries.size === 0) {
      cur.el.remove();
      PRINT_STYLE_REGISTRY.delete(doc);
      return;
    }
    const remaining = Array.from(cur.entries.values()).join('\n');
    if (cur.el.textContent !== remaining) {
      cur.el.textContent = remaining;
    }
  };
}

const getSheetCtor = (root: Node): typeof CSSStyleSheet | null => {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const c = doc?.defaultView?.CSSStyleSheet;
  return typeof c === 'function'
    ? c
    : typeof CSSStyleSheet === 'function'
      ? CSSStyleSheet
      : null;
};

export const supportsAdoptedStyleSheets = (root: Node): root is StyleRoot => {
  const C = getSheetCtor(root);
  return Boolean(
    C &&
    typeof C.prototype?.replaceSync === 'function' &&
    Array.isArray((root as Partial<StyleRoot>).adoptedStyleSheets)
  );
};

export function acquireBaseSheet(root: StyleRoot): () => void {
  let entry = BASE_SHEETS.get(root);
  if (!entry) {
    const C = getSheetCtor(root);
    if (!C) return NOOP;
    const sheet = new C();
    sheet.replaceSync(BASE_PAGINATION_CSS);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    entry = { count: 0, sheet };
    BASE_SHEETS.set(root, entry);
  }
  entry.count += 1;
  return () => {
    const cur = BASE_SHEETS.get(root);
    if (!cur || (cur.count -= 1) > 0) return;
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
      (s) => s !== cur.sheet
    );
    BASE_SHEETS.delete(root);
  };
}

export type InstanceGapSheet = {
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
  updateBreakMargins: (
    pagedId: string,
    updates: ReadonlyArray<Readonly<{ key: string; marginTopPx: number }>>
  ) => void;
};

const formatRootVars = (
  pagedId: string,
  m: ResolvedPageMetrics,
  totalH: number
): string =>
  `[data-editor-paged-id="${sanitizePagedId(pagedId)}"] { width: ${finitePx(m.pageWidth, 816)}px !important; min-height: ${finitePx(totalH, 1056)}px !important; padding-top: ${finitePx(m.margins.top)}px !important; padding-right: ${finitePx(m.margins.right)}px !important; padding-bottom: ${finitePx(m.margins.bottom)}px !important; padding-left: ${finitePx(m.margins.left)}px !important; }`;

export function createInstanceGapSheet(
  root: StyleRoot | null,
  fallbackDoc: Document | null
): InstanceGapSheet {
  const C = root ? getSheetCtor(root) : null;
  const sheet = root && C && supportsAdoptedStyleSheets(root) ? new C() : null;
  let fallbackEl: HTMLStyleElement | null = null;
  if (root && sheet) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } else if (!sheet && fallbackDoc?.head) {
    fallbackEl = fallbackDoc.createElement('style');
    fallbackEl.setAttribute('data-editor-pagination-fallback', 'true');
    fallbackDoc.head.append(fallbackEl);
  }

  const active = new Map<
    string,
    { el: HTMLElement; marginTop: number; token: string }
  >();
  let rootRule: CSSStyleRule | null = null;
  let lastSpec: {
    metrics: ResolvedPageMetrics;
    pagedId: string;
    totalHeight: number;
  } | null = null;
  let seq = 0;

  const setGap = (el: HTMLElement, px: number) =>
    setRuntimeStyle(el, 'pagination', {
      '--editor-page-gap': `${finitePx(px)}px`,
    });
  const clearGap = (el: HTMLElement) => {
    el.removeAttribute('data-editor-page-gap');
    setRuntimeStyle(el, 'pagination', { '--editor-page-gap': null });
  };

  const rebuild = (pagedId: string) => {
    const css = lastSpec
      ? `@media screen {\n${formatRootVars(pagedId, lastSpec.metrics, lastSpec.totalHeight)}\n}`
      : '';
    if (sheet) {
      sheet.replaceSync(css);
      rootRule = lastSpec
        ? (((sheet.cssRules[0] as CSSMediaRule | undefined)?.cssRules[0] as
            | CSSStyleRule
            | undefined) ?? null)
        : null;
    } else if (fallbackEl) {
      fallbackEl.textContent = `${BASE_PAGINATION_CSS}\n${css}`;
    }
  };

  return {
    detach: () => {
      for (const e of active.values()) clearGap(e.el);
      active.clear();
      rootRule = null;
      lastSpec = null;
      if (root && sheet) {
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      }
      fallbackEl?.remove();
      fallbackEl = null;
    },
    setRootMetrics: (pagedId, metrics, totalHeight) => {
      const p = lastSpec;
      if (
        p &&
        p.pagedId === pagedId &&
        p.metrics.pageWidth === metrics.pageWidth &&
        p.metrics.pageHeight === metrics.pageHeight &&
        p.metrics.margins.top === metrics.margins.top &&
        p.metrics.margins.right === metrics.margins.right &&
        p.metrics.margins.bottom === metrics.margins.bottom &&
        p.metrics.margins.left === metrics.margins.left
      ) {
        if (Math.abs(p.totalHeight - totalHeight) <= 0.5) return;
        p.totalHeight = totalHeight;
        if (rootRule) {
          rootRule.style.setProperty(
            'min-height',
            `${finitePx(totalHeight, 1056)}px`,
            'important'
          );
          return;
        }
      }
      lastSpec = { metrics, pagedId, totalHeight };
      rebuild(pagedId);
    },
    syncBreaks: (_id, breaks, resolveEl, indexByKey) => {
      for (const [k, e] of Array.from(active)) {
        if (!breaks.has(k)) {
          clearGap(e.el);
          active.delete(k);
        }
      }
      for (const [k, mt] of breaks) {
        const el = resolveEl(k, indexByKey.get(k) ?? -1);
        const cur = active.get(k);
        if (!el) {
          if (cur) {
            clearGap(cur.el);
            active.delete(k);
          }
          continue;
        }
        if (cur && cur.el === el) {
          if (el.getAttribute('data-editor-page-gap') !== cur.token) {
            el.setAttribute('data-editor-page-gap', cur.token);
          }
          if (
            Math.abs(cur.marginTop - mt) > 0.25 ||
            !el.style.getPropertyValue('--editor-page-gap')
          ) {
            cur.marginTop = mt;
            setGap(el, mt);
          }
          continue;
        }
        if (cur) clearGap(cur.el);
        const token = `g${(seq += 1)}`;
        el.setAttribute('data-editor-page-gap', token);
        setGap(el, mt);
        active.set(k, { el, marginTop: mt, token });
      }
    },
    updateBreakMargins: (_id, updates) => {
      for (const { key, marginTopPx } of updates) {
        const cur = active.get(key);
        if (cur) {
          cur.marginTop = marginTopPx;
          setGap(cur.el, marginTopPx);
        }
      }
    },
  };
}
