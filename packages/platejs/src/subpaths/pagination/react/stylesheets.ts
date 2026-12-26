import { setRuntimeStyle } from '../../../dom/dom-tree';
import type { ResolvedPageMetrics } from '../../../pagination';
import { NOOP } from './types';

export type StyleRoot = Document | ShadowRoot;

const BASE_SHEETS = new WeakMap<
  StyleRoot,
  { count: number; sheet: CSSStyleSheet }
>();

const BASE_PAGINATION_CSS = `@media screen {
  [data-editor-paged-id] {
    position: relative !important;
    box-sizing: border-box !important;
    max-width: none !important;
    height: auto !important;
    margin-inline: auto !important;
    background-color: transparent !important;
    overflow-anchor: none !important;
  }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-gap] {
    margin-top: var(--editor-page-gap) !important;
  }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]) [data-editor-child-gap="true"] {
    margin-top: var(--editor-child-gap) !important;
  }
  [data-editor-paged-id] [data-editor-cut="p"] {
    display: flow-root !important;
  }
  [data-editor-paged-id] [data-editor-cut="li"] {
    display: list-item !important;
    contain: layout !important;
  }
  [data-editor-paged-id] [data-editor-cut="code"] {
    display: block !important;
    contain: layout !important;
    width: max-content !important;
    min-width: 100% !important;
    white-space: pre-wrap !important;
  }
  [data-editor-paged-id] [data-editor-cut]::before {
    content: "" !important;
    float: left !important;
    width: 100% !important;
    height: var(--editor-cut-h, 0px) !important;
    shape-outside: var(--editor-cut-poly, none) !important;
    pointer-events: none !important;
  }
  [data-editor-paged-id] [data-editor-cut-measuring="true"]::before,
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-cut]::before,
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-gap-row="true"],
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-header-mirror="true"] {
    display: none !important;
  }
  [data-editor-paged-id] [data-editor-zero-width] {
    padding-inline-start: 1px;
  }
  [data-editor-paged-id]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-placed-insertion="true"] {
    display: none !important;
  }
  [data-editor-page-header-mirror="true"] {
    user-select: none !important;
    -webkit-user-select: none !important;
  }
  [data-editor-page-header-mirror="true"] :is(th, td) {
    position: relative !important;
    top: auto !important;
  }
  [data-editor-paged-id][data-editor-paged-virtualized="true"]:not([data-editor-paged-placer="true"]) > [data-virtual-slot="true"] {
    position: relative !important;
    left: auto !important;
    right: auto !important;
    top: auto !important;
    transform: none !important;
  }
  [data-editor-paged-id][data-editor-paged-virtualized="true"] > [data-editor-viewport-boundary="true"] {
    display: none !important;
  }
}
@media print {
  [data-editor-pagination-shell="true"] {
    min-height: 0 !important;
    height: auto !important;
    overflow: visible !important;
  }
  [data-editor-paged-id] {
    width: auto !important;
    height: auto !important;
    min-height: 0 !important;
    padding: 0 !important;
  }
  [data-editor-page-surfaces="true"],
  [data-editor-page-breaks="true"],
  [data-editor-page-gap-row="true"],
  [data-editor-page-header-mirror="true"],
  [data-editor-paged-id] [data-editor-cut]::before {
    display: none !important;
  }
  [data-editor-paged-id] [data-editor-child-gap="true"] {
    margin-top: 0 !important;
  }
  [data-editor-paged-id] > [data-virtual-slot="true"] {
    position: static !important;
    left: auto !important;
    right: auto !important;
    top: auto !important;
    width: auto !important;
    transform: none !important;
    visibility: visible !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-breaks="true"] {
    display: block !important;
    left: 0 !important;
    width: 100% !important;
    height: auto !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-breaks="true"] > :not([data-editor-page-footnotes]) {
    display: none !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-page-footnotes] {
    left: 0 !important;
    width: 100% !important;
    top: var(--editor-fn-print-top) !important;
    height: var(--editor-fn-print-height) !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] > [data-editor-page-placed-insertion="true"] {
    display: none !important;
  }
  [data-editor-pagination-shell="true"][data-editor-has-footnotes="true"] [data-editor-paged-id] > [data-editor-page-gap]:not([data-editor-page-col]) {
    break-before: page !important;
    page-break-before: always !important;
  }
  [data-editor-paged-id] table[data-editor-repeat-header-rows] > thead {
    display: table-header-group !important;
  }
}`;

function getStyleSheetCtor(root: Node): typeof CSSStyleSheet | null {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const realmCtor = doc?.defaultView?.CSSStyleSheet;
  if (typeof realmCtor === 'function') return realmCtor;
  if (typeof CSSStyleSheet === 'function') return CSSStyleSheet;
  return null;
}

export function supportsAdoptedStyleSheets(root: Node): root is StyleRoot {
  const SheetCtor = getStyleSheetCtor(root);
  if (!SheetCtor || typeof SheetCtor.prototype?.replaceSync !== 'function') {
    return false;
  }
  const candidate = root as Partial<StyleRoot>;
  return Array.isArray(candidate.adoptedStyleSheets);
}

export function acquireBaseSheet(root: StyleRoot): () => void {
  let entry = BASE_SHEETS.get(root);
  if (!entry) {
    const SheetCtor = getStyleSheetCtor(root);
    if (!SheetCtor) return NOOP;
    const sheet = new SheetCtor();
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

function formatRootVars(
  pagedId: string,
  metrics: ResolvedPageMetrics,
  totalHeight: number
): string {
  return (
    `[data-editor-paged-id="${pagedId}"] {` +
    ` width: ${metrics.pageWidth}px !important;` +
    ` min-height: ${totalHeight}px !important;` +
    ` padding-top: ${metrics.margins.top}px !important;` +
    ` padding-right: ${metrics.margins.right}px !important;` +
    ` padding-bottom: ${metrics.margins.bottom}px !important;` +
    ` padding-left: ${metrics.margins.left}px !important;` +
    ` }`
  );
}

export function createInstanceGapSheet(
  root: StyleRoot | null,
  fallbackDoc: Document | null
): InstanceGapSheet {
  const SheetCtor = root ? getStyleSheetCtor(root) : null;
  const sheet =
    root && SheetCtor && supportsAdoptedStyleSheets(root)
      ? new SheetCtor()
      : null;

  let fallbackStyleEl: HTMLStyleElement | null = null;
  if (root && sheet) {
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } else if (!sheet && fallbackDoc?.head) {
    fallbackStyleEl = fallbackDoc.createElement('style');
    fallbackStyleEl.setAttribute('data-editor-pagination-fallback', 'true');
    fallbackDoc.head.append(fallbackStyleEl);
  }

  const activeTokens = new Map<
    string,
    {
      el: HTMLElement;
      marginTop: number;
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

  const setGapVar = (el: HTMLElement, marginTop: number) => {
    setRuntimeStyle(el, 'pagination', {
      '--editor-page-gap': `${marginTop}px`,
    });
  };

  const clearGapEl = (el: HTMLElement) => {
    el.removeAttribute('data-editor-page-gap');
    setRuntimeStyle(el, 'pagination', { '--editor-page-gap': null });
  };

  const rebuildRootRule = (pagedId: string) => {
    const screenBlock = lastRootSpec
      ? `@media screen {\n${formatRootVars(pagedId, lastRootSpec.metrics, lastRootSpec.totalHeight)}\n}`
      : '';

    if (sheet) {
      sheet.replaceSync(screenBlock);
      const mediaRule = sheet.cssRules[0] as CSSMediaRule | undefined;
      rootMetricsRule = lastRootSpec
        ? ((mediaRule?.cssRules[0] as CSSStyleRule | undefined) ?? null)
        : null;
    } else if (fallbackStyleEl) {
      fallbackStyleEl.textContent = `${BASE_PAGINATION_CSS}\n${screenBlock}`;
    }
  };

  return {
    detach: () => {
      for (const entry of activeTokens.values()) {
        clearGapEl(entry.el);
      }
      activeTokens.clear();
      rootMetricsRule = null;
      lastRootSpec = null;
      if (root && sheet) {
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      }
      if (fallbackStyleEl) {
        fallbackStyleEl.remove();
        fallbackStyleEl = null;
      }
    },
    setRootMetrics: (pagedId, metrics, totalHeight) => {
      const sameSpec =
        lastRootSpec !== null &&
        lastRootSpec.pagedId === pagedId &&
        lastRootSpec.totalHeight === totalHeight &&
        lastRootSpec.metrics === metrics;
      if (sameSpec && (rootMetricsRule || fallbackStyleEl)) return;

      lastRootSpec = { metrics, pagedId, totalHeight };
      if (rootMetricsRule) {
        rootMetricsRule.style.setProperty(
          'width',
          `${metrics.pageWidth}px`,
          'important'
        );
        rootMetricsRule.style.setProperty(
          'min-height',
          `${totalHeight}px`,
          'important'
        );
        rootMetricsRule.style.setProperty(
          'padding-top',
          `${metrics.margins.top}px`,
          'important'
        );
        rootMetricsRule.style.setProperty(
          'padding-right',
          `${metrics.margins.right}px`,
          'important'
        );
        rootMetricsRule.style.setProperty(
          'padding-bottom',
          `${metrics.margins.bottom}px`,
          'important'
        );
        rootMetricsRule.style.setProperty(
          'padding-left',
          `${metrics.margins.left}px`,
          'important'
        );
      } else {
        rebuildRootRule(pagedId);
      }
    },
    syncBreaks: (_pagedId, breaks, resolveBlockEl, indexByKey) => {
      for (const [key, entry] of Array.from(activeTokens)) {
        const targetIdx = indexByKey.get(key);
        const targetEl =
          targetIdx !== undefined ? resolveBlockEl(key, targetIdx) : undefined;
        if (!breaks.has(key) || !targetEl || targetEl !== entry.el) {
          clearGapEl(entry.el);
          activeTokens.delete(key);
        }
      }

      for (const [key, marginTop] of breaks) {
        const targetIdx = indexByKey.get(key);
        const el =
          targetIdx !== undefined ? resolveBlockEl(key, targetIdx) : undefined;
        if (!el) continue;

        const existing = activeTokens.get(key);
        if (existing) {
          if (el.getAttribute('data-editor-page-gap') !== existing.token) {
            el.setAttribute('data-editor-page-gap', existing.token);
          }
          if (Math.abs(existing.marginTop - marginTop) > 0.25) {
            existing.marginTop = marginTop;
          }
          setGapVar(el, existing.marginTop);
        } else {
          tokenSeq += 1;
          const token = `g${tokenSeq}`;
          el.setAttribute('data-editor-page-gap', token);
          setGapVar(el, marginTop);
          activeTokens.set(key, { el, marginTop, token });
        }
      }
    },
    updateBreakMargins: (_pagedId, updates) => {
      for (const { key, marginTopPx } of updates) {
        const entry = activeTokens.get(key);
        if (!entry) continue;
        entry.marginTop = marginTopPx;
        setGapVar(entry.el, marginTopPx);
      }
    },
  };
}
