import {
  type CompiledSchema,
  isElementNode,
  isTextNode,
  rangeEnd,
  rangeStart,
  nodesBlocks,
} from '../../../core';
import {
  type Editor,
  isRelativeAnchorOffset,
  type Descendant,
  type Path,
  readShownElementById,
  relocateTextQuoteAnchor,
  type TextQuoteAnchor,
} from '../headlessCompat.internal';
import type { InkCopy, InkLine, InkMark, InkPassage } from '../types';
import { matchMarkBlock } from './inkAnchor.internal';
import { inkBrushOutlinePath } from './inkBrushStyle.internal';
import {
  INK_VOID,
  type InkBox,
  type InkLiveBlock,
  inkHolds,
  inkText,
  lineOf,
  lineStart,
  pointOffsetInBlock,
} from './inkMatch.internal';
import {
  computePassageCrop,
  computeStrokeSampleBounds,
  formatVoidMeta,
  INK_AUTHORED_COLORS,
  INK_CROP_PADDING,
  INK_PRIOR_OPACITY,
  INK_TEXT_COLOR,
  INK_VOID_PILL_COLOR,
  INK_VOID_TEXT_COLOR,
  type InkBounds4,
  type InkPassageReader,
  type PreparedPassageMark,
  parseRgb,
  preparePassageMarks,
  resolvePassageMarks,
  resolvePassageScale,
  voidLabelOf,
} from './inkPassageScene.internal';
import { rasterizeInkStrokesToPng } from './inkPng.internal';

const DEFAULT_MAX_SIDE = 2048;
const DEFAULT_LINE_HEIGHT = 22;
const DEFAULT_CHAR_WIDTH_RATIO = 0.52;
const DEFAULT_MEASURE_CHARS = 72;
const QUOTE_CONTEXT_CHARS = 32;

/** One authored suggestion highlight span inside a passage's live text. */
type InkPassageSvgSuggestion = Readonly<{
  /** Exclusive character offset in the block's `inkText`. */
  end: number;
  /** Whether the span represents a pending deletion or insertion. */
  kind: 'delete' | 'insert';
  /** Inclusive character offset in the block's `inkText`. */
  start: number;
}>;

/** Measured line-box geometry for one visual line (compatible with `LineBox`). */
type InkPassageSvgLineBox = Readonly<{
  endOffset: number;
  relativeRect: InkBox | null;
  startOffset: number;
  viewportRect: InkBox;
}>;

/** Measured block layout (compatible with `LineBoxAnchors`). */
type InkPassageSvgBlockLayout = Readonly<{
  blockGeometry?: Readonly<{
    relativeRect: InkBox | null;
    viewportRect: InkBox;
  }>;
  lines: readonly InkPassageSvgLineBox[];
  text?: string;
}>;

/** Options for pure-JS headless SVG rendering of an `InkPassage`. */
export type InkPassageSvgOptions = Readonly<{
  /**
   * Measured line-box geometry keyed by block id (accepts `measureLineBoxAnchors`
   * / `useLineBoxAnchors` snapshots directly) so strokes and text follow real
   * reflowed line geometry across container widths and font sizes.
   */
  lineBoxes?: Readonly<Record<string, InkPassageSvgBlockLayout>>;
  /** Longest output SVG dimension in CSS pixels. Defaults to `2048`. */
  maxSide?: number;
  /** Mark ids rendered faded (`0.4` opacity) beneath fresh marks as prior-round context. */
  priorMarkIds?: readonly string[];
  /** Pending authored suggestion spans painted onto `inkOnText`. */
  suggestions?: readonly InkPassageSvgSuggestion[];
}>;

/** Options for pure-JS static HTML ink export via `renderInkDocumentSvg`. */
export type InkDocumentSvgOptions = Readonly<{
  /** Include digitized (addressed) marks alongside active marks. Defaults to `false`. */
  includeDigitized?: boolean;
  /** Longest SVG dimension in CSS pixels per passage. Defaults to `2048`. */
  maxSide?: number;
}>;

/** Pure-JS zero-DOM SVG renders and metadata for one `InkPassage`. */
export type InkPassageSvg = Readonly<{
  /** Mark id -> `[left, top, right, bottom]` bounding box in SVG coordinates. */
  boxes: Readonly<Record<string, readonly [number, number, number, number]>>;
  /** Standalone SVG containing only the ink marks on a white background. */
  inkAlone: string;
  /** Standalone SVG containing the passage text, void pills, optional suggestion highlights, and ink marks. */
  inkOnText: string;
  /** Block character offset -> inline void label. */
  voids: Readonly<Record<number, string>>;
}>;

/** Pure-JS export artifacts for one `InkPassage`, including block overlay SVG and passive PNG bytes. */
export type InkPassageExport = InkPassageSvg &
  Readonly<{
    block: string;
    height: number;
    inkOverlay: string;
    pngBytes: Uint8Array;
    width: number;
  }>;

type InkDocumentReader = InkPassageReader &
  Readonly<{
    marks: () => readonly InkMark[];
    passages: (ids: readonly string[]) => readonly InkPassage[];
    shownMarks: () => readonly InkMark[];
  }>;

const escapeXml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const escapeRegex = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

const round2 = (value: number) => Math.round(value * 100) / 100;

const collectInlineVoidLabels = (
  schema: CompiledSchema,
  block: Descendant
): ReadonlyMap<number, string> => {
  const labels = new Map<number, string>();
  let offset = 0;

  const walk = (node: Descendant) => {
    if (isTextNode(node)) {
      offset += node.text.length;
    } else if (isElementNode(node)) {
      if (schema.isInline(node) && schema.isVoid(node)) {
        labels.set(offset, voidLabelOf(node));
        offset += 1;
      } else {
        for (const child of node.children) walk(child);
      }
    }
  };

  if (isElementNode(block)) {
    for (const child of block.children) walk(child);
  }

  return labels;
};

const measuredLinesOf = (
  layout: InkPassageSvgBlockLayout | undefined,
  text: string
): Readonly<{ lines: readonly InkLine[]; width: number }> | null => {
  if (!layout || layout.lines.length === 0) return null;
  if (layout.text !== undefined && layout.text !== text) return null;

  const useRel =
    (layout.blockGeometry === undefined ||
      layout.blockGeometry.relativeRect !== null) &&
    layout.lines.every((l) => l.relativeRect !== null);
  const pick = (b: { relativeRect: InkBox | null; viewportRect: InkBox }) =>
    useRel ? (b.relativeRect ?? b.viewportRect) : b.viewportRect;
  const blockRect = layout.blockGeometry
    ? pick(layout.blockGeometry)
    : undefined;
  const rects = layout.lines.map(pick);
  const originLeft = blockRect?.left ?? Math.min(...rects.map((r) => r.left));
  const originTop = blockRect?.top ?? Math.min(...rects.map((r) => r.top));
  let maxRight = blockRect?.width ?? 0;

  const lines = layout.lines.map((source, i): InkLine => {
    const r = rects[i];
    const left = r.left - originLeft;
    const width = Math.max(0, r.width);

    if (left + width > maxRight) maxRight = left + width;

    return {
      end: Math.max(0, Math.min(text.length, source.endOffset)),
      height: Math.max(1, r.height),
      left,
      top: r.top - originTop,
      width,
    };
  });

  return { lines, width: Math.max(1, maxRight) };
};

const deriveBlockMetrics = (
  copy: InkCopy | undefined,
  marks: readonly InkMark[],
  text: string
) => {
  let chars = 0;
  let widthSum = 0;
  let maxRunRight = 0;
  let lineHeight = DEFAULT_LINE_HEIGHT;

  if (copy && copy.lines.length > 0) {
    let heightSum = 0;

    for (let i = 0; i < copy.lines.length; i += 1) {
      const line = copy.lines[i];

      chars += Math.max(0, line.end - lineStart(copy.lines, i));
      widthSum += line.width;
      heightSum += line.height;
    }
    if (heightSum > 0) lineHeight = Math.max(14, heightSum / copy.lines.length);
  } else if (copy) {
    if (copy.height > 0 && copy.height <= 96) {
      lineHeight = Math.max(14, copy.height);
    }
    for (const mark of marks) {
      for (const block of mark.blocks) {
        if (block.copy !== copy.id) continue;
        for (const run of block.runs) {
          if (run.end > run.start && run.width > 0) {
            chars += run.end - run.start;
            widthSum += run.width;
          }
          if (run.left + run.width > maxRunRight) {
            maxRunRight = run.left + run.width;
          }
        }
      }
    }
  }

  const charWidth = Math.max(
    4,
    Math.min(
      28,
      chars > 0 && widthSum > 0
        ? widthSum / chars
        : lineHeight * DEFAULT_CHAR_WIDTH_RATIO
    )
  );
  const width =
    copy && copy.width > 0
      ? Math.max(120, copy.width)
      : Math.max(
          120,
          maxRunRight,
          Math.min(
            Math.round(charWidth * DEFAULT_MEASURE_CHARS),
            Math.ceil(Math.max(1, text.length) * charWidth)
          )
        );

  return { charWidth, lineHeight, width };
};

const savedCopyGeometryHolds = (
  savedCopy: InkCopy,
  marks: readonly InkMark[]
): boolean => {
  const { lines } = savedCopy;

  if (lines.length === 0 || lines.at(-1)?.end !== savedCopy.text.length) {
    return false;
  }
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];

    if (
      l.height <= 0 ||
      l.end < 0 ||
      l.end > savedCopy.text.length ||
      (i > 0 && (l.top < lines[i - 1].top || l.end < lines[i - 1].end))
    ) {
      return false;
    }
  }
  for (const mark of marks) {
    for (const block of mark.blocks) {
      if (block.copy !== savedCopy.id) continue;
      for (const run of block.runs) {
        if (run.end <= run.start) continue;
        const line = lines[lineOf(lines, run.start)];

        if (
          !line ||
          line.width <= 0 ||
          run.left < line.left - 4 ||
          run.left + run.width > line.left + line.width + 4
        ) {
          return false;
        }
      }
    }
  }

  return true;
};

const synthesizeLines = (
  text: string,
  metrics: Readonly<{ charWidth: number; lineHeight: number; width: number }>
): readonly InkLine[] => {
  if (text.length === 0) return [];
  const maxChars = Math.max(8, Math.floor(metrics.width / metrics.charWidth));
  const lines: InkLine[] = [];

  for (
    let cursor = 0, top = 0;
    cursor < text.length;
    top += metrics.lineHeight
  ) {
    let end = Math.min(text.length, cursor + maxChars);

    if (end < text.length) {
      const spaceAt = text.lastIndexOf(' ', end);

      if (spaceAt > cursor) end = spaceAt + 1;
    }
    lines.push({
      end,
      height: metrics.lineHeight,
      left: 0,
      top,
      width: Math.min(
        metrics.width,
        Math.max(metrics.charWidth, (end - cursor) * metrics.charWidth)
      ),
    });
    cursor = end;
  }

  return lines;
};

const resolveHeadlessBlock = ({
  direction,
  editor,
  layout,
  marks,
  node,
  originLeft = 0,
  originTop = 0,
  savedCopy,
  sibling = false,
}: Readonly<{
  direction: 'ltr' | 'rtl';
  editor: Editor;
  layout?: InkPassageSvgBlockLayout;
  marks: readonly InkMark[];
  node: Descendant;
  originLeft?: number;
  originTop?: number;
  savedCopy?: InkCopy;
  sibling?: boolean;
}>): Readonly<{
  allExactSingleCopy: boolean;
  isVoidBlock: boolean;
  lines: readonly InkLine[];
  live: InkLiveBlock;
  now: ReturnType<typeof inkText>;
}> | null => {
  const now = inkText(editor.state.schema, node);
  const isVoidBlock =
    savedCopy !== undefined &&
    savedCopy.lines.length === 0 &&
    isElementNode(node) &&
    (editor.state.schema.isVoid(node) ||
      Boolean(
        (
          editor.state.schema as { isObject?: (n: unknown) => boolean }
        ).isObject?.(node)
      ));

  if (isVoidBlock) {
    return {
      allExactSingleCopy: false,
      isVoidBlock: true,
      lines: [],
      live: {
        box: {
          height: Math.max(1, savedCopy.height),
          left: originLeft,
          top: originTop,
          width: Math.max(1, savedCopy.width),
        },
        line: () => undefined,
        measure: () => undefined,
        text: '',
      },
      now,
    };
  }

  const measured = measuredLinesOf(layout, now.text);
  const savedLinesHold =
    !measured &&
    savedCopy !== undefined &&
    savedCopy.lines.length > 0 &&
    inkHolds(savedCopy, now) &&
    savedCopyGeometryHolds(savedCopy, marks);
  const allExactSingleCopy =
    savedLinesHold &&
    marks.every((m) => m.blocks.every((b) => b.copy === savedCopy.id));
  const metrics = deriveBlockMetrics(savedCopy, marks, now.text);
  const lines = measured
    ? measured.lines
    : savedCopy && (sibling ? savedLinesHold : allExactSingleCopy)
      ? savedCopy.lines
      : synthesizeLines(now.text, metrics);

  if (lines.length === 0) return null;

  const width = measured ? measured.width : metrics.width;
  const lastLine = lines.at(-1);
  const live: InkLiveBlock = {
    box: {
      height: lastLine ? lastLine.top + lastLine.height : DEFAULT_LINE_HEIGHT,
      left: originLeft,
      top: originTop,
      width,
    },
    line: (offset) =>
      lines[lineOf(lines, Math.max(0, Math.min(now.text.length, offset)))],
    measure: (start, end) => {
      const s = Math.max(0, Math.min(now.text.length, start));
      const e = Math.max(s, Math.min(now.text.length, end));
      const idx = lineOf(lines, s);
      const line = lines[idx];

      if (!line) return undefined;
      const lStart = lineStart(lines, idx);
      const charW = line.width / Math.max(1, line.end - lStart);
      const cEnd = Math.min(line.end, e);

      return {
        height: line.height,
        left:
          direction === 'rtl'
            ? line.left + line.width - (cEnd - lStart) * charW
            : line.left + (s - lStart) * charW,
        top: line.top,
        width: Math.max(charW * 0.5, (cEnd - s) * charW),
      };
    },
    text: now.text,
    voids: now.voids,
  };

  return { allExactSingleCopy, isVoidBlock: false, lines, live, now };
};

const relocateMarkViaTextQuote = (
  editor: Editor,
  holder: Readonly<{ node: Descendant; path: Path }>,
  savedCopy: InkCopy,
  mark: InkMark,
  live: InkLiveBlock
): Readonly<{ dx: number; dy: number }> | null => {
  const blockEntry = mark.blocks[0];

  if (
    mark.margin ||
    !blockEntry ||
    blockEntry.runs.length === 0 ||
    matchMarkBlock(savedCopy, blockEntry, live).kind !== 'changed'
  ) {
    return null;
  }

  let copyStart = Number.POSITIVE_INFINITY;
  let copyEnd = Number.NEGATIVE_INFINITY;
  let savedRunLeft = Number.POSITIVE_INFINITY;

  for (const run of blockEntry.runs) {
    if (
      run.start < copyStart ||
      (run.start === copyStart && run.left < savedRunLeft)
    ) {
      copyStart = run.start;
      savedRunLeft = run.left;
    }
    if (run.end > copyEnd) copyEnd = run.end;
  }
  if (!Number.isFinite(copyStart) || copyEnd <= copyStart) return null;

  const exact = savedCopy.text.slice(copyStart, copyEnd);

  if (exact.trim().length < 2) return null;

  const prefix = savedCopy.text.slice(
    Math.max(0, copyStart - QUOTE_CONTEXT_CHARS),
    copyStart
  );
  const suffix = savedCopy.text.slice(
    copyEnd,
    Math.min(savedCopy.text.length, copyEnd + QUOTE_CONTEXT_CHARS)
  );
  const textAnchor: TextQuoteAnchor = {
    hint: {
      end: { elementId: savedCopy.block, offset: copyEnd },
      start: { elementId: savedCopy.block, offset: copyStart },
    },
    quote: {
      exact,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    },
  };
  const relocated = relocateTextQuoteAnchor(editor, textAnchor);

  if (relocated.status === 'orphaned') return null;

  const startOffset = pointOffsetInBlock(
    editor.state.schema,
    holder.node,
    holder.path,
    rangeStart(relocated.range)
  );
  const endOffset = pointOffsetInBlock(
    editor.state.schema,
    holder.node,
    holder.path,
    rangeEnd(relocated.range)
  );
  const firstSample = mark.samples[0];

  if (
    startOffset === null ||
    endOffset === null ||
    endOffset <= startOffset ||
    !firstSample
  ) {
    return null;
  }

  const liveBox = live.measure(startOffset, endOffset);

  if (!liveBox) return null;

  const savedLine =
    savedCopy.lines.length > 0
      ? savedCopy.lines[lineOf(savedCopy.lines, copyStart)]
      : undefined;
  const relativeOffset = {
    dx: firstSample[0] - (blockEntry.left + savedRunLeft),
    dy: firstSample[1] - (blockEntry.top + (savedLine?.top ?? 0)),
    textAnchor,
  };

  if (!isRelativeAnchorOffset(relativeOffset)) return null;

  return {
    dx: live.box.left + liveBox.left + relativeOffset.dx - firstSample[0],
    dy: live.box.top + liveBox.top + relativeOffset.dy - firstSample[1],
  };
};

const renderTextLineSvg = (
  lineText: string,
  lineStartOffset: number,
  line: InkLine,
  voidLabels: ReadonlyMap<number, string>,
  suggestions: readonly InkPassageSvgSuggestion[]
): string => {
  if (lineText.length === 0) return '';

  const charW = line.width / Math.max(1, lineText.length);
  const fontSize = Math.max(10, Math.min(20, Math.round(line.height * 0.72)));
  const baseline = round2(line.top + line.height * 0.78);
  const parts: string[] = [];

  const suggestionAt = (offset: number): 'delete' | 'insert' | null => {
    let hasInsert = false;

    for (const s of suggestions) {
      if (offset >= s.start && offset < s.end) {
        if (s.kind === 'delete') return 'delete';
        hasInsert = true;
      }
    }

    return hasInsert ? 'insert' : null;
  };
  const kindAt = (offset: number, ch: string) =>
    ch === INK_VOID ? ('void' as const) : (suggestionAt(offset) ?? 'plain');
  const decor = (kind: 'delete' | 'insert' | null, x: number, w: number) => {
    if (!kind) return '';
    const y = round2(line.top + line.height * (kind === 'delete' ? 0.54 : 0.9));

    return `<line x1="${x}" y1="${y}" x2="${round2(x + w)}" y2="${y}" stroke="${INK_AUTHORED_COLORS[kind].text}" stroke-width="1.25" />`;
  };

  for (let cursor = 0; cursor < lineText.length;) {
    const absOffset = lineStartOffset + cursor;
    const segKind = kindAt(absOffset, lineText[cursor]);
    let end = cursor + 1;

    if (segKind !== 'void') {
      while (
        end < lineText.length &&
        kindAt(lineStartOffset + end, lineText[end]) === segKind
      ) {
        end += 1;
      }
    }

    const x = round2(line.left + cursor * charW);
    const w = round2(Math.max(charW * 0.6, (end - cursor) * charW));

    if (segKind === 'void') {
      const label = voidLabels.get(absOffset) ?? 'item';
      const pillW = round2(Math.max(w, label.length * fontSize * 0.58 + 10));
      const suggestion = suggestionAt(absOffset);
      const colors = suggestion ? INK_AUTHORED_COLORS[suggestion] : null;

      parts.push(
        `<rect x="${x}" y="${round2(line.top + 2)}" width="${pillW}" height="${round2(line.height - 4)}" rx="4" fill="${colors?.bg ?? INK_VOID_PILL_COLOR}" />` +
          `<text x="${round2(x + 5)}" y="${baseline}" font-family="system-ui, sans-serif" font-size="${round2(fontSize * 0.85)}" fill="${colors?.text ?? INK_VOID_TEXT_COLOR}">${escapeXml(label)}</text>${decor(suggestion, x, pillW)}`
      );
    } else {
      const colors = segKind === 'plain' ? null : INK_AUTHORED_COLORS[segKind];
      const bgRect = colors
        ? `<rect x="${x}" y="${round2(line.top + 1)}" width="${w}" height="${round2(line.height - 2)}" rx="2" fill="${colors.bg}" />`
        : '';

      parts.push(
        `${bgRect}<text x="${x}" y="${baseline}" font-family="system-ui, sans-serif" font-size="${fontSize}" fill="${colors?.text ?? INK_TEXT_COLOR}" xml:space="preserve">${escapeXml(lineText.slice(cursor, end))}</text>${decor(segKind === 'plain' ? null : segKind, x, w)}`
      );
    }
    cursor = end;
  }

  return parts.join('');
};

type PreparedHeadlessPassage = Readonly<{
  block: string;
  boxes: Record<string, readonly [number, number, number, number]>;
  cropLeft: number;
  cropTop: number;
  cssHeight: number;
  cssWidth: number;
  inkAlone: string;
  inkOnText: string;
  inkOverlay: string;
  preparedMarks: readonly PreparedPassageMark[];
  voids: Record<number, string>;
}>;

function prepareHeadlessPassage(
  editor: Editor,
  ink: InkPassageReader,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): PreparedHeadlessPassage | null {
  const holder = readShownElementById(editor, passage.block);
  const resolvedMarks = holder
    ? resolvePassageMarks(passage.marks, ink, passage.block)
    : [];

  if (!holder || resolvedMarks.length === 0) return null;

  const savedCopy = ink.copy(passage.copy);
  const marksOnly = resolvedMarks.map((item) => item.mark);
  const primary = resolveHeadlessBlock({
    direction: marksOnly.some((m) => m.direction === 'rtl') ? 'rtl' : 'ltr',
    editor,
    layout: options?.lineBoxes?.[passage.block],
    marks: marksOnly,
    node: holder.node,
    savedCopy,
  });

  if (!primary) return null;

  const { allExactSingleCopy, isVoidBlock, lines, live, now } = primary;
  const voidLabels = collectInlineVoidLabels(editor.state.schema, holder.node);
  const passageEnd = passage.start + passage.text.length;
  const visibleLines: Array<{ line: InkLine; start: number }> = [];
  let [minX, minY, maxX, maxY] = [
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  const expand = (l: number, t: number, r: number, b: number) => {
    if (l < minX) minX = l;
    if (t < minY) minY = t;
    if (r > maxX) maxX = r;
    if (b > maxY) maxY = b;
  };

  if (isVoidBlock && savedCopy) {
    expand(0, 0, Math.max(1, savedCopy.width), Math.max(1, savedCopy.height));
  }
  for (let i = 0; i < lines.length; i += 1) {
    const start = lineStart(lines, i);
    const line = lines[i];

    if (line.end <= passage.start || start >= passageEnd) continue;
    visibleLines.push({ line, start });
    expand(line.left, line.top, line.left + line.width, line.top + line.height);
  }

  const primaryGeom = options?.lineBoxes?.[passage.block]?.blockGeometry;
  const primaryRect = primaryGeom?.relativeRect ?? primaryGeom?.viewportRect;

  const { marks: preparedMarks } = preparePassageMarks({
    blockId: passage.block,
    fastPath: allExactSingleCopy,
    marks: resolvedMarks,
    primaryLive: live,
    priorMarkIds: new Set(options?.priorMarkIds),
    relocateMark: (singleCopy, mark) =>
      relocateMarkViaTextQuote(editor, holder, singleCopy, mark, live),
    resolveSiblingLive: (c, mark, copyIndex, primaryIndex) => {
      const siblingHolder = readShownElementById(editor, c.block);

      if (!siblingHolder) return undefined;
      const blockEntry =
        primaryIndex !== -1 ? mark.blocks[primaryIndex] : undefined;
      const sibEntry = mark.blocks[copyIndex];
      const sibGeom = options?.lineBoxes?.[c.block]?.blockGeometry;
      const sibRect = sibGeom?.relativeRect ?? sibGeom?.viewportRect;

      return resolveHeadlessBlock({
        direction: mark.direction,
        editor,
        layout: options?.lineBoxes?.[c.block],
        marks: [mark],
        node: siblingHolder.node,
        originLeft:
          primaryRect && sibRect
            ? sibRect.left - primaryRect.left
            : sibEntry && blockEntry
              ? sibEntry.left - blockEntry.left
              : 0,
        originTop:
          primaryRect && sibRect
            ? sibRect.top - primaryRect.top
            : sibEntry && blockEntry
              ? sibEntry.top - blockEntry.top
              : 0,
        savedCopy: c,
        sibling: true,
      })?.live;
    },
  });

  const renderedStrokes: Array<
    Readonly<{
      box: InkBounds4;
      item: PreparedPassageMark;
      paths: readonly string[];
    }>
  > = [];

  for (const item of preparedMarks) {
    const strokes = item.strokes ?? [item.mark.samples];
    const paths = strokes.flatMap((s) => {
      if (s.length === 0) return [];
      const d = inkBrushOutlinePath(s, item.mark.brush, {
        dx: item.dx,
        dy: item.dy,
        last: true,
      });

      return d ? [d] : [];
    });
    const box =
      paths.length > 0
        ? computeStrokeSampleBounds(strokes, item.mark.brush, item.dx, item.dy)
        : null;

    if (box) renderedStrokes.push({ box, item, paths });
  }

  const crop =
    renderedStrokes.length > 0
      ? computePassageCrop(
          [minX, minY, maxX, maxY],
          renderedStrokes.map((s) => s.box),
          INK_CROP_PADDING
        )
      : null;

  if (!crop) return null;

  const maxSide =
    typeof options?.maxSide === 'number' &&
    Number.isFinite(options.maxSide) &&
    options.maxSide > 0
      ? options.maxSide
      : DEFAULT_MAX_SIDE;
  const scale = resolvePassageScale(
    crop.cssWidth,
    crop.cssHeight,
    maxSide,
    false
  );
  const outW = Math.max(1, Math.round(crop.cssWidth * scale));
  const outH = Math.max(1, Math.round(crop.cssHeight * scale));
  const boxes: Record<string, readonly [number, number, number, number]> = {};

  for (const { box, item } of renderedStrokes) {
    boxes[item.mark.id] = [
      round2((box[0] - crop.cropLeft) * scale),
      round2((box[1] - crop.cropTop) * scale),
      round2((box[2] - crop.cropLeft) * scale),
      round2((box[3] - crop.cropTop) * scale),
    ];
  }

  const voids: Record<number, string> = {};

  for (const word of passage.words) {
    if (word.end - word.start === 1 && now.text[word.start] === INK_VOID) {
      voids[word.start] = voidLabels.get(word.start) ?? 'item';
    }
  }

  const groupOf = (prior: boolean, isHighlighter: boolean) => {
    const items = renderedStrokes.filter(
      (s) => s.item.prior === prior && s.item.isHighlighter === isHighlighter
    );

    if (items.length === 0) return '';
    const inner = items
      .map(({ item, paths }) =>
        paths
          .map(
            (d) =>
              `<path data-ink-id="${escapeXml(item.mark.id)}" d="${d}" fill="${item.color}" fill-opacity="${round2(item.effectiveOpacity)}" />`
          )
          .join('')
      )
      .join('');

    return `<g${prior ? ` data-ink-prior="true" opacity="${INK_PRIOR_OPACITY}"` : ''}${isHighlighter ? ' style="mix-blend-mode:multiply"' : ''}>${inner}</g>`;
  };
  const inkLayers =
    groupOf(true, true) +
    groupOf(false, true) +
    groupOf(true, false) +
    groupOf(false, false);

  const voidMeta = savedCopy
    ? formatVoidMeta(
        (holder.node as Record<string, unknown>).url,
        savedCopy.width,
        savedCopy.height
      )
    : '';
  const textLayer =
    isVoidBlock && savedCopy
      ? `<rect x="0" y="0" width="${round2(savedCopy.width)}" height="${round2(savedCopy.height)}" rx="6" fill="${INK_VOID_PILL_COLOR}" stroke="#d1d5db" stroke-width="1" />` +
        `<text x="${round2(savedCopy.width / 2)}" y="${round2(savedCopy.height / 2 - (voidMeta ? 8 : 0))}" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, sans-serif" font-size="14" fill="${INK_VOID_TEXT_COLOR}">${escapeXml(voidLabelOf(holder.node))}</text>${
          voidMeta
            ? `<text x="${round2(savedCopy.width / 2)}" y="${round2(savedCopy.height / 2 + 12)}" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, sans-serif" font-size="11" fill="#6b7280">${escapeXml(voidMeta)}</text>`
            : ''
        }`
      : visibleLines
          .map(({ line, start }) =>
            renderTextLineSvg(
              now.text.slice(start, line.end),
              start,
              line,
              voidLabels,
              options?.suggestions ?? []
            )
          )
          .join('');

  const viewBox = `${round2(crop.cropLeft)} ${round2(crop.cropTop)} ${round2(crop.cssWidth)} ${round2(crop.cssHeight)}`;
  const bg = `<rect x="${round2(crop.cropLeft)}" y="${round2(crop.cropTop)}" width="${round2(crop.cssWidth)}" height="${round2(crop.cssHeight)}" fill="#ffffff" />`;

  return {
    block: passage.block,
    boxes,
    cropLeft: crop.cropLeft,
    cropTop: crop.cropTop,
    cssHeight: crop.cssHeight,
    cssWidth: crop.cssWidth,
    inkAlone: `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="${viewBox}">${bg}${inkLayers}</svg>`,
    inkOnText: `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="${viewBox}">${bg}<g data-ink-text="true">${textLayer}</g>${inkLayers}</svg>`,
    inkOverlay: `<svg xmlns="http://www.w3.org/2000/svg" data-ink-overlay="true" data-ink-block="${escapeXml(passage.block)}" viewBox="0 0 ${Math.max(1, round2(live.box.width))} ${Math.max(1, round2(live.box.height))}" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;">${inkLayers}</svg>`,
    preparedMarks,
    voids,
  };
}

export function renderInkPassageSvgFor(
  editor: Editor,
  ink: InkPassageReader,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null {
  const r = prepareHeadlessPassage(editor, ink, passage, options);

  return r
    ? {
        boxes: r.boxes,
        inkAlone: r.inkAlone,
        inkOnText: r.inkOnText,
        voids: r.voids,
      }
    : null;
}

const collectDocumentPassages = (
  editor: Editor,
  ink: InkDocumentReader,
  options?: InkDocumentSvgOptions
): PreparedHeadlessPassage[] => {
  const sourceMarks = options?.includeDigitized
    ? ink.marks()
    : ink.shownMarks();

  if (sourceMarks.length === 0) return [];
  const svgOpts =
    options?.maxSide === undefined ? undefined : { maxSide: options.maxSide };

  return ink.passages(sourceMarks.map((m) => m.id)).flatMap((p) => {
    const r = prepareHeadlessPassage(editor, ink, p, svgOpts);

    return r ? [r] : [];
  });
};

const wrapInkExportSection = (figures: readonly string[]) =>
  `<section data-ink-export="true" aria-label="Ink annotations" style="margin-top:24px;border-top:1px solid #e5e7eb;padding-top:16px;">${figures.join('')}</section>`;

const wrapInkFigure = (block: string, svg: string) =>
  `<figure data-ink-block="${escapeXml(block)}" style="margin:12px 0;max-width:100%;overflow:auto;">${svg}</figure>`;

/**
 * Render every live ink passage in `editor` into one standalone HTML section of
 * inline SVGs with zero DOM dependencies, or `null` when no live marks exist.
 */
export function renderInkDocumentSvgFor(
  editor: Editor,
  ink: InkDocumentReader,
  options?: InkDocumentSvgOptions
): string | null {
  const passages = collectDocumentPassages(editor, ink, options);

  return passages.length === 0
    ? null
    : wrapInkExportSection(
        passages.map((p) => wrapInkFigure(p.block, p.inkOnText))
      );
}

/**
 * Render pure-JS export artifacts (overlay SVG, standalone SVG, and opt-in
 * passive PNG for DOCX) for every live ink passage in `editor`.
 */
export function renderInkDocumentPassagesFor(
  editor: Editor,
  ink: InkDocumentReader,
  options?: InkDocumentSvgOptions
): readonly InkPassageExport[] {
  return collectDocumentPassages(editor, ink, options).map((r) => {
    const raster = rasterizeInkStrokesToPng({
      height: r.cssHeight,
      originX: r.cropLeft,
      originY: r.cropTop,
      strokes: r.preparedMarks.map((item) => ({
        brush: item.mark.brush,
        dx: item.dx,
        dy: item.dy,
        isHighlighter: item.isHighlighter,
        opacity: item.effectiveOpacity,
        rgb: parseRgb(item.color) ?? ([26, 26, 26] as const),
        strokes: item.strokes ?? [item.mark.samples],
      })),
      width: r.cssWidth,
    });

    return {
      block: r.block,
      boxes: r.boxes,
      height: raster.height,
      inkAlone: r.inkAlone,
      inkOnText: r.inkOnText,
      inkOverlay: r.inkOverlay,
      pngBytes: raster.bytes,
      voids: r.voids,
      width: raster.width,
    };
  });
}

const injectPositionRelative = (openTag: string): string => {
  const m = /\bstyle=(["'])([^"']*)\1/i.exec(openTag);

  if (!m) return `${openTag.slice(0, -1)} style="position:relative;">`;
  if (/\bposition\s*:/i.test(m[2])) return openTag;
  const sep = m[2].trim().endsWith(';') || m[2].trim() === '' ? '' : ';';

  return openTag.replace(
    m[0],
    `style=${m[1]}${m[2]}${sep}position:relative;${m[1]}`
  );
};

const injectOverlayForBlock = (
  html: string,
  selectors: readonly string[],
  overlayHtml: string
): { html: string; matched: boolean } => {
  for (const attr of selectors) {
    const match = new RegExp(
      `<([a-z][a-z0-9-]*)\\b[^>]*\\b${attr}[^>]*>`,
      'i'
    ).exec(html);

    if (!match || match[0].endsWith('/>')) continue;
    const openEnd = match.index + match[0].length;
    const tagRe = new RegExp(
      `<(/?)${escapeRegex(match[1])}(?=[\\s/>])[^>]*>`,
      'gi'
    );

    tagRe.lastIndex = openEnd;
    let depth = 1;

    for (let m = tagRe.exec(html); m !== null; m = tagRe.exec(html)) {
      if (m[1] === '/') {
        depth -= 1;
        if (depth === 0) {
          return {
            html:
              html.slice(0, match.index) +
              injectPositionRelative(match[0]) +
              html.slice(openEnd, m.index) +
              overlayHtml +
              html.slice(m.index),
            matched: true,
          };
        }
      } else if (!m[0].endsWith('/>')) {
        depth += 1;
      }
    }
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
  ink: InkDocumentReader,
  options?: InkDocumentSvgOptions
): string {
  const passages = collectDocumentPassages(editor, ink, options);

  if (passages.length === 0) return html;

  const pathByBlockId = new Map<string, string>();

  for (const [node, path] of nodesBlocks(editor, {
    at: [],
    mode: 'lowest',
  })) {
    if (isElementNode(node) && typeof node.id === 'string') {
      pathByBlockId.set(node.id, path.join(','));
    }
  }

  let output = html;
  const fallbackFigures: string[] = [];

  for (const passage of passages) {
    const path = pathByBlockId.get(passage.block);
    const idRe = escapeRegex(escapeXml(passage.block));
    const selectors = [
      ...(path === undefined
        ? []
        : [
            `data-editor-path=(?:"${escapeRegex(escapeXml(path))}"|'${escapeRegex(escapeXml(path))}')`,
          ]),
      `data-editor-node-key=(?:"${idRe}"|'${idRe}')`,
      `data-block-id=(?:"${idRe}"|'${idRe}')`,
      `id=(?:"${idRe}"|'${idRe}')`,
    ];
    const overlayHost = `<span data-ink-overlay-host="true" aria-hidden="true" style="position:absolute;inset:0;pointer-events:none;overflow:visible;">${passage.inkOverlay}</span>`;
    const injected = injectOverlayForBlock(output, selectors, overlayHost);

    if (injected.matched) output = injected.html;
    else fallbackFigures.push(wrapInkFigure(passage.block, passage.inkOnText));
  }

  return fallbackFigures.length > 0
    ? `${output}${wrapInkExportSection(fallbackFigures)}`
    : output;
}
