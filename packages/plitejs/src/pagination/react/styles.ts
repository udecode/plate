import { resolveColumnGeometry } from '../columns.internal';
import type { PageSettings } from '../index';
import {
  resolveBlockSectionIndex,
  type ResolvedPageMetrics,
  resolveSectionColumns,
  resolveSectionPageMetrics,
  settingsHasMultiColumn,
} from '../settings.internal';
import type { PageSliceState } from '../slice-types.internal';
import { findOwnedTable, readBlockFlowHints } from './measure-dom';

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
  [data-editor-keep-with-next="true"] {
    break-after: avoid !important;
    page-break-after: avoid !important;
  }
  [data-editor-keep-lines-together="true"] {
    break-inside: avoid !important;
    page-break-inside: avoid !important;
  }
  [data-editor-page-break-before="true"] {
    break-before: page !important;
    page-break-before: always !important;
  }
  [data-editor-widow-control="false"] {
    orphans: 1 !important;
    widows: 1 !important;
  }
  [data-page-fit-sizer] {
    position: static !important;
    height: auto !important;
    width: 100% !important;
  }
  [data-page-fit-content] {
    position: static !important;
    width: 100% !important;
    transform: none !important;
  }
}`;

const getStyleSheetCtor = (root: Node): typeof CSSStyleSheet | null => {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const realmCtor = doc?.defaultView?.CSSStyleSheet;

  if (typeof realmCtor === 'function') return realmCtor;
  if (typeof CSSStyleSheet === 'function') return CSSStyleSheet;

  return null;
};

export const supportsAdoptedStyleSheets = (root: Node): root is StyleRoot => {
  const SheetCtor = getStyleSheetCtor(root);

  if (!SheetCtor || typeof SheetCtor.prototype?.replaceSync !== 'function') {
    return false;
  }
  const candidate = root as Partial<StyleRoot>;

  return Array.isArray(candidate.adoptedStyleSheets);
};

export const acquireBaseSheet = (root: StyleRoot): (() => void) => {
  let entry = BASE_SHEETS.get(root);

  if (!entry) {
    const SheetCtor = getStyleSheetCtor(root);

    if (!SheetCtor) return () => {};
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
};

export type InstanceGapSheet = {
  detach: () => void;
  prepareColumnSlots: (
    pagedId: string,
    settings: PageSettings,
    pageGap: number,
    elements: readonly HTMLElement[],
    resolveModelIndex?: (el: HTMLElement, domIndex: number) => number
  ) => void;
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
  syncColumnAssignments: (
    pagedId: string,
    settings: PageSettings,
    pageGap: number,
    state: PageSliceState,
    resolveBlockEl: (key: string, index: number) => HTMLElement | undefined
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

const buildStaticColumnRules = (
  pagedId: string,
  settings: PageSettings,
  pageGap: number
): Readonly<{ printCss: string; screenRules: readonly string[] }> => {
  if (!settingsHasMultiColumn(settings)) {
    return { printCss: '', screenRules: [] };
  }

  const sectionCount = Math.max(1, settings.sections?.length ?? 0);
  const screenRules: string[] = [];

  for (let s = 0; s < sectionCount; s += 1) {
    const secColumns = resolveSectionColumns(settings, s);
    const secMetrics = resolveSectionPageMetrics(settings, s, pageGap);
    const geom = resolveColumnGeometry(secColumns, secMetrics.contentWidth);

    if (geom.columnCount <= 1) continue;
    const trailingEnd = Math.max(0, secMetrics.contentWidth - geom.columnWidth);

    for (let c = 0; c < geom.columnCount; c += 1) {
      const slot = `s${s}c${c}`;
      const colOffset = c * (geom.columnWidth + geom.spacePx);

      // Width constraint stays active during measuring so pass 1 wraps text at
      // exact column width while preserving author inline `margin-left` (IndentPlugin).
      screenRules.push(
        `[data-editor-paged-id="${pagedId}"] > [data-editor-page-col="${slot}"] { margin-inline-end: ${trailingEnd}px !important; max-width: ${geom.columnWidth}px !important; box-sizing: border-box !important; }`
      );
      if (colOffset > 0) {
        screenRules.push(
          `[data-editor-paged-id="${pagedId}"]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-col="${slot}"] { position: relative !important; inset-inline-start: ${colOffset}px !important; }`
        );
      }
    }
  }

  // Uniform single-section multi-column print CSS (heterogeneous multi-section
  // documents fall back to sequential print flow since flat DOM has no section wrappers).
  let printCss = '';

  if (
    sectionCount === 1 &&
    (settings.columns?.count ?? 1) > 1 &&
    settings.columns
  ) {
    const secMetrics = resolveSectionPageMetrics(settings, 0, pageGap);
    const geom = resolveColumnGeometry(
      settings.columns,
      secMetrics.contentWidth
    );
    const ruleDecl = geom.separator
      ? ' column-rule: 1px solid var(--editor-page-column-separator, currentColor) !important;'
      : '';

    printCss =
      `@media print {\n` +
      `  [data-editor-paged-id="${pagedId}"] { column-count: ${geom.columnCount} !important; column-gap: ${geom.spacePx}px !important; column-fill: ${geom.fill} !important;${ruleDecl} }\n` +
      `  [data-editor-paged-id="${pagedId}"] > [data-editor-column-span="all"] { column-span: all !important; }\n` +
      `  [data-editor-paged-id="${pagedId}"] > [data-editor-column-break-before="true"] { break-before: column !important; }\n` +
      `}`;
  }

  return { printCss, screenRules };
};

export const createInstanceGapSheet = (
  root: StyleRoot | null
): InstanceGapSheet => {
  const SheetCtor = root ? getStyleSheetCtor(root) : null;
  const sheet =
    root && SheetCtor && supportsAdoptedStyleSheets(root)
      ? new SheetCtor()
      : null;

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
  const activeColEls = new Set<HTMLElement>();
  let columnScreenRules: readonly string[] = [];
  let columnPrintCss = '';
  let columnRulesSig = '';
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

    for (const colRule of columnScreenRules) {
      lines.push(colRule);
    }

    for (const entry of activeTokens.values()) {
      lines.push(
        `[data-editor-paged-id="${pagedId}"]:not([data-editor-pagination-measuring="true"]) > [data-editor-page-gap="${entry.token}"] { margin-top: ${entry.marginTop}px !important; }`
      );
    }

    const screenBlock =
      lines.length > 0 ? `@media screen {\n${lines.join('\n')}\n}` : '';
    const fullCss = columnPrintCss
      ? `${screenBlock}\n${columnPrintCss}`
      : screenBlock;

    sheet.replaceSync(fullCss);

    const mediaRule = sheet.cssRules[0] as CSSMediaRule | undefined;
    let idx = 0;

    if (lastRootSpec) {
      rootMetricsRule =
        (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
      idx += 1;
    } else {
      rootMetricsRule = null;
    }

    idx += columnScreenRules.length;

    for (const entry of activeTokens.values()) {
      entry.rule =
        (mediaRule?.cssRules[idx] as CSSStyleRule | undefined) ?? null;
      idx += 1;
    }
  };

  const ensureColumnRules = (
    pagedId: string,
    settings: PageSettings,
    pageGap: number
  ) => {
    const built = buildStaticColumnRules(pagedId, settings, pageGap);
    const sig = `${built.screenRules.join('\n')}||${built.printCss}`;

    if (sig !== columnRulesSig) {
      columnRulesSig = sig;
      columnScreenRules = built.screenRules;
      columnPrintCss = built.printCss;
      rebuildRules(pagedId);
    }
  };

  const clearColumnAttrs = () => {
    for (const el of activeColEls) {
      el.removeAttribute('data-editor-page-col');
    }
    activeColEls.clear();
  };

  return {
    detach: () => {
      for (const entry of activeTokens.values()) {
        entry.el.removeAttribute('data-editor-page-gap');
      }
      activeTokens.clear();
      clearColumnAttrs();
      columnScreenRules = [];
      columnPrintCss = '';
      columnRulesSig = '';
      rootMetricsRule = null;
      lastRootSpec = null;
      if (root && sheet) {
        root.adoptedStyleSheets = root.adoptedStyleSheets.filter(
          (s) => s !== sheet
        );
      }
    },
    prepareColumnSlots: (
      pagedId,
      settings,
      pageGap,
      elements,
      resolveModelIndex
    ) => {
      ensureColumnRules(pagedId, settings, pageGap);
      if (!settingsHasMultiColumn(settings)) {
        clearColumnAttrs();
        return;
      }

      for (let i = 0; i < elements.length; i += 1) {
        const el = elements[i];

        if (!el) continue;
        const modelIdx = resolveModelIndex ? resolveModelIndex(el, i) : i;
        const secIdx = resolveBlockSectionIndex(settings, modelIdx);
        const secCols = resolveSectionColumns(settings, secIdx);
        const spanAll =
          readBlockFlowHints(el).columnSpan === 'all' ||
          Boolean(findOwnedTable(el));

        if ((secCols?.count ?? 1) > 1 && !spanAll) {
          const curAttr = el.getAttribute('data-editor-page-col');

          if (!curAttr || !curAttr.startsWith(`s${secIdx}c`)) {
            el.setAttribute('data-editor-page-col', `s${secIdx}c0`);
          }
          activeColEls.add(el);
        } else if (el.hasAttribute('data-editor-page-col')) {
          el.removeAttribute('data-editor-page-col');
          activeColEls.delete(el);
        }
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
    syncColumnAssignments: (
      pagedId,
      settings,
      pageGap,
      state,
      resolveBlockEl
    ) => {
      ensureColumnRules(pagedId, settings, pageGap);
      if (!state.hasMultiColumn || !state.blockColumns) {
        clearColumnAttrs();
        return;
      }

      const nextActive = new Set<HTMLElement>();

      for (let i = 0; i < state.keys.length; i += 1) {
        const key = state.keys[i];
        const el = key ? resolveBlockEl(key, i) : undefined;

        if (!el) continue;
        const secIdx = state.blockSectionIndices?.[i] ?? 0;
        const pageIdx = state.blockPages[i] ?? 0;
        const page = state.pages[pageIdx];
        const secCols = resolveSectionColumns(settings, secIdx);
        const colWidth = state.blockWidths?.[i];
        const isNarrowColumn =
          (secCols?.count ?? 1) > 1 &&
          colWidth !== undefined &&
          page !== undefined &&
          colWidth < page.contentRect.width - 0.5;

        if (isNarrowColumn) {
          const colIdx = state.blockColumns[i] ?? 0;
          const slot = `s${secIdx}c${colIdx}`;

          if (el.getAttribute('data-editor-page-col') !== slot) {
            el.setAttribute('data-editor-page-col', slot);
          }
          nextActive.add(el);
        } else if (el.hasAttribute('data-editor-page-col')) {
          el.removeAttribute('data-editor-page-col');
        }
      }

      for (const prevEl of activeColEls) {
        if (!nextActive.has(prevEl)) {
          prevEl.removeAttribute('data-editor-page-col');
        }
      }
      activeColEls.clear();
      for (const el of nextActive) activeColEls.add(el);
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
