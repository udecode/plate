import type { Editor } from '../../../core';
import type { InkCopy, InkMark, InkPassage } from './BaseInkPlugin';
import { renderInkPassageSvgFor } from './inkSvg.internal';

/** Options for pure-JS static HTML ink export via `renderInkDocumentSvg`. */
export type InkDocumentSvgOptions = Readonly<{
  /** Include digitized (addressed) marks alongside active marks. Defaults to `false`. */
  includeDigitized?: boolean;
  /** Longest SVG dimension in CSS pixels per passage. Defaults to `2048`. */
  maxSide?: number;
}>;

const escapeAttr = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/**
 * Render every live ink passage in `editor` into one standalone HTML section of
 * inline SVGs with zero DOM dependencies, or `null` when no live marks exist.
 */
export function renderInkDocumentSvgFor(
  editor: Editor,
  ink: Readonly<{
    copy: (id: string) => InkCopy | undefined;
    mark: (id: string) => InkMark | undefined;
    marks: () => readonly InkMark[];
    passages: (ids: readonly string[]) => readonly InkPassage[];
    shownMarks: () => readonly InkMark[];
  }>,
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
