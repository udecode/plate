import type { Editor } from '../../../core';
import {
  type Element,
  ElementApi,
  isRelativeAnchorOffset,
  type Node,
  type Path,
  type Range,
  RangeApi,
  readShownElementById,
  type RelativeAnchorOffset,
  relocateTextQuoteAnchor,
  TextApi,
  type TextQuoteAnchor,
} from '../../../facade';
import type {
  InkBrush,
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkPassage,
  InkSample,
} from './BaseInkPlugin';
import { matchMarkBlock } from './inkAnchor.internal';
import {
  effectiveInkBrushOpacity,
  inkBrushOutlinePath,
} from './inkBrushStyle.internal';
import { alignClusterPlacements } from './inkCluster.internal';
import {
  INK_VOID,
  type InkBox,
  type InkLiveBlock,
  inkHolds,
  inkText,
  lineOf,
  lineStart,
  placeMark,
  pointOffsetInBlock,
} from './inkMatch.internal';
import {
  type InkRasterStroke,
  rasterizeInkStrokesToPng,
} from './inkPng.internal';

const CROP_PADDING = 8;
const DEFAULT_MAX_SIDE = 2048;
const INK_PAPER_COLOR = '#1a1a1a';
const INK_TEXT_COLOR = '#111111';
const DELETE_TEXT_COLOR = '#b91c1c';
const DELETE_BG_COLOR = '#fee2e2';
const INSERT_TEXT_COLOR = '#15803d';
const INSERT_BG_COLOR = '#dcfce7';
const VOID_PILL_COLOR = '#f3f4f6';
const VOID_TEXT_COLOR = '#374151';
const PRIOR_OPACITY = 0.4;
const PAPER_LUMINANCE_MAX = 0.85;
const DEFAULT_LINE_HEIGHT = 22;
const DEFAULT_CHAR_WIDTH_RATIO = 0.52;
const DEFAULT_MEASURE_CHARS = 72;
const QUOTE_CONTEXT_CHARS = 32;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR_RE =
  /^rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i;

/** One authored suggestion highlight span inside a passage's live text. */
export type InkPassageSvgSuggestion = Readonly<{
  /** Exclusive character offset in the block's `inkText`. */
  end: number;
  /** Whether the span represents a pending deletion or insertion. */
  kind: 'delete' | 'insert';
  /** Inclusive character offset in the block's `inkText`. */
  start: number;
}>;

/** Measured line-box geometry for one visual line (compatible with `LineBox`). */
export type InkPassageSvgLineBox = Readonly<{
  endOffset: number;
  relativeRect: InkBox | null;
  startOffset: number;
  viewportRect: InkBox;
}>;

/** Measured block layout (compatible with `LineBoxAnchors`). */
export type InkPassageSvgBlockLayout = Readonly<{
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

/** Pure-JS export artifacts for one `InkPassage`, including block overlay SVG and passive PNG bytes. */
export type InkPassageExport = InkPassageSvg &
  Readonly<{
    block: string;
    height: number;
    inkOverlay: string;
    pngBytes: Uint8Array;
    width: number;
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

const parseRgb = (color: string): readonly [number, number, number] | null => {
  if (HEX_COLOR_RE.test(color)) {
    const hex = color.slice(1);

    if (hex.length === 3 || hex.length === 4) {
      return [
        Number.parseInt(hex[0] + hex[0], 16),
        Number.parseInt(hex[1] + hex[1], 16),
        Number.parseInt(hex[2] + hex[2], 16),
      ];
    }

    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  }
  if (RGB_COLOR_RE.test(color)) {
    const parts = color
      .slice(color.indexOf('(') + 1, color.lastIndexOf(')'))
      .split(',')
      .slice(0, 3)
      .map((part) => {
        const trimmed = part.trim();

        if (trimmed.endsWith('%')) {
          return Math.round(
            (Math.min(100, Math.max(0, Number.parseFloat(trimmed))) / 100) * 255
          );
        }

        return Math.min(255, Math.max(0, Number.parseInt(trimmed, 10)));
      });

    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      return [parts[0], parts[1], parts[2]];
    }
  }

  return null;
};

const relativeLuminance = ([r, g, b]: readonly [number, number, number]) => {
  const channel = (value: number) => {
    const s = value / 255;

    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

/**
 * Validates and adapts an ink brush color for rendering onto a `#ffffff` VLM
 * surface. Rejects unsafe CSS/SVG strings, resolves `currentColor` to
 * `#1a1a1a`, exempts translucent highlighters (`opacity < 1`), and darkens
 * bright dark-mode pen colors (`luminance > 0.85`) to `#1a1a1a`.
 */
export const paperColor = (color: string, opacity: number): string => {
  const trimmed = color.trim();

  if (trimmed.toLowerCase() === 'currentcolor') return INK_PAPER_COLOR;

  const isSafe = HEX_COLOR_RE.test(trimmed) || RGB_COLOR_RE.test(trimmed);

  if (!isSafe) return INK_PAPER_COLOR;
  if (opacity < 1) return trimmed;

  const rgb = parseRgb(trimmed);

  if (!rgb) return INK_PAPER_COLOR;

  return relativeLuminance(rgb) > PAPER_LUMINANCE_MAX
    ? INK_PAPER_COLOR
    : trimmed;
};

const escapeXml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const round2 = (value: number) => Math.round(value * 100) / 100;

const voidLabelOf = (element: Element): string => {
  const record = element as Record<string, unknown>;

  for (const key of ['label', 'value', 'name', 'title', 'alt', 'type']) {
    const value = record[key];

    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }

  return 'item';
};

const collectInlineVoidLabels = (
  schema: Readonly<{
    isInline: (node: Node) => boolean;
    isVoid: (node: Node) => boolean;
  }>,
  block: Node
): ReadonlyMap<number, string> => {
  const labels = new Map<number, string>();
  let offset = 0;

  const walk = (node: Node) => {
    if (TextApi.isText(node)) {
      offset += node.text.length;

      return;
    }
    if (!ElementApi.isElement(node)) return;
    if (schema.isInline(node) && schema.isVoid(node)) {
      labels.set(offset, voidLabelOf(node));
      offset += 1;

      return;
    }
    for (const child of node.children) {
      walk(child);
    }
  };

  if (ElementApi.isElement(block)) {
    for (const child of block.children) {
      walk(child);
    }
  }

  return labels;
};

const measuredLinesOf = (
  layout: InkPassageSvgBlockLayout | undefined,
  text: string
): Readonly<{ lines: readonly InkLine[]; width: number }> | null => {
  if (!layout || layout.lines.length === 0) return null;
  if (layout.text !== undefined && layout.text !== text) return null;

  const useRelative =
    (layout.blockGeometry === undefined ||
      layout.blockGeometry.relativeRect !== null) &&
    layout.lines.every((line) => line.relativeRect !== null);
  const blockRect = layout.blockGeometry
    ? useRelative
      ? (layout.blockGeometry.relativeRect ?? layout.blockGeometry.viewportRect)
      : layout.blockGeometry.viewportRect
    : undefined;
  const rects = layout.lines.map((line) =>
    useRelative ? (line.relativeRect ?? line.viewportRect) : line.viewportRect
  );
  const originLeft =
    blockRect?.left ?? Math.min(...rects.map((rect) => rect.left));
  const originTop =
    blockRect?.top ?? Math.min(...rects.map((rect) => rect.top));

  let maxRight = blockRect?.width ?? 0;
  const lines: InkLine[] = [];

  for (let index = 0; index < layout.lines.length; index++) {
    const source = layout.lines[index];
    const rect = rects[index];
    const left = rect.left - originLeft;
    const top = rect.top - originTop;
    const width = Math.max(0, rect.width);
    const height = Math.max(1, rect.height);
    const end = Math.max(0, Math.min(text.length, source.endOffset));

    if (left + width > maxRight) maxRight = left + width;
    lines.push({ end, height, left, top, width });
  }

  return { lines, width: Math.max(1, maxRight) };
};

const deriveBlockMetrics = (
  copy: InkCopy | undefined,
  marks: readonly InkMark[],
  text: string
): Readonly<{ charWidth: number; lineHeight: number; width: number }> => {
  if (copy && copy.lines.length > 0) {
    let totalChars = 0;
    let totalWidth = 0;
    let totalHeight = 0;

    for (let index = 0; index < copy.lines.length; index++) {
      const line = copy.lines[index];
      const start = lineStart(copy.lines, index);
      const chars = Math.max(0, line.end - start);

      totalChars += chars;
      totalWidth += line.width;
      totalHeight += line.height;
    }

    const lineHeight = Math.max(
      14,
      totalHeight > 0 ? totalHeight / copy.lines.length : DEFAULT_LINE_HEIGHT
    );
    const charWidth =
      totalChars > 0 && totalWidth > 0
        ? Math.max(4, Math.min(28, totalWidth / totalChars))
        : Math.max(4, Math.min(28, lineHeight * DEFAULT_CHAR_WIDTH_RATIO));

    return {
      charWidth,
      lineHeight,
      width: Math.max(120, copy.width),
    };
  }

  let runChars = 0;
  let runWidth = 0;
  let maxRunRight = 0;

  if (copy) {
    for (const mark of marks) {
      for (const block of mark.blocks) {
        if (block.copy !== copy.id) continue;
        for (const run of block.runs) {
          const chars = run.end - run.start;

          if (chars > 0 && run.width > 0) {
            runChars += chars;
            runWidth += run.width;
          }
          if (run.left + run.width > maxRunRight) {
            maxRunRight = run.left + run.width;
          }
        }
      }
    }
  }

  const lineHeight =
    copy && copy.height > 0 && copy.height <= 96
      ? Math.max(14, copy.height)
      : DEFAULT_LINE_HEIGHT;
  const charWidth =
    runChars > 0 && runWidth > 0
      ? Math.max(4, Math.min(28, runWidth / runChars))
      : Math.max(4, Math.min(28, lineHeight * DEFAULT_CHAR_WIDTH_RATIO));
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

const relocateMarkViaTextQuote = (
  editor: Editor,
  holder: Readonly<{ node: Node; path: Path }>,
  savedCopy: InkCopy,
  blockEntry: InkMarkBlock,
  mark: InkMark,
  live: InkLiveBlock
): Readonly<{ dx: number; dy: number }> | null => {
  if (mark.margin || blockEntry.runs.length === 0) return null;

  let copyStart = Number.POSITIVE_INFINITY;
  let copyEnd = Number.NEGATIVE_INFINITY;
  let savedRunLeft = Number.POSITIVE_INFINITY;

  for (const run of blockEntry.runs) {
    if (run.start < copyStart) {
      copyStart = run.start;
      savedRunLeft = run.left;
    } else if (run.start === copyStart && run.left < savedRunLeft) {
      savedRunLeft = run.left;
    }
    if (run.end > copyEnd) copyEnd = run.end;
  }

  if (
    !Number.isFinite(copyStart) ||
    !Number.isFinite(copyEnd) ||
    copyEnd <= copyStart
  ) {
    return null;
  }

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

  const range: Range = relocated.range;
  const startOffset = pointOffsetInBlock(
    editor.read.schema,
    holder.node,
    holder.path,
    RangeApi.start(range)
  );
  const endOffset = pointOffsetInBlock(
    editor.read.schema,
    holder.node,
    holder.path,
    RangeApi.end(range)
  );

  if (startOffset === null || endOffset === null || endOffset <= startOffset) {
    return null;
  }

  const liveBox = live.measure(startOffset, endOffset);

  if (!liveBox) return null;

  const savedLine =
    savedCopy.lines.length > 0
      ? savedCopy.lines[lineOf(savedCopy.lines, copyStart)]
      : undefined;
  const savedOriginX = blockEntry.left + savedRunLeft;
  const savedOriginY = blockEntry.top + (savedLine?.top ?? 0);
  const firstSample = mark.samples[0];

  if (!firstSample) return null;

  const relativeOffset: RelativeAnchorOffset = {
    dx: firstSample[0] - savedOriginX,
    dy: firstSample[1] - savedOriginY,
    textAnchor,
  };

  if (!isRelativeAnchorOffset(relativeOffset)) return null;

  const liveOriginX = live.box.left + liveBox.left;
  const liveOriginY = live.box.top + liveBox.top;

  return {
    dx: liveOriginX + relativeOffset.dx - firstSample[0],
    dy: liveOriginY + relativeOffset.dy - firstSample[1],
  };
};

const synthesizeLines = (
  text: string,
  metrics: Readonly<{ charWidth: number; lineHeight: number; width: number }>
): readonly InkLine[] => {
  if (text.length === 0) return [];

  const maxChars = Math.max(8, Math.floor(metrics.width / metrics.charWidth));
  const lines: InkLine[] = [];
  let cursor = 0;
  let top = 0;

  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + maxChars);

    if (end < text.length) {
      const spaceAt = text.lastIndexOf(' ', end);

      if (spaceAt > cursor) {
        end = spaceAt + 1;
      }
    }

    const slice = text.slice(cursor, end);

    lines.push({
      end,
      height: metrics.lineHeight,
      left: 0,
      top,
      width: Math.min(
        metrics.width,
        Math.max(metrics.charWidth, slice.length * metrics.charWidth)
      ),
    });
    cursor = end;
    top += metrics.lineHeight;
  }

  return lines;
};

const createSyntheticLiveBlock = (
  text: string,
  voids: string | undefined,
  lines: readonly InkLine[],
  width: number,
  originLeft = 0,
  originTop = 0,
  direction: 'ltr' | 'rtl' = 'ltr'
): InkLiveBlock => {
  const lastLine = lines.at(-1);
  const height = lastLine
    ? lastLine.top + lastLine.height
    : DEFAULT_LINE_HEIGHT;
  const box: InkBox = { height, left: originLeft, top: originTop, width };

  return {
    box,
    line: (offset) => {
      if (lines.length === 0) return undefined;

      const index = lineOf(lines, Math.max(0, Math.min(text.length, offset)));

      return lines[index];
    },
    measure: (start, end) => {
      if (lines.length === 0) return undefined;

      const safeStart = Math.max(0, Math.min(text.length, start));
      const safeEnd = Math.max(safeStart, Math.min(text.length, end));
      const lineIndex = lineOf(lines, safeStart);
      const line = lines[lineIndex];

      if (!line) return undefined;

      const lStart = lineStart(lines, lineIndex);
      const len = Math.max(1, line.end - lStart);
      const charW = line.width / len;
      const clampedEnd = Math.min(line.end, safeEnd);
      const measuredW = Math.max(charW * 0.5, (clampedEnd - safeStart) * charW);
      const left =
        direction === 'rtl'
          ? line.left + line.width - (clampedEnd - lStart) * charW
          : line.left + (safeStart - lStart) * charW;

      return {
        height: line.height,
        left,
        top: line.top,
        width: measuredW,
      };
    },
    text,
    voids,
  };
};

type PlacedStroke = Readonly<{
  box: readonly [number, number, number, number];
  color: string;
  id: string;
  opacity: number;
  paths: readonly string[];
  prior: boolean;
}>;

const strokePathFor = (
  samples: readonly InkSample[],
  brush: InkBrush,
  dx: number,
  dy: number
): Readonly<{
  box: readonly [number, number, number, number];
  d: string;
}> | null => {
  if (samples.length === 0) return null;

  const d = inkBrushOutlinePath(samples, brush, { dx, dy, last: true });

  if (!d) return null;

  const radius = brush.size / 2;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of samples) {
    const sx = x + dx;
    const sy = y + dy;

    if (sx - radius < minX) minX = sx - radius;
    if (sy - radius < minY) minY = sy - radius;
    if (sx + radius > maxX) maxX = sx + radius;
    if (sy + radius > maxY) maxY = sy + radius;
  }

  return { box: [minX, minY, maxX, maxY], d };
};

const renderTextLineSvg = (
  lineText: string,
  lineStartOffset: number,
  line: InkLine,
  voidLabels: ReadonlyMap<number, string>,
  suggestions: readonly InkPassageSvgSuggestion[]
): string => {
  if (lineText.length === 0) return '';

  const len = Math.max(1, lineText.length);
  const charW = line.width / len;
  const fontSize = Math.max(10, Math.min(20, Math.round(line.height * 0.72)));
  const baseline = round2(line.top + line.height * 0.78);
  const parts: string[] = [];

  // Split line into contiguous segments with uniform void / suggestion kind.
  type SegKind = 'delete' | 'insert' | 'plain' | 'void';
  const suggestionKindAt = (offset: number): 'delete' | 'insert' | null => {
    let hasInsert = false;

    for (const s of suggestions) {
      if (offset >= s.start && offset < s.end) {
        if (s.kind === 'delete') return 'delete';
        hasInsert = true;
      }
    }

    return hasInsert ? 'insert' : null;
  };
  const kindAt = (offset: number, ch: string): SegKind => {
    if (ch === INK_VOID) return 'void';

    return suggestionKindAt(offset) ?? 'plain';
  };

  let cursor = 0;

  while (cursor < lineText.length) {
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
      const voidSuggestion = suggestionKindAt(absOffset);
      const pillBg =
        voidSuggestion === 'delete'
          ? DELETE_BG_COLOR
          : voidSuggestion === 'insert'
            ? INSERT_BG_COLOR
            : VOID_PILL_COLOR;
      const pillText =
        voidSuggestion === 'delete'
          ? DELETE_TEXT_COLOR
          : voidSuggestion === 'insert'
            ? INSERT_TEXT_COLOR
            : VOID_TEXT_COLOR;
      const decoration =
        voidSuggestion === 'delete'
          ? `<line x1="${x}" y1="${round2(line.top + line.height * 0.54)}" x2="${round2(x + pillW)}" y2="${round2(line.top + line.height * 0.54)}" stroke="${DELETE_TEXT_COLOR}" stroke-width="1.25" />`
          : voidSuggestion === 'insert'
            ? `<line x1="${x}" y1="${round2(line.top + line.height * 0.9)}" x2="${round2(x + pillW)}" y2="${round2(line.top + line.height * 0.9)}" stroke="${INSERT_TEXT_COLOR}" stroke-width="1.25" />`
            : '';

      parts.push(
        `<rect x="${x}" y="${round2(line.top + 2)}" width="${pillW}" height="${round2(line.height - 4)}" rx="4" fill="${pillBg}" />` +
          `<text x="${round2(x + 5)}" y="${baseline}" font-family="system-ui, sans-serif" font-size="${round2(fontSize * 0.85)}" fill="${pillText}">${escapeXml(label)}</text>${
            decoration
          }`
      );
    } else {
      const segmentText = lineText.slice(cursor, end);

      if (segKind === 'delete') {
        const strikeY = round2(line.top + line.height * 0.54);

        parts.push(
          `<rect x="${x}" y="${round2(line.top + 1)}" width="${w}" height="${round2(line.height - 2)}" rx="2" fill="${DELETE_BG_COLOR}" />` +
            `<text x="${x}" y="${baseline}" font-family="system-ui, sans-serif" font-size="${fontSize}" fill="${DELETE_TEXT_COLOR}" xml:space="preserve">${escapeXml(segmentText)}</text>` +
            `<line x1="${x}" y1="${strikeY}" x2="${round2(x + w)}" y2="${strikeY}" stroke="${DELETE_TEXT_COLOR}" stroke-width="1.25" />`
        );
      } else if (segKind === 'insert') {
        const underY = round2(line.top + line.height * 0.9);

        parts.push(
          `<rect x="${x}" y="${round2(line.top + 1)}" width="${w}" height="${round2(line.height - 2)}" rx="2" fill="${INSERT_BG_COLOR}" />` +
            `<text x="${x}" y="${baseline}" font-family="system-ui, sans-serif" font-size="${fontSize}" fill="${INSERT_TEXT_COLOR}" xml:space="preserve">${escapeXml(segmentText)}</text>` +
            `<line x1="${x}" y1="${underY}" x2="${round2(x + w)}" y2="${underY}" stroke="${INSERT_TEXT_COLOR}" stroke-width="1.25" />`
        );
      } else {
        parts.push(
          `<text x="${x}" y="${baseline}" font-family="system-ui, sans-serif" font-size="${fontSize}" fill="${INK_TEXT_COLOR}" xml:space="preserve">${escapeXml(segmentText)}</text>`
        );
      }
    }

    cursor = end;
  }

  return parts.join('');
};

const savedCopyGeometryHolds = (
  savedCopy: InkCopy,
  marks: readonly InkMark[]
): boolean => {
  const { lines } = savedCopy;

  if (lines.length === 0) return false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (line.height <= 0 || line.end < 0 || line.end > savedCopy.text.length) {
      return false;
    }
    if (i > 0) {
      const prev = lines[i - 1];

      if (line.top < prev.top || line.end < prev.end) return false;
    }
  }
  if (lines.at(-1)?.end !== savedCopy.text.length) return false;

  for (const mark of marks) {
    for (const block of mark.blocks) {
      if (block.copy !== savedCopy.id) continue;
      for (const run of block.runs) {
        if (run.end <= run.start) continue;

        const idx = lineOf(lines, run.start);
        const line = lines[idx];

        if (!line || line.width <= 0) return false;
        if (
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

const MAX_MEDIA_BASENAME = 48;
const UNSAFE_MEDIA_SCHEME = /^(?:data|blob|javascript|vbscript):/i;

export const safeMediaBasename = (rawUrl: unknown): string => {
  if (typeof rawUrl !== 'string') return '';

  const trimmed = rawUrl.trim();

  if (!trimmed || UNSAFE_MEDIA_SCHEME.test(trimmed)) return '';

  let parsed: URL;

  try {
    parsed = new URL(trimmed, 'http://localhost');
  } catch {
    return '';
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';

  const segment = parsed.pathname.split('/').pop() ?? '';

  if (!segment) return '';

  let name = segment;

  try {
    name = decodeURIComponent(segment);
  } catch {
    name = segment;
  }

  name = name.replace(/\p{Cc}/gu, '').trim();
  if (!name) return '';

  return name.length > MAX_MEDIA_BASENAME
    ? `${name.slice(0, MAX_MEDIA_BASENAME - 3)}...`
    : name;
};

export function renderInkPassageSvgFor(
  editor: Editor,
  ink: Readonly<{
    copy: (id: string) => InkCopy | undefined;
    mark: (id: string) => InkMark | undefined;
  }>,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null {
  const rendered = renderInkPassageInternal(
    editor,
    ink,
    passage,
    options,
    false
  );

  if (!rendered) return null;

  return {
    boxes: rendered.boxes,
    inkAlone: rendered.inkAlone,
    inkOnText: rendered.inkOnText,
    voids: rendered.voids,
  };
}

/**
 * Pure-JS passage export returning standalone SVGs, a transparent block-relative
 * overlay SVG for static HTML, and a passive white-backed PNG for DOCX.
 */
export function renderInkPassageExportFor(
  editor: Editor,
  ink: Readonly<{
    copy: (id: string) => InkCopy | undefined;
    mark: (id: string) => InkMark | undefined;
  }>,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageExport | null {
  return renderInkPassageInternal(editor, ink, passage, options, true);
}

function renderInkPassageInternal(
  editor: Editor,
  ink: Readonly<{
    copy: (id: string) => InkCopy | undefined;
    mark: (id: string) => InkMark | undefined;
  }>,
  passage: InkPassage,
  options: InkPassageSvgOptions | undefined,
  withPng: boolean
): InkPassageExport | null {
  const holder = readShownElementById(editor, passage.block);

  if (!holder) return null;

  const savedCopy = ink.copy(passage.copy);
  const now = inkText(editor.read.schema, holder.node);
  const voidLabels = collectInlineVoidLabels(editor.read.schema, holder.node);
  const priorSet = new Set(options?.priorMarkIds);
  const suggestions = options?.suggestions ?? [];

  const marks: InkMark[] = [];

  for (const pm of passage.marks) {
    const mark = ink.mark(pm.id);

    if (mark) marks.push(mark);
  }
  if (marks.length === 0) return null;

  const isVoidBlock =
    savedCopy !== undefined &&
    savedCopy.lines.length === 0 &&
    (editor.read.schema.isVoid(holder.node) ||
      editor.read.schema.isObject(holder.node));
  const measuredPassage = isVoidBlock
    ? null
    : measuredLinesOf(options?.lineBoxes?.[passage.block], now.text);
  const allExactSingleCopy =
    !isVoidBlock &&
    !measuredPassage &&
    savedCopy !== undefined &&
    savedCopy.lines.length > 0 &&
    inkHolds(savedCopy, now) &&
    marks.every((mark) =>
      mark.blocks.every((block) => block.copy === savedCopy.id)
    ) &&
    savedCopyGeometryHolds(savedCopy, marks);

  const metrics = deriveBlockMetrics(savedCopy, marks, now.text);
  const liveLines = isVoidBlock
    ? []
    : measuredPassage
      ? measuredPassage.lines
      : allExactSingleCopy
        ? savedCopy.lines
        : synthesizeLines(now.text, metrics);

  if (!isVoidBlock && liveLines.length === 0) return null;

  const passageDirection: 'ltr' | 'rtl' = marks.some(
    (m) => m.direction === 'rtl'
  )
    ? 'rtl'
    : 'ltr';
  const syntheticLive: InkLiveBlock = isVoidBlock
    ? {
        box: {
          height: Math.max(1, savedCopy.height),
          left: 0,
          top: 0,
          width: Math.max(1, savedCopy.width),
        },
        line: () => undefined,
        measure: () => undefined,
        text: '',
      }
    : createSyntheticLiveBlock(
        now.text,
        now.voids,
        liveLines,
        measuredPassage ? measuredPassage.width : metrics.width,
        0,
        0,
        passageDirection
      );

  // Filter lines overlapping `[passage.start, passage.start + passage.text.length]`.
  const passageEnd = passage.start + passage.text.length;
  const visibleLines: Array<{ index: number; line: InkLine; start: number }> =
    [];

  for (let index = 0; index < liveLines.length; index++) {
    const start = lineStart(liveLines, index);
    const line = liveLines[index];

    if (line.end <= passage.start || start >= passageEnd) continue;
    visibleLines.push({ index, line, start });
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const expand = (left: number, top: number, right: number, bottom: number) => {
    if (left < minX) minX = left;
    if (top < minY) minY = top;
    if (right > maxX) maxX = right;
    if (bottom > maxY) maxY = bottom;
  };

  if (isVoidBlock && savedCopy) {
    expand(0, 0, Math.max(1, savedCopy.width), Math.max(1, savedCopy.height));
  }
  for (const { line } of visibleLines) {
    expand(line.left, line.top, line.left + line.width, line.top + line.height);
  }

  const placedStrokes: PlacedStroke[] = [];
  const placedItems: Array<{
    drifted?: true;
    dx: number;
    dy: number;
    mark: InkMark;
    strokes?: ReadonlyArray<readonly InkSample[]>;
    wrapSplit?: true;
  }> = [];
  const copiesByMark = new Map<string, readonly InkCopy[]>();

  for (const mark of marks) {
    const copies = mark.blocks.map((block) => ink.copy(block.copy));

    if (copies.some((c) => c === undefined)) continue;

    const resolvedCopies = copies as InkCopy[];
    const blockEntry = mark.blocks.find((block) => {
      const c = ink.copy(block.copy);

      return c?.block === passage.block;
    });

    if (!blockEntry) continue;

    let dx = -blockEntry.left;
    let dy = -blockEntry.top;
    let drifted: true | undefined;
    let wrapSplit: true | undefined;
    let strokes: ReadonlyArray<readonly InkSample[]> | undefined;

    if (!allExactSingleCopy) {
      const primaryGeom = options?.lineBoxes?.[passage.block]?.blockGeometry;
      const primaryRect =
        primaryGeom?.relativeRect ?? primaryGeom?.viewportRect;
      const liveForMark = resolvedCopies.map((c, copyIndex) => {
        if (c.block === passage.block) return syntheticLive;

        const siblingHolder = readShownElementById(editor, c.block);

        if (!siblingHolder) return undefined;

        const sibEntry = mark.blocks[copyIndex];
        const sibGeom = options?.lineBoxes?.[c.block]?.blockGeometry;
        const sibRect = sibGeom?.relativeRect ?? sibGeom?.viewportRect;
        const sibOriginLeft =
          primaryRect && sibRect
            ? sibRect.left - primaryRect.left
            : sibEntry
              ? sibEntry.left - blockEntry.left
              : 0;
        const sibOriginTop =
          primaryRect && sibRect
            ? sibRect.top - primaryRect.top
            : sibEntry
              ? sibEntry.top - blockEntry.top
              : 0;

        if (
          c.lines.length === 0 &&
          (editor.read.schema.isVoid(siblingHolder.node) ||
            editor.read.schema.isObject(siblingHolder.node))
        ) {
          return {
            box: {
              height: Math.max(1, c.height),
              left: sibOriginLeft,
              top: sibOriginTop,
              width: Math.max(1, c.width),
            },
            line: () => undefined,
            measure: () => undefined,
            text: '',
          };
        }

        const siblingNow = inkText(editor.read.schema, siblingHolder.node);
        const siblingMeasured = measuredLinesOf(
          options?.lineBoxes?.[c.block],
          siblingNow.text
        );
        const siblingMetrics = deriveBlockMetrics(c, [mark], siblingNow.text);
        const siblingLines = siblingMeasured
          ? siblingMeasured.lines
          : c.lines.length > 0 &&
              inkHolds(c, siblingNow) &&
              savedCopyGeometryHolds(c, [mark])
            ? c.lines
            : synthesizeLines(siblingNow.text, siblingMetrics);

        if (siblingLines.length === 0) return undefined;

        return createSyntheticLiveBlock(
          siblingNow.text,
          siblingNow.voids,
          siblingLines,
          siblingMeasured ? siblingMeasured.width : siblingMetrics.width,
          sibOriginLeft,
          sibOriginTop,
          mark.direction
        );
      });
      const singleBlockCopy =
        resolvedCopies.length === 1 && resolvedCopies[0].block === passage.block
          ? resolvedCopies[0]
          : undefined;
      const quoteRelocated =
        singleBlockCopy &&
        !mark.margin &&
        matchMarkBlock(singleBlockCopy, blockEntry, syntheticLive).kind ===
          'changed'
          ? relocateMarkViaTextQuote(
              editor,
              holder,
              singleBlockCopy,
              blockEntry,
              mark,
              syntheticLive
            )
          : null;

      if (quoteRelocated) {
        ({ dx, dy } = quoteRelocated);
      } else {
        const placed = placeMark({
          copies: resolvedCopies,
          live: liveForMark,
          margins: {
            left: Number.POSITIVE_INFINITY,
            right: Number.POSITIVE_INFINITY,
          },
          mark,
        });

        if (!placed) continue;
        ({ dx, dy } = placed);
        if (placed.drifted) drifted = true;
        if (placed.wrapSplit) wrapSplit = true;
        if (placed.strokes && placed.strokes.length > 0) {
          ({ strokes } = placed);
        }
      }
    }

    copiesByMark.set(mark.id, resolvedCopies);
    placedItems.push({
      ...(drifted ? { drifted: true as const } : {}),
      dx,
      dy,
      mark,
      ...(strokes ? { strokes } : {}),
      ...(wrapSplit ? { wrapSplit: true as const } : {}),
    });
  }

  alignClusterPlacements(
    placedItems,
    (m) => copiesByMark.get(m.id) ?? [],
    passage.block
  );

  for (const { dx, dy, mark, strokes } of placedItems) {
    const paths: string[] = [];
    let mMinX = Number.POSITIVE_INFINITY;
    let mMinY = Number.POSITIVE_INFINITY;
    let mMaxX = Number.NEGATIVE_INFINITY;
    let mMaxY = Number.NEGATIVE_INFINITY;

    for (const stroke of strokes ?? [mark.samples]) {
      const rendered = strokePathFor(stroke, mark.brush, dx, dy);

      if (!rendered) continue;
      paths.push(rendered.d);
      const [l, t, r, b] = rendered.box;

      if (l < mMinX) mMinX = l;
      if (t < mMinY) mMinY = t;
      if (r > mMaxX) mMaxX = r;
      if (b > mMaxY) mMaxY = b;
    }

    if (paths.length === 0) continue;

    expand(mMinX, mMinY, mMaxX, mMaxY);
    placedStrokes.push({
      box: [mMinX, mMinY, mMaxX, mMaxY],
      color: paperColor(mark.brush.color, mark.brush.opacity),
      id: mark.id,
      opacity: effectiveInkBrushOpacity(mark.brush),
      paths,
      prior: priorSet.has(mark.id),
    });
  }

  if (
    placedStrokes.length === 0 ||
    !Number.isFinite(minX) ||
    !Number.isFinite(minY)
  ) {
    return null;
  }

  const originX = minX - CROP_PADDING;
  const originY = minY - CROP_PADDING;
  const rawW = Math.max(1, maxX - minX + CROP_PADDING * 2);
  const rawH = Math.max(1, maxY - minY + CROP_PADDING * 2);
  const maxSide =
    typeof options?.maxSide === 'number' &&
    Number.isFinite(options.maxSide) &&
    options.maxSide > 0
      ? options.maxSide
      : DEFAULT_MAX_SIDE;
  const scale = Math.min(1, maxSide / Math.max(rawW, rawH));
  const outW = Math.max(1, Math.round(rawW * scale));
  const outH = Math.max(1, Math.round(rawH * scale));

  const boxes: Record<string, readonly [number, number, number, number]> = {};

  for (const stroke of placedStrokes) {
    boxes[stroke.id] = [
      round2((stroke.box[0] - originX) * scale),
      round2((stroke.box[1] - originY) * scale),
      round2((stroke.box[2] - originX) * scale),
      round2((stroke.box[3] - originY) * scale),
    ];
  }

  const voids: Record<number, string> = {};

  for (const word of passage.words) {
    if (word.end - word.start === 1 && now.text[word.start] === INK_VOID) {
      voids[word.start] = voidLabels.get(word.start) ?? 'item';
    }
  }

  const renderStrokePaths = (items: readonly PlacedStroke[]) =>
    items
      .map((item) =>
        item.paths
          .map(
            (d) =>
              `<path data-ink-id="${escapeXml(item.id)}" d="${d}" fill="${item.color}" fill-opacity="${round2(item.opacity)}" />`
          )
          .join('')
      )
      .join('');

  const priorHighlights = placedStrokes.filter((s) => s.prior && s.opacity < 1);
  const freshHighlights = placedStrokes.filter(
    (s) => !s.prior && s.opacity < 1
  );
  const priorPens = placedStrokes.filter((s) => s.prior && s.opacity >= 1);
  const freshPens = placedStrokes.filter((s) => !s.prior && s.opacity >= 1);

  const highlightLayers =
    (priorHighlights.length > 0
      ? `<g data-ink-prior="true" opacity="${PRIOR_OPACITY}" style="mix-blend-mode:multiply">${renderStrokePaths(priorHighlights)}</g>`
      : '') +
    (freshHighlights.length > 0
      ? `<g style="mix-blend-mode:multiply">${renderStrokePaths(freshHighlights)}</g>`
      : '');

  const penLayers =
    (priorPens.length > 0
      ? `<g data-ink-prior="true" opacity="${PRIOR_OPACITY}">${renderStrokePaths(priorPens)}</g>`
      : '') +
    (freshPens.length > 0 ? `<g>${renderStrokePaths(freshPens)}</g>` : '');

  const rec = holder.node as Record<string, unknown>;
  const voidMeta = [
    safeMediaBasename(rec.url),
    savedCopy
      ? `${Math.round(savedCopy.width)}×${Math.round(savedCopy.height)}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const textLayer =
    isVoidBlock && savedCopy
      ? `<rect x="0" y="0" width="${round2(savedCopy.width)}" height="${round2(savedCopy.height)}" rx="6" fill="${VOID_PILL_COLOR}" stroke="#d1d5db" stroke-width="1" />` +
        `<text x="${round2(savedCopy.width / 2)}" y="${round2(savedCopy.height / 2 - (voidMeta ? 8 : 0))}" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, sans-serif" font-size="14" fill="${VOID_TEXT_COLOR}">${escapeXml(voidLabelOf(holder.node))}</text>${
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
              suggestions
            )
          )
          .join('');

  const viewBox = `${round2(originX)} ${round2(originY)} ${round2(rawW)} ${round2(rawH)}`;
  const bg = `<rect x="${round2(originX)}" y="${round2(originY)}" width="${round2(rawW)}" height="${round2(rawH)}" fill="#ffffff" />`;

  const inkAlone = `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="${viewBox}">${bg}${highlightLayers}${penLayers}</svg>`;
  const inkOnText = `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="${viewBox}">${bg}<g data-ink-text="true">${textLayer}</g>${highlightLayers}${penLayers}</svg>`;

  const blockW = Math.max(1, round2(syntheticLive.box.width));
  const blockH = Math.max(1, round2(syntheticLive.box.height));
  const inkOverlay = `<svg xmlns="http://www.w3.org/2000/svg" data-ink-overlay="true" data-ink-block="${escapeXml(passage.block)}" viewBox="0 0 ${blockW} ${blockH}" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;">${highlightLayers}${penLayers}</svg>`;

  let pngBytes: Uint8Array = new Uint8Array(0);
  let pngW = outW;
  let pngH = outH;

  if (withPng) {
    const rasterStrokes: InkRasterStroke[] = placedItems.map(
      ({ dx, dy, mark, strokes }) => {
        const color = paperColor(mark.brush.color, mark.brush.opacity);
        const rgb = parseRgb(color) ?? ([26, 26, 26] as const);

        return {
          brush: mark.brush,
          dx,
          dy,
          opacity: effectiveInkBrushOpacity(mark.brush),
          rgb,
          strokes: strokes ?? [mark.samples],
        };
      }
    );
    const raster = rasterizeInkStrokesToPng({
      height: rawH,
      originX,
      originY,
      strokes: rasterStrokes,
      width: rawW,
    });

    pngBytes = raster.bytes;
    pngW = raster.width;
    pngH = raster.height;
  }

  return {
    block: passage.block,
    boxes,
    height: pngH,
    inkAlone,
    inkOnText,
    inkOverlay,
    pngBytes,
    voids,
    width: pngW,
  };
}
