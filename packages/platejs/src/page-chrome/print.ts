import { isRecord } from '../internal/engine-kit';
import {
  DEFAULT_PAGE_SETTINGS,
  type PageStoryRoots,
} from '../pagination/page-settings';
import { pageRules, printMedia } from '../pagination/print-css';
import {
  escapePageChromeCssString,
  type PageChromeBrowserPrintCssOptions,
  type PageChromeNodeLike,
} from './settings';

type Nodes = readonly PageChromeNodeLike[];
type Area = 'bottom' | 'top';
const AREAS = ['top', 'bottom'] as const;
const quoted = (text: string) => `"${escapePageChromeCssString(text)}"`;

/** The content of a line as CSS: strings, and counters for page numbers. */
const contentOf = (children: unknown, hasNumbers: boolean): string[] =>
  Array.isArray(children)
    ? children.filter(isRecord).flatMap((child) => {
        if (typeof child.text === 'string') {
          return child.text ? quoted(child.text) : [];
        }
        if (
          child.type !== 'field' ||
          typeof child.wordInstruction !== 'string'
        ) {
          return contentOf(child.children, hasNumbers);
        }
        const [word] = child.wordInstruction.trim().split(/\s+/u, 1);
        const counter = { NUMPAGES: 'pages', PAGE: 'page' }[word.toUpperCase()];
        if (counter) return hasNumbers ? `counter(${counter})` : [];
        return typeof child.value === 'string' && child.value
          ? quoted(child.value)
          : [];
      })
    : [];

/** A story as the margin box at the side that its first block is aligned to. */
const boxOf = (area: Area, nodes: Nodes, hasNumbers: boolean): string => {
  const lines = nodes
    .filter(isRecord)
    .map(({ children }) => contentOf(children, hasNumbers).join(' '))
    .filter(Boolean);
  if (!lines.length) return '';
  const [first] = nodes;
  const align = isRecord(first) ? (first.textAlign ?? first.align) : undefined;
  const side =
    align === 'center'
      ? 'center'
      : align === 'right' || align === 'end'
        ? 'right'
        : 'left';
  const place =
    area === 'top'
      ? 'vertical-align: bottom; padding-bottom: 12px;'
      : 'vertical-align: top; padding-top: 12px;';
  return `@${area}-${side} { content: ${lines.join(' "\\A " ')}; font-size: 9pt; color: #475569; white-space: pre-line; ${place} }`;
};

const clear = (area: Area): string =>
  ['left-corner', 'left', 'center', 'right', 'right-corner']
    .map((side) => `@${area}-${side} { content: ""; }`)
    .join(' ');

/**
 * Compiles live `@media print` `@page` rules with running headers, footers,
 * dynamic CSS `counter(page)` / `counter(pages)` page numbers, `differentFirstPage`,
 * `differentOddEven`, `startAt`, and `showOnFirstPage` for browser `window.print()`.
 */
export function compilePageChromeBrowserPrintCss({
  pageSettings,
  roots = {},
}: PageChromeBrowserPrintCssOptions = {}): string {
  const settings = pageSettings ?? DEFAULT_PAGE_SETTINGS;
  const { differentFirstPage, differentOddEven, pageNumbering } = settings;
  const sections = settings.sections ?? [];
  const own = sections[0]?.pageNumbering;
  const isNumbered =
    own?.showOnFirstPage ?? pageNumbering?.showOnFirstPage ?? true;
  const keyOf = (area: Area, kind: keyof PageStoryRoots) =>
    (area === 'top' ? settings.headerRoots : settings.footerRoots)?.[kind];
  const box = (area: Area, kind: keyof PageStoryRoots, hasNumbers = true) => {
    const key = keyOf(area, kind);
    return key && Object.hasOwn(roots, key)
      ? boxOf(area, roots[key], hasNumbers)
      : '';
  };
  /** A rule that takes the boxes of all pages away and puts others there, for the areas that have any. */
  const pages = (
    selector: string,
    isOwn: (area: Area) => unknown,
    of: (area: Area) => string
  ) => {
    const css = AREAS.filter(isOwn).flatMap((area) => [clear(area), of(area)]);
    return css.length
      ? [`@page ${selector} { ${css.filter(Boolean).join(' ')} }`]
      : [];
  };
  const firstBox = (area: Area) =>
    box(area, differentFirstPage ? 'first' : 'default', isNumbered);
  const start = own?.startAt ?? pageNumbering?.startAt ?? 1;
  const offsetOf = (at: number) =>
    (Number.isFinite(at) ? Math.floor(at) : 1) - 1;

  return printMedia([
    ...pageRules(
      settings,
      [
        ...AREAS.map(clear),
        ...AREAS.map((area) => box(area, 'default')),
      ].filter(Boolean)
    ),
    ...(differentFirstPage || !isNumbered
      ? pages(
          ':first',
          (area) => box(area, 'default') || firstBox(area),
          firstBox
        )
      : []),
    ...(differentOddEven
      ? pages(
          ':left',
          (area) => keyOf(area, 'even') !== undefined,
          (area) => box(area, 'even')
        )
      : []),
    ...(offsetOf(start)
      ? [
          `body, [data-slot="page-chrome-content"], [data-slot="page-chrome-static"] { counter-reset: page ${offsetOf(start)}; }`,
        ]
      : []),
    ...sections.flatMap((section, s) => {
      const at = section.pageNumbering?.startAt;
      if (!s || at === undefined || !Number.isFinite(at)) return [];
      return `[data-editor-page-section="${s}"]:not([data-editor-page-section="${s}"] ~ [data-editor-page-section="${s}"]), [data-section-index="${s}"]:not([data-section-index="${s}"] ~ [data-section-index="${s}"]), [data-section-break-index="${s}"] { counter-reset: page ${offsetOf(at)}; }`;
    }),
  ]);
}
