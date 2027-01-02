import {
  contributionFacet,
  definePlugin,
  type Editor,
  type EditorState,
  isElementNode,
  type NodeJSON,
  provide,
} from '../../core';
import type { ProjectedDocument } from '../../core/projection';
import { InkPlugin } from '../index';
import { projectInk } from '../lib/inkProjection.internal';
import { inkMarks, inkShownMarks } from '../lib/inkStore.internal';
import { isTextBlock, isVoidBlock } from '../lib/inkText.internal';
import type {
  InkDocumentSvgOptions,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgOptions,
  InkStaticHtmlOptions,
} from '../types';
import { rasterizeInk } from './inkPng.internal';
import {
  drawPassage,
  drawPassageOn,
  escapeXml,
  type InkDrawing,
  readPassageSpans,
} from './inkSvg.internal';

/** One block's ink as an image for a document format that has no SVG. */
export type InkPassageExport = Readonly<{
  block: string;
  height: number;
  pngBytes: Uint8Array;
  root?: string;
  width: number;
}>;
type DrawOptions = InkStaticHtmlOptions &
  Readonly<{
    projection?: ProjectedDocument;
    /** The roots that an export writes. Ink on the words of another root is left out. */
    roots?: ReadonlySet<string>;
  }>;
type BlockDrawing = Readonly<{
  block: string;
  drawing: InkDrawing;
  root: string;
}>;
type Drawn = Readonly<{
  drawings: readonly BlockDrawing[];
  /** Ink whose words are not in the projection, as it is in the editor. */
  rest: readonly BlockDrawing[];
  state: EditorState;
}>;
const drawDocument = (
  editor: Editor,
  {
    includeDigitized = false,
    maxSide,
    projection,
    root,
    roots = root === undefined ? undefined : new Set([root]),
  }: DrawOptions = {}
): Drawn => {
  const shown = (includeDigitized ? inkMarks : inkShownMarks)(editor);
  const ids = shown.map(({ id }) => id);
  const drawn = new Set<string>();
  const drawIn = (state: EditorState): readonly BlockDrawing[] => {
    const spans = readPassageSpans(state, ids).filter(
      ({ at }) => roots?.has(at.root ?? 'main') ?? true
    );
    return spans.flatMap((span) => {
      // Ink on more than one block goes with the first, so that it is there once.
      const marks = span.marks.filter(({ mark }) => !drawn.has(mark.id));
      const drawing = drawPassage(state, { ...span, marks }, { maxSide }, true);
      for (const { mark } of drawing?.marks ?? []) drawn.add(mark.id);
      return drawing
        ? [{ block: span.copy.block, drawing, root: span.at.root ?? 'main' }]
        : [];
    });
  };
  const { state } = editor;
  if (!projection || ids.length === 0) {
    return { drawings: drawIn(state), rest: [], state };
  }
  const projected = projectInk(editor, projection);
  const drawings = drawIn(projected);
  // Without `fromBase`, nothing says if missing words were deleted or only moved.
  const rest = projection.fromBase ? [] : drawIn(state);
  return { drawings, rest, state: projected };
};
const sectionOf = (drawings: readonly BlockDrawing[]): string | null => {
  const figures = drawings.map(
    ({ block, drawing }) =>
      `<figure data-ink-block="${escapeXml(block)}">${drawing.inline}</figure>`
  );
  return figures.length === 0
    ? null
    : `<section data-ink-export="true" aria-label="Ink annotations" style="margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px;background:#fff">${figures.join('')}</section>`;
};

/** The path of each block of a root with an id, as static HTML writes it. */
const pathsOf = (
  { doc, schema }: EditorState,
  root = 'main'
): ReadonlyMap<string, string> => {
  const paths = new Map<string, string>();
  const walk = (nodes: readonly NodeJSON[], parent: string) => {
    for (const [i, node] of nodes.entries()) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string') paths.set(node.id, parent + i);
      if (!isTextBlock(schema, node) && !isVoidBlock(schema, node)) {
        walk(node.children, `${parent}${i},`);
      }
    }
  };
  const { children, roots = {} } = doc.toJSON();
  const shown = Object.hasOwn(roots, root) ? roots[root] : [];
  walk(root === 'main' ? children : shown, '');
  return paths;
};

/** Puts HTML at the end of the first element that has an attribute with this value. */
const appendInto = (
  html: string,
  name: string,
  value: string,
  inside: string
): string | null => {
  const wanted = escapeXml(value).replaceAll(
    /[.*+?^${}()|[\]\\]/g,
    String.raw`\$&`
  );
  const open = new RegExp(
    `<([a-z][a-z0-9-]*)\\b[^>]*\\s${name}=["']${wanted}["'][^>]*>`,
    'i'
  ).exec(html);
  if (!open || open[0].endsWith('/>')) return null;
  const [tag, element] = open;
  const start = open.index + tag.length;
  const tags = new RegExp(`<(/?)${element}(?=[\\s/>])[^>]*>`, 'gi');
  let depth = 1;
  for (const { 0: next, 1: slash, index } of html.slice(start).matchAll(tags)) {
    if (slash) depth -= 1;
    else if (!next.endsWith('/>')) depth += 1;
    if (depth > 0) continue;
    const [all, quote, css = ''] = /\sstyle=(["'])(.*?)\1/i.exec(tag) ?? [];
    const placed = all
      ? tag.replace(
          all,
          () => ` style=${quote}position:relative;${css}${quote}`
        )
      : `${tag.slice(0, -1)} style="position:relative">`;
    return (
      html.slice(0, open.index) +
      (/\bposition\s*:/i.test(css) ? tag : placed) +
      html.slice(start, start + index) +
      inside +
      html.slice(start + index)
    );
  }
  return null;
};

/** Renders one passage of ink with its text as standalone SVG, without a DOM. Returns `null` when its marks are gone. */
export const renderInkPassageSvg = (
  editor: Editor,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null => drawPassageOn(editor.state, passage, options);

/** Renders the document's ink as one HTML section of SVG figures, or `null` without ink. */
export const renderInkDocumentSvg = (
  editor: Editor,
  options?: InkDocumentSvgOptions
): string | null => sectionOf(drawDocument(editor, options).drawings);

const drawPngs = (
  editor: Editor,
  options?: DrawOptions
): readonly InkPassageExport[] => {
  const { drawings, rest } = drawDocument(editor, options);
  return [...drawings, ...rest].map(({ block, drawing, root }) => ({
    block,
    root,
    ...rasterizeInk(drawing.marks, drawing.bounds),
  }));
};

/** Renders each block's ink as a PNG on white, without a DOM or a canvas. */
export const renderInkDocumentPngs = (
  editor: Editor,
  options?: InkDocumentSvgOptions
): readonly InkPassageExport[] => drawPngs(editor, options);

const overlayInk = (
  editor: Editor,
  html: string,
  options: DrawOptions = {}
): string => {
  const { drawings, rest, state } = drawDocument(editor, options);
  const paths = pathsOf(state, options.root);
  let output = html;
  const left = drawings.filter(({ block, drawing: { overlay } }) => {
    const inside = `<span data-ink-overlay-host="true" aria-hidden="true" style="position:absolute;inset:0;pointer-events:none;overflow:visible">${overlay}</span>`;
    const path = paths.get(block);
    const next =
      (path && appendInto(output, 'data-editor-path', path, inside)) ||
      (appendInto(output, 'data-editor-node-key', block, inside) ??
        appendInto(output, 'data-block-id', block, inside) ??
        appendInto(output, 'id', block, inside));
    output = next ?? output;
    return next === null;
  });
  return output + (sectionOf([...left, ...rest]) ?? '');
};

/** Lays the document's ink over its blocks in static HTML of this document. Ink on blocks that are not there goes in a section at the end. */
export const overlayInkOnStaticHtml = (
  editor: Editor,
  html: string,
  options?: InkStaticHtmlOptions
): string => overlayInk(editor, html, options);

/** Puts ink in the static HTML and DOCX exports of an editor, on the document that each of them shows. */
export const InkExportPlugin = definePlugin({
  build: () => [
    provide(contributionFacet, {
      id: 'ink.overlayStaticHtml',
      value: overlayInk,
    }),
    provide(contributionFacet, {
      id: 'ink.documentPassagesExport',
      value: drawPngs,
    }),
  ],
  key: 'ink-export',
  requires: [InkPlugin],
});
