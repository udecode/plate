import type { Descendant } from '../headlessCompat.internal';
import type { InkBrush, InkCopy, InkMark, InkSample } from '../types';
import {
  effectiveInkBrushOpacity,
  isInkHighlighter,
} from './inkBrushStyle.internal';
import { alignClusterPlacements } from './inkCluster.internal';
import { type InkLiveBlock, placeMark } from './inkMatch.internal';

export const INK_CROP_PADDING = 8;
const INK_PAPER_COLOR = '#1a1a1a';
export const INK_TEXT_COLOR = '#111111';
export const INK_VOID_PILL_COLOR = '#f3f4f6';
export const INK_VOID_TEXT_COLOR = '#374151';
export const INK_PRIOR_OPACITY = 0.4;
export const INK_AUTHORED_COLORS = {
  delete: { bg: '#fee2e2', text: '#b91c1c' },
  insert: { bg: '#dcfce7', text: '#15803d' },
} as const;

const PAPER_LUMINANCE_MAX = 0.85;
const MAX_MEDIA_BASENAME = 48;
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR_RE =
  /^rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i;
const UNSAFE_MEDIA_SCHEME = /^(?:data|blob|javascript|vbscript):/i;

export type InkBounds4 = readonly [
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
];

export type InkPassageReader = Readonly<{
  copy: (id: string) => InkCopy | undefined;
  mark: (id: string) => InkMark | undefined;
}>;

export type ResolvedPassageMark = Readonly<{
  copies: readonly InkCopy[];
  mark: InkMark;
}>;

type PlacedPassageInput = {
  copies: readonly InkCopy[];
  drifted?: true;
  dx: number;
  dy: number;
  mark: InkMark;
  resynthesized?: true;
  strokes?: ReadonlyArray<readonly InkSample[]>;
  wrapSplit?: true;
};

export type PreparedPassageMark = Readonly<
  PlacedPassageInput & {
    color: string;
    effectiveOpacity: number;
    isHighlighter: boolean;
    prior: boolean;
  }
>;

export type PassageCrop = Readonly<{
  cropLeft: number;
  cropTop: number;
  cssHeight: number;
  cssWidth: number;
}>;

export const parseRgb = (
  color: string
): readonly [number, number, number] | null => {
  if (HEX_COLOR_RE.test(color)) {
    const h = color.slice(1);
    const short = h.length === 3 || h.length === 4;

    return [0, 1, 2].map((i) =>
      Number.parseInt(short ? h[i] + h[i] : h.slice(i * 2, i * 2 + 2), 16)
    ) as unknown as readonly [number, number, number];
  }
  if (!RGB_COLOR_RE.test(color)) return null;
  const parts = color
    .slice(color.indexOf('(') + 1, color.lastIndexOf(')'))
    .split(',')
    .slice(0, 3)
    .map((part) => {
      const t = part.trim();

      return t.endsWith('%')
        ? Math.round(
            (Math.min(100, Math.max(0, Number.parseFloat(t))) / 100) * 255
          )
        : Math.min(255, Math.max(0, Number.parseInt(t, 10)));
    });

  return parts.length === 3 && parts.every((n) => Number.isFinite(n))
    ? ([parts[0], parts[1], parts[2]] as const)
    : null;
};

const relativeLuminance = ([r, g, b]: readonly [number, number, number]) => {
  const ch = (v: number) => {
    const s = v / 255;

    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
};

/**
 * Validates and adapts an ink brush color for rendering onto a `#ffffff` surface.
 * Resolves `currentColor` and unsafe CSS/SVG values to `#1a1a1a`, preserves
 * highlighters (`opacity < 1`), and darkens bright pens (`luminance > 0.85`).
 */
const paperColor = (color: string, opacity: number): string => {
  const trimmed = color.trim();

  if (
    trimmed.toLowerCase() === 'currentcolor' ||
    (!HEX_COLOR_RE.test(trimmed) && !RGB_COLOR_RE.test(trimmed))
  ) {
    return INK_PAPER_COLOR;
  }
  if (opacity < 1) return trimmed;

  const rgb = parseRgb(trimmed);

  return rgb && relativeLuminance(rgb) <= PAPER_LUMINANCE_MAX
    ? trimmed
    : INK_PAPER_COLOR;
};

const safeMediaBasename = (rawUrl: unknown): string => {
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
    // Keep raw segment if percent-encoding is malformed.
  }
  name = name.replace(/\p{Cc}/gu, '').trim();

  return !name
    ? ''
    : name.length > MAX_MEDIA_BASENAME
      ? `${name.slice(0, MAX_MEDIA_BASENAME - 3)}...`
      : name;
};

export const voidLabelOf = (
  element: Descendant,
  fallback = 'item',
  keys: readonly string[] = ['label', 'value', 'name', 'title', 'alt', 'type']
): string => {
  const record = element as Record<string, unknown>;

  for (const key of keys) {
    const value = record[key];

    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }

  return fallback;
};

export const formatVoidMeta = (
  url: unknown,
  width: number,
  height: number,
  times = '×'
): string =>
  [
    safeMediaBasename(url),
    width > 0 || height > 0
      ? `${Math.round(width)}${times}${Math.round(height)}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

export const resolvePassageMarks = (
  passageMarks: ReadonlyArray<Readonly<{ id: string }>>,
  ink: InkPassageReader,
  blockId: string
): ResolvedPassageMark[] =>
  passageMarks.flatMap((entry) => {
    const mark = ink.mark(entry.id);

    if (!mark) return [];
    const copies = mark.blocks.flatMap((b) => {
      const copy = ink.copy(b.copy);

      return copy ? [copy] : [];
    });

    return copies.length === mark.blocks.length &&
      copies.some((copy) => copy.block === blockId)
      ? [{ copies, mark }]
      : [];
  });

const finalizePassageMarks = (
  placed: PlacedPassageInput[],
  blockId: string,
  priorMarkIds?: ReadonlySet<string>
): Readonly<{ driftedActiveCount: number; marks: PreparedPassageMark[] }> => {
  const copiesByMark = new Map<string, readonly InkCopy[]>(
    placed.map((item) => [item.mark.id, item.copies])
  );

  alignClusterPlacements(
    placed,
    (mark) => copiesByMark.get(mark.id) ?? [],
    blockId
  );

  let driftedActiveCount = 0;
  const marks = placed.map((item): PreparedPassageMark => {
    const prior = priorMarkIds?.has(item.mark.id) ?? false;

    if (!prior && (item.drifted || item.resynthesized)) {
      driftedActiveCount += 1;
    }

    return {
      ...item,
      color: paperColor(item.mark.brush.color, item.mark.brush.opacity),
      effectiveOpacity: effectiveInkBrushOpacity(item.mark.brush),
      isHighlighter: isInkHighlighter(item.mark.brush),
      prior,
    };
  });

  return { driftedActiveCount, marks };
};

export const preparePassageMarks = ({
  blockId,
  fastPath,
  marks,
  primaryLive,
  priorMarkIds,
  relocateMark,
  resolveSiblingLive,
}: Readonly<{
  blockId: string;
  fastPath?: boolean;
  marks: readonly ResolvedPassageMark[];
  primaryLive: InkLiveBlock;
  priorMarkIds?: ReadonlySet<string>;
  relocateMark?: (
    copy: InkCopy,
    mark: InkMark
  ) => Readonly<{ dx: number; dy: number }> | null;
  resolveSiblingLive: (
    copy: InkCopy,
    mark: InkMark,
    copyIndex: number,
    primaryIndex: number
  ) => InkLiveBlock | undefined;
}>) => {
  const placed: PlacedPassageInput[] = [];

  for (const { copies, mark } of marks) {
    const primaryIndex = copies.findIndex((copy) => copy.block === blockId);

    if (primaryIndex === -1) continue;

    if (fastPath) {
      const primaryBlock = mark.blocks[primaryIndex];

      if (primaryBlock) {
        placed.push({
          copies,
          dx: -primaryBlock.left,
          dy: -primaryBlock.top,
          mark,
        });
      }
      continue;
    }

    const relocated =
      copies.length === 1 && primaryIndex === 0
        ? (relocateMark?.(copies[0], mark) ?? null)
        : null;

    if (relocated) {
      placed.push({ copies, dx: relocated.dx, dy: relocated.dy, mark });
      continue;
    }

    const placement = placeMark({
      copies,
      live: copies.map((copy, copyIndex) =>
        copy.block === blockId
          ? primaryLive
          : resolveSiblingLive(copy, mark, copyIndex, primaryIndex)
      ),
      margins: {
        left: Number.POSITIVE_INFINITY,
        right: Number.POSITIVE_INFINITY,
      },
      mark,
      nearby: [],
    });

    if (!placement) continue;
    placed.push({
      copies,
      ...(placement.drifted ? { drifted: true as const } : {}),
      dx: placement.dx,
      dy: placement.dy,
      mark,
      ...(placement.resynthesized ? { resynthesized: true as const } : {}),
      ...(placement.strokes && placement.strokes.length > 0
        ? { strokes: placement.strokes }
        : {}),
      ...(placement.wrapSplit ? { wrapSplit: true as const } : {}),
    });
  }

  return finalizePassageMarks(placed, blockId, priorMarkIds);
};

export const orderPassageMarks = <
  T extends Readonly<{ isHighlighter: boolean; prior: boolean }>,
>(
  items: readonly T[]
): T[] => [
  ...items.filter((i) => i.isHighlighter && i.prior),
  ...items.filter((i) => i.isHighlighter && !i.prior),
  ...items.filter((i) => !i.isHighlighter && i.prior),
  ...items.filter((i) => !i.isHighlighter && !i.prior),
];

export const resolvePassageScale = (
  cssWidth: number,
  cssHeight: number,
  maxSide: number,
  allowUpscale: boolean
): number => {
  const longSide = Math.max(1, cssWidth, cssHeight);

  if (longSide > maxSide) return maxSide / longSide;

  return allowUpscale && longSide * 2 <= maxSide ? 2 : 1;
};

export const computePassageCrop = (
  initialBounds: InkBounds4,
  markBounds: readonly InkBounds4[],
  cropPadding = INK_CROP_PADDING,
  roundCssUp = false
): PassageCrop | null => {
  let [minX, minY, maxX, maxY] = initialBounds;

  for (const [l, t, r, b] of markBounds) {
    if (l < minX) minX = l;
    if (t < minY) minY = t;
    if (r > maxX) maxX = r;
    if (b > maxY) maxY = b;
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;

  const rawW = maxX - minX + cropPadding * 2;
  const rawH = maxY - minY + cropPadding * 2;

  return {
    cropLeft: minX - cropPadding,
    cropTop: minY - cropPadding,
    cssHeight: Math.max(1, roundCssUp ? Math.ceil(rawH) : rawH),
    cssWidth: Math.max(1, roundCssUp ? Math.ceil(rawW) : rawW),
  };
};

export const computeStrokeSampleBounds = (
  strokes: ReadonlyArray<readonly InkSample[]>,
  brush: InkBrush,
  dx: number,
  dy: number
): InkBounds4 | null => {
  const r = brush.size / 2;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const samples of strokes) {
    for (const [x, y] of samples) {
      if (x + dx - r < minX) minX = x + dx - r;
      if (y + dy - r < minY) minY = y + dy - r;
      if (x + dx + r > maxX) maxX = x + dx + r;
      if (y + dy + r > maxY) maxY = y + dy + r;
    }
  }

  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : null;
};
