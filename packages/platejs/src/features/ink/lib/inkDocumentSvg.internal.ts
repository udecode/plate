import type { Editor } from '../../../core';
import { ElementApi } from '../../../facade';
import type { InkCopy, InkMark, InkPassage } from './BaseInkPlugin';
import {
  type InkPassageExport,
  renderInkPassageExportFor,
  renderInkPassageSvgFor,
} from './inkSvg.internal';

/** Options for pure-JS static HTML ink export via `renderInkDocumentSvg`. */
export type InkDocumentSvgOptions = Readonly<{
  /** Include digitized (addressed) marks alongside active marks. Defaults to `false`. */
  includeDigitized?: boolean;
  /** Longest SVG dimension in CSS pixels per passage. Defaults to `2048`. */
  maxSide?: number;
}>;

type InkReader = Readonly<{
  copy: (id: string) => InkCopy | undefined;
  mark: (id: string) => InkMark | undefined;
  marks: () => readonly InkMark[];
  passages: (ids: readonly string[]) => readonly InkPassage[];
  shownMarks: () => readonly InkMark[];
}>;

const escapeAttr = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const escapeRegex = (value: string): string =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/**
 * Render every live ink passage in `editor` into one standalone HTML section of
 * inline SVGs with zero DOM dependencies, or `null` when no live marks exist.
 */
export function renderInkDocumentSvgFor(
  editor: Editor,
  ink: InkReader,
  options?: InkDocumentSvgOptions
): string | null {
  const sourceMarks = options?.includeDigitized
    ? ink.marks()
    : ink.shownMarks();

  if (sourceMarks.length === 0) return null;

  const passages = ink.passages(sourceMarks.map((mark) => mark.id));

  if (passages.length === 0) return null;

  const figures: string[] = [];

  for (const passage of passages) {
    const rendered = renderInkPassageSvgFor(
      editor,
      ink,
      passage,
      options?.maxSide === undefined ? undefined : { maxSide: options.maxSide }
    );

    if (!rendered) continue;
    figures.push(
      `<figure data-ink-block="${escapeAttr(passage.block)}" style="margin:12px 0;max-width:100%;overflow:auto;">${rendered.inkOnText}</figure>`
    );
  }

  if (figures.length === 0) return null;

  return `<section data-ink-export="true" aria-label="Ink annotations" style="margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px;">${figures.join('')}</section>`;
}

/**
 * Render pure-JS export artifacts (overlay SVG, standalone SVG, and passive PNG)
 * for every live ink passage in `editor`.
 */
export function renderInkDocumentPassagesFor(
  editor: Editor,
  ink: InkReader,
  options?: InkDocumentSvgOptions
): readonly InkPassageExport[] {
  const sourceMarks = options?.includeDigitized
    ? ink.marks()
    : ink.shownMarks();

  if (sourceMarks.length === 0) return [];

  const passages = ink.passages(sourceMarks.map((mark) => mark.id));

  if (passages.length === 0) return [];

  const out: InkPassageExport[] = [];

  for (const passage of passages) {
    const rendered = renderInkPassageExportFor(
      editor,
      ink,
      passage,
      options?.maxSide === undefined ? undefined : { maxSide: options.maxSide }
    );

    if (rendered) out.push(rendered);
  }

  return out;
}

const injectPositionRelative = (openTag: string): string => {
  const styleMatch = /\bstyle=(["'])([^"']*)\1/i.exec(openTag);

  if (styleMatch) {
    const existing = styleMatch[2];

    if (/\bposition\s*:/i.test(existing)) return openTag;
    const sep =
      existing.trim().endsWith(';') || existing.trim() === '' ? '' : ';';

    return openTag.replace(
      styleMatch[0],
      `style=${styleMatch[1]}${existing}${sep}position:relative;${styleMatch[1]}`
    );
  }

  return `${openTag.slice(0, -1)} style="position:relative;">`;
};

const findMatchingCloseIndex = (
  html: string,
  tagName: string,
  contentStart: number
): number => {
  const tagRe = new RegExp(
    `<(/?)${escapeRegex(tagName)}(?=[\\s/>])[^>]*>`,
    'gi'
  );

  tagRe.lastIndex = contentStart;
  let depth = 1;

  for (let match = tagRe.exec(html); match !== null; match = tagRe.exec(html)) {
    const full = match[0];

    if (match[1] === '/') {
      depth -= 1;
      if (depth === 0) return match.index;
    } else if (!full.endsWith('/>')) {
      depth += 1;
    }
  }

  return -1;
};

const injectOverlayForBlock = (
  html: string,
  selectors: readonly string[],
  overlayHtml: string
): { html: string; matched: boolean } => {
  for (const attr of selectors) {
    const openRe = new RegExp(
      `<([a-z][a-z0-9-]*)\\b[^>]*\\b${attr}[^>]*>`,
      'i'
    );
    const match = openRe.exec(html);

    if (!match) continue;
    const openTag = match[0];

    if (openTag.endsWith('/>')) continue;

    const tagName = match[1];
    const openEnd = match.index + openTag.length;
    const closeIdx = findMatchingCloseIndex(html, tagName, openEnd);

    if (closeIdx < 0) continue;

    const updatedOpen = injectPositionRelative(openTag);
    const nextHtml =
      html.slice(0, match.index) +
      updatedOpen +
      html.slice(openEnd, closeIdx) +
      overlayHtml +
      html.slice(closeIdx);

    return { html: nextHtml, matched: true };
  }

  return { html, matched: false };
};

/**
 * Overlay transparent ink SVGs directly onto matching rendered HTML blocks
 * (`data-editor-path`, `data-block-id`, or `id`), falling back to a standalone
 * `<section data-ink-export="true">` appendix only for blocks absent from `html`.
 */
export function overlayInkOnStaticHtmlFor(
  html: string,
  editor: Editor,
  ink: InkReader,
  options?: InkDocumentSvgOptions
): string {
  const passages = renderInkDocumentPassagesFor(editor, ink, options);

  if (passages.length === 0) return html;

  const pathByBlockId = new Map<string, string>();

  for (const [node, path] of editor.read.nodes.blocks({
    at: [],
    mode: 'lowest',
  })) {
    if (ElementApi.isElement(node) && typeof node.id === 'string') {
      pathByBlockId.set(node.id, path.join(','));
    }
  }

  let output = html;
  const fallbackFigures: string[] = [];

  for (const passage of passages) {
    const path = pathByBlockId.get(passage.block);
    const selectors: string[] = [];

    if (path !== undefined) {
      selectors.push(
        `data-editor-path=(?:"${escapeRegex(escapeAttr(path))}"|'${escapeRegex(escapeAttr(path))}')`
      );
    }
    const escapedId = escapeRegex(escapeAttr(passage.block));

    selectors.push(
      `data-block-id=(?:"${escapedId}"|'${escapedId}')`,
      `id=(?:"${escapedId}"|'${escapedId}')`
    );

    const overlayHost = `<span data-ink-overlay-host="true" aria-hidden="true" style="position:absolute;inset:0;pointer-events:none;overflow:visible;">${passage.inkOverlay}</span>`;
    const injected = injectOverlayForBlock(output, selectors, overlayHost);

    if (injected.matched) {
      output = injected.html;
    } else {
      fallbackFigures.push(
        `<figure data-ink-block="${escapeAttr(passage.block)}" style="margin:12px 0;max-width:100%;overflow:auto;">${passage.inkOnText}</figure>`
      );
    }
  }

  if (fallbackFigures.length > 0) {
    output = `${output}<section data-ink-export="true" aria-label="Ink annotations" style="margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px;">${fallbackFigures.join('')}</section>`;
  }

  return output;
}
