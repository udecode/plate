import { sha256HexSync } from '../internal/edge-crypto';
import { isRecord } from '../internal/engine-kit';
import {
  formatCrossRefLabel,
  resolveEffectivePageSections,
  indexPageChromeDocument,
  computeStructuralLineNumberSeal,
  normalizeCssMargins,
  resolvePageHeaderFooterRoots,
  splitTableHeaderRows,
} from './document-index';
import {
  DEFAULT_PAGE_SETTINGS,
  resolveSectionPageMetrics,
  resolveBlockSectionIndex,
  resolvePageMetrics,
} from './pagination-bridge.internal';
import {
  type PageChromeNodeLike,
  type PageChromeDocumentIndex,
  escapePageChromeHtml,
  PAGE_CHROME_CROSS_REF_TYPE,
  type CrossRefFormat,
  isCrossRefFormat,
  type PageChromePrintCompileOptions,
  type PageChromePrintCompileResult,
  normalizeWatermarkConfig,
  normalizeClassificationText,
  extractVisiblePlainText,
  escapePageChromeCssString,
  type StructuralLineNumberEntry,
  type IndexedTableOfCaptions,
  type IndexedCaptionEntry,
  PAGE_CHROME_SECTION_BREAK_TYPE,
  normalizePageFlowProps,
  isValidBookmarkSlug,
  PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE,
  PAGE_CHROME_INLINE_CAPTION_TYPE,
  renderWatermarkSvg,
  isSafeCoverImageUrl,
  canonicalPageChromeJson,
  type PageChromeTypstCompileResult,
  escapePageChromeTypstString,
  escapePageChromeTypstMarkup,
  isValidTypstLabelSlug,
  UNRESOLVED_CROSS_REF_LABEL,
  DEFAULT_LINE_NUMBERS_CONFIG,
  type PageChromeBrowserPrintCssOptions,
} from './settings';

const FOOTNOTE_REF_TYPE = 'footnoteReference';
const FOOTNOTE_DEF_TYPE = 'footnoteDefinition';

const collectFootnoteDefinitions = (
  nodes: readonly PageChromeNodeLike[]
): Readonly<{
  citedRefs: Set<string>;
  definitionsByRef: Map<string, PageChromeNodeLike>;
}> => {
  const definitionsByRef = new Map<string, PageChromeNodeLike>();
  const citedRefs = new Set<string>();

  for (const node of nodes) {
    if (
      node &&
      node.type === FOOTNOTE_DEF_TYPE &&
      typeof node.ref === 'string' &&
      node.ref.trim().length > 0 &&
      !definitionsByRef.has(node.ref)
    ) {
      definitionsByRef.set(node.ref, node);
    }
  }

  const walkRefs = (list: readonly PageChromeNodeLike[] | undefined) => {
    if (!Array.isArray(list)) return;
    for (const child of list) {
      if (!isRecord(child)) continue;
      if (
        child.type === FOOTNOTE_REF_TYPE &&
        typeof child.ref === 'string' &&
        child.ref.trim().length > 0
      ) {
        citedRefs.add(child.ref);
      }
      if (Array.isArray(child.children)) {
        walkRefs(child.children);
      }
    }
  };

  for (const node of nodes) {
    if (!node || node.type === FOOTNOTE_DEF_TYPE) continue;
    walkRefs(node.children);
  }

  return { citedRefs, definitionsByRef };
};

const renderInlineNodesHtml = (
  children: readonly PageChromeNodeLike[] | undefined,
  index: PageChromeDocumentIndex,
  footnotes?: Readonly<{
    definitionsByRef: ReadonlyMap<string, PageChromeNodeLike>;
    emittedRefs: Set<string>;
  }>
): string => {
  if (!Array.isArray(children)) return '';
  let out = '';
  for (const child of children) {
    if (!isRecord(child)) continue;
    if (typeof child.text === 'string') {
      let textHtml = escapePageChromeHtml(child.text);
      if (child.code === true) textHtml = `<code>${textHtml}</code>`;
      if (child.bold === true) textHtml = `<strong>${textHtml}</strong>`;
      if (child.italic === true) textHtml = `<em>${textHtml}</em>`;
      if (child.underline === true) textHtml = `<u>${textHtml}</u>`;
      out += textHtml;
      continue;
    }
    if (
      footnotes &&
      child.type === FOOTNOTE_REF_TYPE &&
      typeof child.ref === 'string' &&
      child.ref.trim().length > 0
    ) {
      const { ref } = child;
      const safeRef = escapePageChromeHtml(ref);
      const def = footnotes.definitionsByRef.get(ref);
      if (def && !footnotes.emittedRefs.has(ref)) {
        footnotes.emittedRefs.add(ref);
        const defHtml = renderInlineNodesHtml(def.children, index);
        out +=
          `<sup class="page-chrome-footnote-ref"><a href="#fn-${safeRef}">${safeRef}</a></sup>` +
          `<span class="page-chrome-footnote-body" id="fn-${safeRef}" data-footnote-ref="${safeRef}">${defHtml}</span>`;
      } else {
        out += `<sup class="page-chrome-footnote-ref"><a href="#fn-${safeRef}">${safeRef}</a></sup>`;
      }
      continue;
    }
    if (child.type === PAGE_CHROME_CROSS_REF_TYPE) {
      const targetId =
        typeof child.targetId === 'string' ? child.targetId.trim() : '';
      const format: CrossRefFormat = isCrossRefFormat(child.format)
        ? child.format
        : 'label-and-number';
      const target = targetId ? index.bookmarksById[targetId] : undefined;
      const label = escapePageChromeHtml(formatCrossRefLabel(target, format));
      if (target) {
        out += `<a class="page-chrome-cross-ref" href="#${escapePageChromeHtml(target.bookmark)}">${label}</a>`;
      } else {
        out += `<span class="page-chrome-cross-ref page-chrome-cross-ref-broken">${label}</span>`;
      }
      continue;
    }
    if (child.type === 'a' || child.type === 'link') {
      const inner = renderInlineNodesHtml(
        Array.isArray(child.children) ? child.children : undefined,
        index,
        footnotes
      );
      const url = typeof child.url === 'string' ? child.url.trim() : '';
      const safeHref =
        url.startsWith('#') ||
        url.startsWith('https://') ||
        url.startsWith('http://') ||
        url.startsWith('mailto:')
          ? escapePageChromeHtml(url)
          : '';
      out += safeHref ? `<a href="${safeHref}">${inner}</a>` : inner;
      continue;
    }
    if (Array.isArray(child.children)) {
      out += renderInlineNodesHtml(child.children, index, footnotes);
    }
  }
  return out;
};

/** Compiles document blocks, multi-section CSS `@page` rules, headers/footers, watermarks, and seals into print HTML. */
export function compilePageChromePrintHtml(
  nodes: readonly PageChromeNodeLike[],
  options: PageChromePrintCompileOptions = {}
): PageChromePrintCompileResult {
  const pageSettings = options.pageSettings ?? DEFAULT_PAGE_SETTINGS;
  const sections = resolveEffectivePageSections(nodes, pageSettings);
  const index = indexPageChromeDocument(nodes, sections);
  const lineNumberSeal = computeStructuralLineNumberSeal(
    nodes,
    sections,
    options.chrome?.lineNumbers
  );
  const watermark = options.watermarkOverride
    ? normalizeWatermarkConfig(options.watermarkOverride)
    : normalizeWatermarkConfig(options.chrome?.watermark);

  const roots = options.roots ?? {};
  const banner = options.classificationBanner
    ? normalizeClassificationText(options.classificationBanner)
    : '';
  const { citedRefs, definitionsByRef } = collectFootnoteDefinitions(nodes);
  const hasCitedFootnotes = [...citedRefs].some((ref) =>
    definitionsByRef.has(ref)
  );
  const footnoteRenderCtx = hasCitedFootnotes
    ? { definitionsByRef, emittedRefs: new Set<string>() }
    : undefined;

  const CSS_NAMED_PRESETS = new Set([
    'a3',
    'a4',
    'a5',
    'b4',
    'b5',
    'legal',
    'letter',
  ]);
  const pageCssRules: string[] = [];
  for (let s = 0; s < sections.length; s += 1) {
    const sec = sections[s];
    if (!sec) continue;
    const preset = sec.preset ?? pageSettings.preset ?? 'letter';
    const rawOrientation =
      sec.orientation ?? pageSettings.orientation ?? 'portrait';
    const orientation =
      rawOrientation === 'landscape' ? 'landscape' : 'portrait';
    const secSize = sec.size ?? pageSettings.size;
    const sizeDecl =
      secSize || !CSS_NAMED_PRESETS.has(preset)
        ? (() => {
            const metrics = resolveSectionPageMetrics(pageSettings, sec);
            return `${Math.round(metrics.pageWidth)}px ${Math.round(metrics.pageHeight)}px`;
          })()
        : `${preset} ${orientation}`;
    const m = normalizeCssMargins(sec.margins ?? pageSettings.margins);
    const resolvedRoots = resolvePageHeaderFooterRoots({
      pageIndex: 0,
      pageSettings,
      section: sec,
      sectionPageIndex: 1,
    });
    const rawHeader =
      (resolvedRoots.headerRoot &&
      Object.hasOwn(roots, resolvedRoots.headerRoot)
        ? extractVisiblePlainText(roots[resolvedRoots.headerRoot]).trim()
        : '') ||
      options.headerTextFallback ||
      '';
    const rawFooter =
      (resolvedRoots.footerRoot &&
      Object.hasOwn(roots, resolvedRoots.footerRoot)
        ? extractVisiblePlainText(roots[resolvedRoots.footerRoot]).trim()
        : '') ||
      options.footerTextFallback ||
      '';
    const normalizedRawHeader = normalizeClassificationText(rawHeader);
    const effectiveHeader = banner
      ? normalizedRawHeader &&
        normalizedRawHeader.toLowerCase().includes(banner.toLowerCase())
        ? normalizedRawHeader
        : normalizedRawHeader
          ? `${banner} | ${normalizedRawHeader}`
          : banner
      : rawHeader;

    pageCssRules.push(
      `@page sec_${s} { ` +
        `size: ${sizeDecl}; ` +
        `margin: ${m.top}px ${m.right}px ${m.bottom}px ${m.left}px; ${
          effectiveHeader
            ? `@top-center { content: "${escapePageChromeCssString(effectiveHeader)}"; font-size: 9pt; color: #475569; } `
            : ''
        }${
          rawFooter
            ? `@bottom-left { content: "${escapePageChromeCssString(rawFooter)}"; font-size: 9pt; color: #475569; } `
            : ''
        }@bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 9pt; color: #475569; }${
          hasCitedFootnotes
            ? ' @footnote { border-top: 1px solid #cbd5e1; padding-top: 6px; margin-top: 8px; }'
            : ''
        } }`
    );
  }

  const lineEntryByBlock = new Map<number, StructuralLineNumberEntry>();
  for (const entry of lineNumberSeal.entries) {
    lineEntryByBlock.set(entry.blockIndex, entry);
  }
  const tocByBlock = new Map<number, IndexedTableOfCaptions>();
  for (const t of index.tablesOfCaptions) {
    tocByBlock.set(t.blockIndex, t);
  }
  const captionByBlock = new Map<number, IndexedCaptionEntry>();
  for (const c of index.captions) {
    captionByBlock.set(c.blockIndex, c);
  }

  const sectionsHtml: string[] = [];
  for (let s = 0; s < sections.length; s += 1) {
    const secBlocks: string[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || node.type === PAGE_CHROME_SECTION_BREAK_TYPE) continue;
      if (
        hasCitedFootnotes &&
        node.type === FOOTNOTE_DEF_TYPE &&
        typeof node.ref === 'string' &&
        citedRefs.has(node.ref) &&
        definitionsByRef.get(node.ref) === node
      ) {
        continue;
      }
      if (resolveBlockSectionIndex(sections, i) !== s) continue;

      const flow = normalizePageFlowProps(node);
      const flowClasses: string[] = [];
      if (flow.keepWithNext) flowClasses.push('page-chrome-keep-with-next');
      if (flow.keepLinesTogether) flowClasses.push('page-chrome-keep-lines');
      if (flow.pageBreakBefore) {
        flowClasses.push('page-chrome-page-break-before');
      }
      if (flow.pageBreakAfter) {
        flowClasses.push('page-chrome-page-break-after');
      }
      if (flow.widowControl === false) {
        flowClasses.push('page-chrome-no-widow-control');
      }

      const lineEntry = lineEntryByBlock.get(i);
      const lineBadge =
        lineEntry?.displayNumber !== null &&
        lineEntry?.displayNumber !== undefined
          ? `<span class="page-chrome-line-num" aria-hidden="true">${lineEntry.displayNumber}</span>`
          : '';
      const bookmarkAttr = isValidBookmarkSlug(node.bookmark)
        ? ` id="${escapePageChromeHtml(node.bookmark)}"`
        : '';
      const classAttr =
        flowClasses.length > 0 ? ` class="${flowClasses.join(' ')}"` : '';

      if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const toc = tocByBlock.get(i);
        const items = (toc?.entries ?? [])
          .map(
            (c) =>
              `<li><a href="#${escapePageChromeHtml(c.bookmark)}"><strong>${escapePageChromeHtml(c.displayLabel)}</strong>${c.captionText ? `: ${escapePageChromeHtml(c.captionText)}` : ''}</a></li>`
          )
          .join('');
        secBlocks.push(
          `<nav class="page-chrome-toc-captions${flowClasses.length ? ` ${flowClasses.join(' ')}` : ''}">` +
            `<h3>${escapePageChromeHtml(toc?.title ?? 'Table of Captions')}</h3>` +
            `<ol>${items || '<li>No captions in document.</li>'}</ol></nav>`
        );
      } else if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const cap = captionByBlock.get(i);
        const capId = cap?.bookmark ?? '';
        secBlocks.push(
          `<figcaption${capId ? ` id="${escapePageChromeHtml(capId)}"` : ''} class="page-chrome-inline-caption${flowClasses.length ? ` ${flowClasses.join(' ')}` : ''}">` +
            `${lineBadge}<strong>${escapePageChromeHtml(cap?.displayLabel ?? 'Figure')}</strong>` +
            `${cap?.captionText ? `: ${escapePageChromeHtml(cap.captionText)}` : ''}</figcaption>`
        );
      } else if (node.type === 'table') {
        const rows = Array.isArray(node.children) ? node.children : [];
        const { bodyRows, headerRows } = splitTableHeaderRows(rows);
        const renderRow = (row: PageChromeNodeLike, isHeader: boolean) => {
          const cells = Array.isArray(row.children) ? row.children : [];
          const tag = isHeader ? 'th' : 'td';
          return `<tr>${cells.map((cell) => `<${tag}>${renderInlineNodesHtml(cell.children, index, footnoteRenderCtx)}</${tag}>`).join('')}</tr>`;
        };
        secBlocks.push(
          `<table class="page-chrome-print-table${flowClasses.length ? ` ${flowClasses.join(' ')}` : ''}">${
            headerRows.length > 0
              ? `<thead>${headerRows.map((r) => renderRow(r, true)).join('')}</thead>`
              : ''
          }<tbody>${bodyRows.map((r) => renderRow(r, false)).join('')}</tbody></table>`
        );
      } else if (
        typeof node.type === 'string' &&
        (node.type === 'heading' || /^h[1-6]$/.test(node.type))
      ) {
        const level =
          typeof node.level === 'number' && node.level >= 1 && node.level <= 6
            ? node.level
            : /^h([1-6])$/.test(node.type)
              ? Number(node.type.slice(1))
              : 2;
        secBlocks.push(
          `<h${level}${bookmarkAttr}${classAttr}>${lineBadge}${renderInlineNodesHtml(node.children, index, footnoteRenderCtx)}</h${level}>`
        );
      } else {
        secBlocks.push(
          `<p${bookmarkAttr}${classAttr}>${lineBadge}${renderInlineNodesHtml(node.children, index, footnoteRenderCtx)}</p>`
        );
      }
    }

    const secStartAt =
      sections[s]?.pageNumbering?.startAt ??
      (s === 0 ? pageSettings.pageNumbering?.startAt : undefined);
    const secCounterStyle =
      secStartAt !== undefined && secStartAt !== 1
        ? ` counter-reset: page ${secStartAt - 1};`
        : '';

    sectionsHtml.push(
      `<section class="page-chrome-section" style="page: sec_${s};${secCounterStyle}" data-section-index="${s}">${secBlocks.join('\n')}</section>`
    );
  }

  const watermarkSvg = watermark.enabled ? renderWatermarkSvg(watermark) : '';
  const coverHtml =
    options.chrome?.cover &&
    isSafeCoverImageUrl(options.chrome.cover.url, { allowHttps: false })
      ? `<div class="page-chrome-cover"><img src="${escapePageChromeHtml(options.chrome.cover.url)}" alt="${escapePageChromeHtml(options.chrome.cover.alt ?? '')}" /></div>`
      : '';
  const bannerHtml = banner
    ? `<div class="page-chrome-classification-banner" role="banner">${escapePageChromeHtml(banner)}</div>`
    : '';
  const titleHtml = escapePageChromeHtml(options.title ?? 'Document');

  const html = [
    '<!DOCTYPE html>',
    '<html lang="en"><head><meta charset="utf-8" />',
    `<title>${titleHtml}</title>`,
    '<style>',
    pageCssRules.join('\n'),
    'body { font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; color: #0f172a; line-height: 1.6; }',
    '.page-chrome-keep-with-next { break-after: avoid; page-break-after: avoid; }',
    '.page-chrome-keep-lines { break-inside: avoid; page-break-inside: avoid; }',
    '.page-chrome-page-break-before { break-before: page; page-break-before: always; }',
    '.page-chrome-page-break-after { break-after: page; page-break-after: always; }',
    'p { orphans: 2; widows: 2; }',
    '.page-chrome-no-widow-control { orphans: 1; widows: 1; }',
    '.page-chrome-print-table { width: 100%; border-collapse: collapse; margin: 12px 0; }',
    '.page-chrome-print-table thead { display: table-header-group; }',
    '.page-chrome-print-table tr { break-inside: avoid; page-break-inside: avoid; }',
    '.page-chrome-print-table th, .page-chrome-print-table td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; }',
    '.page-chrome-watermark-layer { position: fixed; inset: 0; pointer-events: none; z-index: 0; }',
    '.page-chrome-classification-banner { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; text-align: center; padding: 4px 8px; border-bottom: 1px solid #cbd5e1; margin-bottom: 12px; }',
    '.page-chrome-line-num { display: inline-block; width: 2.5em; margin-left: -2.8em; color: #64748b; font-size: 10px; font-variant-numeric: tabular-nums; user-select: none; }',
    ...(hasCitedFootnotes
      ? [
          '.page-chrome-footnote-ref { font-size: 0.75em; vertical-align: super; line-height: 0; }',
          '.page-chrome-footnote-ref a { color: inherit; text-decoration: none; }',
          '.page-chrome-footnote-body { float: footnote; font-size: 9pt; line-height: 1.4; color: #334155; }',
          '@supports (float: footnote) { .page-chrome-footnotes-fallback { display: none; } }',
          '@supports not (float: footnote) { .page-chrome-footnote-body { display: none; } .page-chrome-footnotes-fallback { margin-top: 24px; padding-top: 8px; border-top: 1px solid #cbd5e1; font-size: 9pt; line-height: 1.4; color: #334155; } }',
        ]
      : []),
    '</style></head><body>',
    watermarkSvg
      ? `<div class="page-chrome-watermark-layer">${watermarkSvg}</div>`
      : '',
    bannerHtml,
    coverHtml,
    sectionsHtml.join('\n'),
    footnoteRenderCtx && footnoteRenderCtx.emittedRefs.size > 0
      ? `<aside class="page-chrome-footnotes-fallback" aria-label="Footnotes">${[
          ...footnoteRenderCtx.emittedRefs,
        ]
          .map((ref) => {
            const def = definitionsByRef.get(ref);
            if (!def) return '';
            return `<div data-footnote-ref="${escapePageChromeHtml(ref)}"><sup>${escapePageChromeHtml(ref)}</sup> ${renderInlineNodesHtml(def.children, index)}</div>`;
          })
          .filter(Boolean)
          .join('')}</aside>`
      : '',
    '</body></html>',
  ]
    .filter(Boolean)
    .join('\n');

  const chromeDigestSha256 = sha256HexSync(
    canonicalPageChromeJson({
      banner,
      html,
      lineNumberDigestSha256: lineNumberSeal.lineNumberDigestSha256,
      watermark,
    })
  );

  return {
    chromeDigestSha256,
    html,
    index,
    lineNumberSeal,
    sections,
  };
}

/** Compiles document blocks, multi-section page geometry, captions, cross-refs, and seals into Typst markup. */
export function compilePageChromeToTypst(
  nodes: readonly PageChromeNodeLike[],
  options: PageChromePrintCompileOptions = {}
): PageChromeTypstCompileResult {
  const pageSettings = options.pageSettings ?? DEFAULT_PAGE_SETTINGS;
  const sections = resolveEffectivePageSections(nodes, pageSettings);
  const index = indexPageChromeDocument(nodes, sections);
  const lineNumberSeal = computeStructuralLineNumberSeal(
    nodes,
    sections,
    options.chrome?.lineNumbers
  );
  const watermark = options.watermarkOverride
    ? normalizeWatermarkConfig(options.watermarkOverride)
    : normalizeWatermarkConfig(options.chrome?.watermark);
  const roots = options.roots ?? {};
  const banner = options.classificationBanner
    ? normalizeClassificationText(options.classificationBanner)
    : '';
  const { citedRefs, definitionsByRef } = collectFootnoteDefinitions(nodes);
  const hasCitedFootnotes = [...citedRefs].some((ref) =>
    definitionsByRef.has(ref)
  );

  const chunks: string[] = [
    '// Page Chrome Typst 0.15.1 output',
    `#set document(title: "${escapePageChromeTypstString(options.title ?? 'Document')}")`,
  ];

  const renderInlineTypst = (
    children: readonly PageChromeNodeLike[] | undefined,
    visitedRefs: ReadonlySet<string> = new Set()
  ): string => {
    if (!Array.isArray(children)) return '';
    let out = '';
    for (const child of children) {
      if (!isRecord(child)) continue;
      if (typeof child.text === 'string') {
        let txt = escapePageChromeTypstMarkup(child.text);
        if (child.bold === true) txt = `*${txt}*`;
        if (child.italic === true) txt = `_${txt}_`;
        out += txt;
        continue;
      }
      if (
        hasCitedFootnotes &&
        child.type === FOOTNOTE_REF_TYPE &&
        typeof child.ref === 'string' &&
        child.ref.trim().length > 0
      ) {
        const def = !visitedRefs.has(child.ref)
          ? definitionsByRef.get(child.ref)
          : undefined;
        if (def) {
          const nextVisited = new Set(visitedRefs);
          nextVisited.add(child.ref);
          out += `#footnote[${renderInlineTypst(def.children, nextVisited)}]`;
          continue;
        }
      }
      if (child.type === PAGE_CHROME_CROSS_REF_TYPE) {
        const targetId =
          typeof child.targetId === 'string' ? child.targetId.trim() : '';
        const format: CrossRefFormat = isCrossRefFormat(child.format)
          ? child.format
          : 'label-and-number';
        const target = targetId ? index.bookmarksById[targetId] : undefined;
        if (target && isValidTypstLabelSlug(target.bookmark)) {
          if (format === 'page-number') {
            out += `p. #context locate(<${target.bookmark}>).page()`;
          } else if (
            target.kind === 'caption' &&
            format === 'label-and-number'
          ) {
            out += `@${target.bookmark}`;
          } else {
            out += `#link(<${target.bookmark}>)[${escapePageChromeTypstMarkup(formatCrossRefLabel(target, format))}]`;
          }
        } else {
          out += escapePageChromeTypstMarkup(UNRESOLVED_CROSS_REF_LABEL);
        }
        continue;
      }
      if (Array.isArray(child.children)) {
        out += renderInlineTypst(child.children, visitedRefs);
      }
    }
    return out;
  };

  const tocByBlock = new Map<number, IndexedTableOfCaptions>();
  for (const t of index.tablesOfCaptions) {
    tocByBlock.set(t.blockIndex, t);
  }
  const captionByBlock = new Map<number, IndexedCaptionEntry>();
  for (const c of index.captions) {
    captionByBlock.set(c.blockIndex, c);
  }

  const TYPST_PAPER_MAP: Readonly<Record<string, string>> = {
    a3: 'a3',
    a4: 'a4',
    a5: 'a5',
    b4: 'iso-b4',
    b5: 'iso-b5',
    executive: 'us-executive',
    folio: 'us-foolscap-folio',
    legal: 'us-legal',
    letter: 'us-letter',
    statement: 'us-statement',
    tabloid: 'us-tabloid',
  };
  for (let s = 0; s < sections.length; s += 1) {
    const sec = sections[s];
    if (!sec) continue;
    const rawPreset = sec.preset ?? pageSettings.preset ?? 'letter';
    const preset = Object.hasOwn(TYPST_PAPER_MAP, rawPreset)
      ? TYPST_PAPER_MAP[rawPreset]
      : 'us-letter';
    const flipped =
      (sec.orientation ?? pageSettings.orientation) === 'landscape';
    const secSize = sec.size ?? pageSettings.size;
    const typstPaperArgs = secSize
      ? (() => {
          const metrics = resolveSectionPageMetrics(pageSettings, sec);
          return [
            `width: ${Math.round(metrics.pageWidth * 0.75)}pt`,
            `height: ${Math.round(metrics.pageHeight * 0.75)}pt`,
          ];
        })()
      : [`paper: "${preset}"`, `flipped: ${flipped ? 'true' : 'false'}`];
    const m = normalizeCssMargins(sec.margins ?? pageSettings.margins);
    const resolvedRoots = resolvePageHeaderFooterRoots({
      pageIndex: 0,
      pageSettings,
      section: sec,
      sectionPageIndex: 1,
    });
    const rawHeader =
      (resolvedRoots.headerRoot &&
      Object.hasOwn(roots, resolvedRoots.headerRoot)
        ? extractVisiblePlainText(roots[resolvedRoots.headerRoot]).trim()
        : '') ||
      options.headerTextFallback ||
      '';
    const rawFooter =
      (resolvedRoots.footerRoot &&
      Object.hasOwn(roots, resolvedRoots.footerRoot)
        ? extractVisiblePlainText(roots[resolvedRoots.footerRoot]).trim()
        : '') ||
      options.footerTextFallback ||
      '';
    const normalizedRawHeader = normalizeClassificationText(rawHeader);
    const effectiveHeader = banner
      ? normalizedRawHeader &&
        normalizedRawHeader.toLowerCase().includes(banner.toLowerCase())
        ? normalizedRawHeader
        : normalizedRawHeader
          ? `${banner} | ${normalizedRawHeader}`
          : banner
      : rawHeader;

    const bgExpr = watermark.enabled
      ? `place(center + horizon, rotate(${watermark.angleDeg}deg, text(size: ${watermark.fontSizePx}pt, weight: "bold", fill: rgb("${watermark.color}").transparentize(${Math.round((1 - watermark.opacity) * 100)}%), "${escapePageChromeTypstString(watermark.text)}")))`
      : 'none';

    const pageArgs = [
      ...typstPaperArgs,
      `margin: (top: ${Math.round(m.top * 0.75)}pt, right: ${Math.round(m.right * 0.75)}pt, bottom: ${Math.round(m.bottom * 0.75)}pt, left: ${Math.round(m.left * 0.75)}pt)`,
      effectiveHeader
        ? `header: align(center, text(size: 9pt, "${escapePageChromeTypstString(effectiveHeader)}"))`
        : 'header: none',
      rawFooter
        ? `footer: context align(center, text(size: 9pt, "${escapePageChromeTypstString(rawFooter)} - Page " + str(counter(page).get().first()) + " of " + str(counter(page).final().first())))`
        : 'footer: context align(right, text(size: 9pt, "Page " + str(counter(page).get().first()) + " of " + str(counter(page).final().first())))',
      `background: ${bgExpr}`,
    ];

    chunks.push(`#set page(${pageArgs.join(', ')})`);

    const lineCfg =
      lineNumberSeal.sectionConfigs[s] ?? DEFAULT_LINE_NUMBERS_CONFIG;
    if (lineCfg.enabled) {
      chunks.push(
        `#set par.line(numbering: n => if calc.rem(n - ${lineCfg.start}, ${lineCfg.step}) == 0 and n >= ${lineCfg.start} { text(size: 8pt, fill: luma(110))[#n] }, numbering-scope: "${lineCfg.restart === 'newPage' ? 'page' : 'document'}")`
      );
    } else {
      chunks.push('#set par.line(numbering: none)');
    }

    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || node.type === PAGE_CHROME_SECTION_BREAK_TYPE) continue;
      if (
        hasCitedFootnotes &&
        node.type === FOOTNOTE_DEF_TYPE &&
        typeof node.ref === 'string' &&
        citedRefs.has(node.ref) &&
        definitionsByRef.get(node.ref) === node
      ) {
        continue;
      }
      if (resolveBlockSectionIndex(sections, i) !== s) continue;

      const flow = normalizePageFlowProps(node);
      if (flow.pageBreakBefore) chunks.push('#pagebreak()');

      if (node.type === PAGE_CHROME_TABLE_OF_CAPTIONS_TYPE) {
        const toc = tocByBlock.get(i);
        chunks.push(
          `#outline(title: "${escapePageChromeTypstString(toc?.title ?? 'Table of Captions')}", target: figure)`
        );
      } else if (node.type === PAGE_CHROME_INLINE_CAPTION_TYPE) {
        const cap = captionByBlock.get(i);
        const labelSuffix =
          cap && isValidTypstLabelSlug(cap.bookmark)
            ? ` <${cap.bookmark}>`
            : '';
        chunks.push(
          `#figure(kind: "${escapePageChromeTypstString(cap?.captionKind ?? 'figure')}", supplement: [${escapePageChromeTypstMarkup(cap?.seqCategory ?? 'Figure')}], caption: [${escapePageChromeTypstMarkup(cap?.captionText ?? '')}])[ ]${labelSuffix}`
        );
      } else if (node.type === 'table') {
        const rows = Array.isArray(node.children) ? node.children : [];
        const { bodyRows, headerRows } = splitTableHeaderRows(rows);
        const colCount = Math.max(
          1,
          ...rows.map((r) =>
            Array.isArray(r.children) ? r.children.length : 0
          )
        );
        const renderCells = (row: PageChromeNodeLike) =>
          (Array.isArray(row.children) ? row.children : [])
            .map((cell) => `[${renderInlineTypst(cell.children)}]`)
            .join(', ');
        const headerPart =
          headerRows.length > 0
            ? `table.header(${headerRows.map(renderCells).join(', ')}), `
            : '';
        const bodyPart = bodyRows.map(renderCells).join(', ');
        chunks.push(`#table(columns: ${colCount}, ${headerPart}${bodyPart})`);
      } else if (
        typeof node.type === 'string' &&
        (node.type === 'heading' || /^h[1-6]$/.test(node.type))
      ) {
        const level =
          typeof node.level === 'number' && node.level >= 1 && node.level <= 6
            ? node.level
            : /^h([1-6])$/.test(node.type)
              ? Number(node.type.slice(1))
              : 2;
        const labelSuffix = isValidTypstLabelSlug(node.bookmark)
          ? ` <${node.bookmark}>`
          : '';
        chunks.push(
          `${'='.repeat(level)} ${renderInlineTypst(node.children)}${labelSuffix}`
        );
      } else {
        const body = renderInlineTypst(node.children);
        const wrapped = flow.keepLinesTogether
          ? `#block(breakable: false)[${body}]`
          : body;
        if (isValidTypstLabelSlug(node.bookmark)) {
          chunks.push(
            `#metadata("${escapePageChromeTypstString(node.bookmark)}") <${node.bookmark}>\n${wrapped}`
          );
        } else {
          chunks.push(wrapped);
        }
      }
      if (flow.pageBreakAfter) chunks.push('#pagebreak()');
    }
  }

  const typst = chunks.join('\n\n');
  const chromeDigestSha256 = sha256HexSync(
    canonicalPageChromeJson({
      banner,
      lineNumberDigestSha256: lineNumberSeal.lineNumberDigestSha256,
      typst,
      watermark,
    })
  );

  return {
    chromeDigestSha256,
    index,
    lineNumberSeal,
    sections,
    typst,
  };
}

type CssMarginBoxAlignment = 'center' | 'left' | 'right';

const resolveStoryAlignment = (
  nodes: readonly PageChromeNodeLike[] | undefined
): CssMarginBoxAlignment => {
  const first = nodes?.[0];
  if (!first || !isRecord(first)) return 'left';
  const align = first.textAlign ?? first.align;
  if (align === 'center') return 'center';
  if (align === 'right' || align === 'end') return 'right';
  return 'left';
};

const compileStoryInlinesToCssExpr = (
  children: readonly PageChromeNodeLike[] | undefined,
  includePageNumbers: boolean
): string[] => {
  if (!Array.isArray(children)) return [];
  const parts: string[] = [];

  for (const child of children) {
    if (!isRecord(child)) continue;
    if (typeof child.text === 'string') {
      if (child.text.length > 0) {
        parts.push(`"${escapePageChromeCssString(child.text)}"`);
      }
      continue;
    }
    if (child.type === 'field' && typeof child.wordInstruction === 'string') {
      const keyword =
        child.wordInstruction.trim().split(/\s+/u, 1)[0]?.toUpperCase() ?? '';
      if (keyword === 'PAGE') {
        if (includePageNumbers) parts.push('counter(page)');
        continue;
      }
      if (keyword === 'NUMPAGES') {
        if (includePageNumbers) parts.push('counter(pages)');
        continue;
      }
      const fallback = typeof child.value === 'string' ? child.value : '';
      if (fallback) parts.push(`"${escapePageChromeCssString(fallback)}"`);
      continue;
    }
    if (Array.isArray(child.children)) {
      parts.push(
        ...compileStoryInlinesToCssExpr(child.children, includePageNumbers)
      );
    }
  }

  return parts;
};

const compileStoryToMarginBoxRule = (
  area: 'bottom' | 'top',
  nodes: readonly PageChromeNodeLike[] | undefined,
  includePageNumbers: boolean
): string => {
  if (!Array.isArray(nodes) || nodes.length === 0) return '';

  const blockExprs: string[] = [];
  for (const block of nodes) {
    if (!isRecord(block)) continue;
    const lineParts = compileStoryInlinesToCssExpr(
      Array.isArray(block.children)
        ? (block.children as readonly PageChromeNodeLike[])
        : undefined,
      includePageNumbers
    );
    if (lineParts.length > 0) {
      blockExprs.push(lineParts.join(' '));
    }
  }

  if (blockExprs.length === 0) return '';

  const contentExpr = blockExprs.join(' "\\A " ');
  const align = resolveStoryAlignment(nodes);
  const boxName = `@${area}-${align}`;
  const verticalRule =
    area === 'top'
      ? 'vertical-align: bottom; padding-bottom: 12px;'
      : 'vertical-align: top; padding-top: 12px;';

  return `${boxName} { content: ${contentExpr}; font-size: 9pt; color: #475569; white-space: pre-line; ${verticalRule} }`;
};

const clearMarginBoxes = (area: 'bottom' | 'top'): string =>
  `@${area}-left-corner { content: ""; } @${area}-left { content: ""; } @${area}-center { content: ""; } @${area}-right { content: ""; } @${area}-right-corner { content: ""; }`;

/**
 * Compiles live `@media print` `@page` rules with running headers, footers,
 * dynamic CSS `counter(page)` / `counter(pages)` page numbers, `differentFirstPage`,
 * `differentOddEven`, `startAt`, and `showOnFirstPage` for browser `window.print()`.
 */
export function compilePageChromeBrowserPrintCss(
  options: PageChromeBrowserPrintCssOptions = {}
): string {
  const settings = options.pageSettings ?? DEFAULT_PAGE_SETTINGS;
  const roots = options.roots ?? {};
  const m = normalizeCssMargins(settings.margins);
  const orientation =
    settings.orientation === 'landscape' ? 'landscape' : 'portrait';
  const cssNamedPresets = new Set([
    'a3',
    'a4',
    'a5',
    'b4',
    'b5',
    'legal',
    'letter',
  ]);
  const formatPageSize = (
    preset: string | undefined,
    orient: string,
    hasExplicitSize: boolean,
    metrics: ReturnType<typeof resolvePageMetrics>
  ) => {
    const safeOrient = orient === 'landscape' ? 'landscape' : 'portrait';
    return hasExplicitSize || !preset || !cssNamedPresets.has(preset)
      ? `${Math.round(metrics.pageWidth)}px ${Math.round(metrics.pageHeight)}px`
      : `${preset === 'a4' ? 'A4' : preset} ${safeOrient}`;
  };
  const sizeDecl = formatPageSize(
    settings.preset,
    orientation,
    Boolean(settings.size),
    resolvePageMetrics(settings)
  );

  const defaultHeaderKey = settings.headerRoots?.default;
  const defaultFooterKey = settings.footerRoots?.default;
  const defaultHeaderNodes =
    defaultHeaderKey && Object.hasOwn(roots, defaultHeaderKey)
      ? roots[defaultHeaderKey]
      : undefined;
  const defaultFooterNodes =
    defaultFooterKey && Object.hasOwn(roots, defaultFooterKey)
      ? roots[defaultFooterKey]
      : undefined;

  const section0Numbering = settings.sections?.[0]?.pageNumbering;
  const showOnFirstPage =
    section0Numbering?.showOnFirstPage ??
    settings.pageNumbering?.showOnFirstPage ??
    true;
  const startAt =
    section0Numbering?.startAt ?? settings.pageNumbering?.startAt ?? 1;
  const defaultHeaderBox = compileStoryToMarginBoxRule(
    'top',
    defaultHeaderNodes,
    true
  );
  const defaultFooterBox = compileStoryToMarginBoxRule(
    'bottom',
    defaultFooterNodes,
    true
  );

  const rules: string[] = [
    `@page { size: ${sizeDecl}; margin: ${m.top}px ${m.right}px ${m.bottom}px ${m.left}px; ${clearMarginBoxes('top')} ${clearMarginBoxes('bottom')}${
      defaultHeaderBox ? ` ${defaultHeaderBox}` : ''
    }${defaultFooterBox ? ` ${defaultFooterBox}` : ''} }`,
  ];
  if (settings.sections && settings.sections.length > 1) {
    let activePageName = 'editor-sec-0';
    for (let s = 0; s < settings.sections.length; s += 1) {
      const sec = settings.sections[s];
      if (!sec) continue;
      if (s > 0 && sec.breakType === 'continuous') {
        rules.push(
          `[data-editor-page-section="${s}"] { page: ${activePageName}; }`
        );
        continue;
      }
      const sm = normalizeCssMargins(sec.margins ?? settings.margins);
      const secOrient =
        (sec.orientation ?? orientation) === 'landscape'
          ? 'landscape'
          : 'portrait';
      const secSizeDecl = formatPageSize(
        sec.preset ?? settings.preset,
        secOrient,
        Boolean(sec.size ?? settings.size),
        resolveSectionPageMetrics(settings, sec)
      );
      activePageName = `editor-sec-${s}`;
      rules.push(
        `@page ${activePageName} { size: ${secSizeDecl}; margin: ${sm.top}px ${sm.right}px ${sm.bottom}px ${sm.left}px; }`,
        `[data-editor-page-section="${s}"] { page: ${activePageName}; }`
      );
    }
  }

  if (settings.differentFirstPage || !showOnFirstPage) {
    const firstHeaderKey = settings.differentFirstPage
      ? settings.headerRoots?.first
      : defaultHeaderKey;
    const firstFooterKey = settings.differentFirstPage
      ? settings.footerRoots?.first
      : defaultFooterKey;
    const firstHeaderNodes =
      firstHeaderKey && Object.hasOwn(roots, firstHeaderKey)
        ? roots[firstHeaderKey]
        : undefined;
    const firstFooterNodes =
      firstFooterKey && Object.hasOwn(roots, firstFooterKey)
        ? roots[firstFooterKey]
        : undefined;

    const firstHeaderBox = compileStoryToMarginBoxRule(
      'top',
      firstHeaderNodes,
      showOnFirstPage
    );
    const firstFooterBox = compileStoryToMarginBoxRule(
      'bottom',
      firstFooterNodes,
      showOnFirstPage
    );

    const firstDecls: string[] = [];
    if (defaultHeaderBox || firstHeaderBox) {
      firstDecls.push(clearMarginBoxes('top'));
      if (firstHeaderBox) firstDecls.push(firstHeaderBox);
    }
    if (defaultFooterBox || firstFooterBox) {
      firstDecls.push(clearMarginBoxes('bottom'));
      if (firstFooterBox) firstDecls.push(firstFooterBox);
    }

    if (firstDecls.length > 0) {
      rules.push(`@page :first { ${firstDecls.join(' ')} }`);
    }
  }

  if (settings.differentOddEven) {
    const evenHeaderKey = settings.headerRoots?.even;
    const evenFooterKey = settings.footerRoots?.even;
    const evenHeaderNodes =
      evenHeaderKey && Object.hasOwn(roots, evenHeaderKey)
        ? roots[evenHeaderKey]
        : undefined;
    const evenFooterNodes =
      evenFooterKey && Object.hasOwn(roots, evenFooterKey)
        ? roots[evenFooterKey]
        : undefined;

    const evenHeaderBox = compileStoryToMarginBoxRule(
      'top',
      evenHeaderNodes,
      true
    );
    const evenFooterBox = compileStoryToMarginBoxRule(
      'bottom',
      evenFooterNodes,
      true
    );
    const evenDecls: string[] = [];
    if (evenHeaderKey !== undefined) {
      evenDecls.push(clearMarginBoxes('top'));
      if (evenHeaderBox) evenDecls.push(evenHeaderBox);
    }
    if (evenFooterKey !== undefined) {
      evenDecls.push(clearMarginBoxes('bottom'));
      if (evenFooterBox) evenDecls.push(evenFooterBox);
    }
    if (evenDecls.length > 0) {
      rules.push(`@page :left { ${evenDecls.join(' ')} }`);
    }
  }

  const safeStartAt = Number.isFinite(startAt) ? Math.floor(startAt) : 1;
  const counterOffset = safeStartAt - 1;
  if (counterOffset !== 0) {
    rules.push(
      `body, [data-slot="page-chrome-content"], [data-slot="page-chrome-static"] { counter-reset: page ${counterOffset}; }`
    );
  }

  if (settings.sections && settings.sections.length > 1) {
    for (let s = 1; s < settings.sections.length; s += 1) {
      const secStartAt = settings.sections[s]?.pageNumbering?.startAt;
      if (secStartAt !== undefined && Number.isFinite(secStartAt)) {
        const secOffset = Math.floor(secStartAt) - 1;
        rules.push(
          `[data-editor-page-section="${s}"]:not([data-editor-page-section="${s}"] ~ [data-editor-page-section="${s}"]), [data-section-index="${s}"]:not([data-section-index="${s}"] ~ [data-section-index="${s}"]), [data-section-break-index="${s}"] { counter-reset: page ${secOffset}; }`
        );
      }
    }
  }

  return `@media print {\n${rules.map((rule) => `  ${rule}`).join('\n')}\n}`;
}
