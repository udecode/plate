import type { Descendant, Element, Text } from '../../interfaces';

export interface WrapOracleMetrics {
  readonly baseFontSizePx?: number;
  readonly font?: string;
  readonly lineHeightPx?: number;
  readonly verticalChromePx?: number;
}

export interface WrapOracle {
  readonly clearCache: () => void;
  readonly estimateBlockHeight: (
    node: Descendant,
    contentWidthPx: number
  ) => number;
  readonly setMetrics: (metrics: WrapOracleMetrics) => void;
  readonly usesCanvas: boolean;
}

const DEFAULT_FONT =
  '16px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
const DEFAULT_FONT_SIZE_PX = 16;
const DEFAULT_LINE_HEIGHT_PX = 24;
const DEFAULT_VERTICAL_CHROME_PX = 8;

const HEADING_SCALES: Readonly<Record<number, number>> = {
  1: 2,
  2: 1.5,
  3: 1.25,
  4: 1.1,
  5: 1,
  6: 0.9,
};

const isEl = (n: unknown): n is Element =>
  typeof n === 'object' && n !== null && Array.isArray((n as Element).children);

const isTx = (n: unknown): n is Text =>
  typeof n === 'object' && n !== null && typeof (n as Text).text === 'string';

const tryCreateMeasureContext = (
  font: string
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null => {
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(1, 1);
      const ctx = canvas.getContext('2d');

      if (ctx) {
        ctx.font = font;

        return ctx;
      }
    }
  } catch {
    // Fall through to HTMLCanvasElement / headless fallback.
  }
  try {
    if (typeof document !== 'undefined') {
      const ua =
        document.defaultView?.navigator?.userAgent ??
        (typeof navigator !== 'undefined' ? navigator.userAgent : '');

      if (!ua.includes('jsdom')) {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');

        if (ctx) {
          ctx.font = font;

          return ctx;
        }
      }
    }
  } catch {
    // Headless environment without Canvas 2D falls back to deterministic metrics.
  }

  return null;
};

/**
 * Deterministic glyph width multiplier relative to fontSizePx when Canvas
 * `measureText` is unavailable (JSDOM / SSR / headless Node).
 */
const fallbackCharFactor = (code: number): number => {
  if (code === 32) return 0.28;
  if (
    code === 105 ||
    code === 108 ||
    code === 73 ||
    code === 106 ||
    code === 116 ||
    code === 102 ||
    code === 46 ||
    code === 44 ||
    code === 58 ||
    code === 59 ||
    code === 33 ||
    code === 124
  ) {
    return 0.3;
  }
  if (code === 109 || code === 119 || code === 77 || code === 87) return 0.85;
  if (code >= 65 && code <= 90) return 0.68;
  if (code >= 0x4e_00 && code <= 0x9f_ff) return 1;
  if (code > 0x7f) return 0.65;

  return 0.54;
};

const extractBlockPlainText = (node: Descendant): string => {
  if (isTx(node)) return node.text;
  if (!isEl(node)) return '';
  const kids = node.children;

  if (kids.length === 1 && isTx(kids[0])) return kids[0].text;
  let out = '';

  for (const child of kids) {
    out += extractBlockPlainText(child);
  }

  return out;
};

/**
 * Pretext-style off-DOM Canvas `measureText` wrap oracle.
 * Zero synchronous DOM layout reads; caches per-ASCII glyph widths for O(text.length)
 * line-wrap estimation and falls back cleanly in JSDOM/Node without Canvas.
 */
export const createWrapOracle = (
  initialMetrics: WrapOracleMetrics = {}
): WrapOracle => {
  let font = initialMetrics.font ?? DEFAULT_FONT;
  let baseFontSizePx = initialMetrics.baseFontSizePx ?? DEFAULT_FONT_SIZE_PX;
  let lineHeightPx = initialMetrics.lineHeightPx ?? DEFAULT_LINE_HEIGHT_PX;
  let verticalChromePx =
    initialMetrics.verticalChromePx ?? DEFAULT_VERTICAL_CHROME_PX;

  let ctx = tryCreateMeasureContext(font);
  const asciiWidths = new Float32Array(128);
  let asciiReady = false;

  const ensureAsciiTable = (): void => {
    if (asciiReady) return;
    asciiReady = true;
    if (ctx) {
      ctx.font = font;
      for (let c = 32; c < 127; c += 1) {
        const w = ctx.measureText(String.fromCharCode(c)).width;

        asciiWidths[c] = w > 0 ? w : baseFontSizePx * fallbackCharFactor(c);
      }
    } else {
      for (let c = 32; c < 127; c += 1) {
        asciiWidths[c] = baseFontSizePx * fallbackCharFactor(c);
      }
    }
    asciiWidths[9] = asciiWidths[32] * 4;
  };

  const measureCharWidth = (code: number, scale: number): number => {
    if (code < 127) {
      return (code >= 32 || code === 9 ? asciiWidths[code] : 0) * scale;
    }
    if (ctx) {
      const w = ctx.measureText(String.fromCodePoint(code)).width;

      if (w > 0) return w * scale;
    }

    return baseFontSizePx * fallbackCharFactor(code) * scale;
  };

  const countWrappedLines = (
    text: string,
    maxWidthPx: number,
    scale: number
  ): number => {
    if (text.length === 0) return 1;
    ensureAsciiTable();
    const limit = Math.max(maxWidthPx, 40);
    let lines = 1;
    let lineWidth = 0;
    let wordWidth = 0;
    let hasWordOnLine = false;

    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);

      if (code === 10) {
        lines += 1;
        lineWidth = 0;
        wordWidth = 0;
        hasWordOnLine = false;
        continue;
      }

      const w = measureCharWidth(code, scale);

      if (code === 32 || code === 9) {
        if (lineWidth + wordWidth > limit && hasWordOnLine) {
          lines += 1;
          lineWidth = wordWidth + w;
        } else {
          lineWidth += wordWidth + w;
        }
        wordWidth = 0;
        hasWordOnLine = true;
      } else {
        wordWidth += w;
        if (wordWidth > limit) {
          // Hard break an unbreakable token wider than the container.
          if (hasWordOnLine && lineWidth > 0) {
            lines += 1;
            lineWidth = 0;
          }
          lines += 1;
          wordWidth = w;
          hasWordOnLine = false;
        } else if (lineWidth + wordWidth > limit && hasWordOnLine) {
          lines += 1;
          lineWidth = 0;
          hasWordOnLine = false;
        }
      }
    }

    if (lineWidth + wordWidth > limit && hasWordOnLine) {
      lines += 1;
    }

    return lines;
  };

  const estimateBlockHeight = (
    node: Descendant,
    contentWidthPx: number
  ): number => {
    const rec = node as unknown as Record<string, unknown>;
    const { type } = rec;

    if (type === 'table' && isEl(node)) {
      const rows = Math.max(1, node.children.length);

      return Math.ceil(rows * (lineHeightPx + 12) + verticalChromePx);
    }

    if (type === 'codeBlock' || type === 'code_block') {
      const text = extractBlockPlainText(node);
      const lines = countWrappedLines(
        text,
        Math.max(80, contentWidthPx - 24),
        0.92
      );

      return Math.ceil(lines * (lineHeightPx * 0.9) + verticalChromePx + 16);
    }

    let scale = 1;

    if (type === 'heading') {
      const lvl = Math.min(6, Math.max(1, Number(rec.level) || 1));

      scale = HEADING_SCALES[lvl] ?? 1;
    } else if (
      type === 'h1' ||
      type === 'h2' ||
      type === 'h3' ||
      type === 'h4' ||
      type === 'h5' ||
      type === 'h6'
    ) {
      scale = HEADING_SCALES[Number((type as string)[1])] ?? 1;
    }

    const text = extractBlockPlainText(node);
    const lines = countWrappedLines(text, contentWidthPx, scale);

    return Math.ceil(lines * lineHeightPx * scale + verticalChromePx);
  };

  return {
    clearCache: () => {
      asciiReady = false;
    },
    estimateBlockHeight,
    setMetrics: (next: WrapOracleMetrics) => {
      const {
        baseFontSizePx: nextFontSizePx,
        font: nextFont,
        lineHeightPx: nextLineHeightPx,
        verticalChromePx: nextVerticalChromePx,
      } = next;

      if (nextFont !== undefined && nextFont !== font) {
        font = nextFont;
        ctx = tryCreateMeasureContext(font);
        asciiReady = false;
      }
      if (nextFontSizePx !== undefined && nextFontSizePx !== baseFontSizePx) {
        baseFontSizePx = nextFontSizePx;
        asciiReady = false;
      }
      if (nextLineHeightPx !== undefined) {
        lineHeightPx = nextLineHeightPx;
      }
      if (nextVerticalChromePx !== undefined) {
        verticalChromePx = nextVerticalChromePx;
      }
    },
    get usesCanvas(): boolean {
      return ctx !== null;
    },
  };
};
