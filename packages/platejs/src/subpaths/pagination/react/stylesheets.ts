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
    width: var(--editor-page-width) !important;
    max-width: none !important;
    height: auto !important;
    min-height: var(--editor-paged-height, var(--editor-page-height)) !important;
    padding-top: var(--editor-page-margin-top) !important;
    padding-right: var(--editor-page-margin-right) !important;
    padding-bottom: var(--editor-page-margin-bottom) !important;
    padding-left: var(--editor-page-margin-left) !important;
    margin-inline: auto !important;
    background-color: transparent !important;
  }
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-gap-row="true"],
  [data-editor-paged-id][data-editor-pagination-measuring="true"] [data-editor-page-header-mirror="true"] {
    display: none !important;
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
  [data-editor-paged-id][data-editor-paged-virtualized="true"] > [data-virtual-slot="true"] {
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
  [data-editor-page-header-mirror="true"] {
    display: none !important;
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
    ` --editor-page-width: ${metrics.pageWidth}px;` +
    ` --editor-page-height: ${metrics.pageHeight}px;` +
    ` --editor-paged-height: ${totalHeight}px;` +
    ` --editor-page-margin-top: ${metrics.margins.top}px;` +
    ` --editor-page-margin-right: ${metrics.margins.right}px;` +
    ` --editor-page-margin-bottom: ${metrics.margins.bottom}px;` +
    ` --editor-page-margin-left: ${metrics.margins.left}px;` +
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

    const screenBlock =
      lines.length > 0 ? `@media screen {\n${lines.join('\n')}\n}` : '';

    if (sheet) {
      sheet.replaceSync(screenBlock);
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
    } else if (fallbackStyleEl) {
      fallbackStyleEl.textContent = `${BASE_PAGINATION_CSS}\n${screenBlock}`;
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

      const pendingRuleUpdates: Array<{
        marginTop: number;
        rule: CSSStyleRule;
      }> = [];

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
              pendingRuleUpdates.push({ marginTop, rule: existing.rule });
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

      if (structuralChange || pendingRuleUpdates.length > 1) {
        rebuildRules(pagedId);
      } else if (pendingRuleUpdates.length === 1) {
        const single = pendingRuleUpdates[0];
        single?.rule.style.setProperty(
          'margin-top',
          `${single.marginTop}px`,
          'important'
        );
      }
    },
    updateBreakMargins: (pagedId, updates) => {
      if (updates.length === 0) return;
      if (updates.length > 1) {
        let changed = false;
        for (const { key, marginTopPx } of updates) {
          const entry = activeTokens.get(key);
          if (!entry) continue;
          entry.marginTop = marginTopPx;
          changed = true;
        }
        if (changed) {
          rebuildRules(pagedId);
        }
        return;
      }

      const first = updates[0];
      if (!first) return;
      const entry = activeTokens.get(first.key);
      if (!entry) return;
      entry.marginTop = first.marginTopPx;
      if (entry.rule) {
        entry.rule.style.setProperty(
          'margin-top',
          `${first.marginTopPx}px`,
          'important'
        );
      } else {
        rebuildRules(pagedId);
      }
    },
  };
}
