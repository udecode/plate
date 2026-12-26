import { type Descendant, getPlainText, isElementNode } from '../core';

/** Layout metrics context for Frame-0 structure/script/width-aware height estimation. */
export interface EstimateBlockContext {
  readonly baseFontSizePx?: number;
  readonly baseLineHeightPx?: number;
  readonly columnCount?: number;
  readonly columnGapPx?: number;
  readonly contentWidthPx: number;
}

const quantizeHalfPx = (value: number): number =>
  Math.max(0, Math.round(value * 2) / 2);

const isWideCodePoint = (code: number): boolean =>
  (code >= 0x11_00 && code <= 0x11_5f) ||
  (code >= 0x2e_80 && code <= 0x9f_ff) ||
  (code >= 0xac_00 && code <= 0xd7_a3) ||
  (code >= 0xf9_00 && code <= 0xfa_ff) ||
  (code >= 0xfe_10 && code <= 0xfe_6f) ||
  (code >= 0xff_00 && code <= 0xff_60) ||
  (code >= 0x2_00_00 && code <= 0x2_ff_fd);

/** Computes effective Latin-equivalent character units accounting for CJK (~1.95x). */
export function measureWeightedTextUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff && i + 1 < text.length) {
      const full = text.codePointAt(i) ?? code;
      units += isWideCodePoint(full) ? 1.95 : 1.7;
      i += 1;
      continue;
    }
    units += isWideCodePoint(code) ? 1.95 : 1;
  }
  return units;
}

const HEADING_FONT_SCALE: Readonly<Record<string, number>> = {
  h1: 2,
  h2: 1.5,
  h3: 1.25,
  h4: 1.125,
  h5: 1,
  h6: 0.95,
};

/**
 * Estimates a block's gapless natural height in CSS px before DOM mounting.
 * Accounts for section column width, CJK/wide-script glyphs (~1.95x), headings,
 * explicit newlines in code blocks, table rows/columns, and image aspect ratios.
 */
export function estimateBlockHeight(
  node: Descendant,
  ctx: EstimateBlockContext
): number {
  const baseFont = Math.max(8, ctx.baseFontSizePx ?? 16);
  const baseLine = Math.max(12, ctx.baseLineHeightPx ?? baseFont * 1.5);
  const cols = Math.max(1, Math.floor(ctx.columnCount ?? 1));
  const gap = Math.max(0, ctx.columnGapPx ?? 24);
  const colWidth = Math.max(80, (ctx.contentWidthPx - (cols - 1) * gap) / cols);

  if (!isElementNode(node)) {
    const units = measureWeightedTextUnits(node.text);
    const charsPerLine = Math.max(8, colWidth / (baseFont * 0.54));
    const lines = Math.max(1, Math.ceil(units / charsPerLine));
    return quantizeHalfPx(lines * baseLine);
  }

  const { type } = node;

  if (type === 'page_break' || type === 'section_break') {
    return 0;
  }

  if (type === 'hr' || type === 'horizontal_rule') {
    return quantizeHalfPx(baseLine);
  }

  if (
    type === 'img' ||
    type === 'image' ||
    type === 'media' ||
    type === 'video'
  ) {
    const rawW =
      typeof node.width === 'number' && node.width > 0 ? node.width : colWidth;
    const rawH =
      typeof node.height === 'number' && node.height > 0 ? node.height : 0;
    if (rawH > 0) {
      const clampedW = Math.min(colWidth, rawW);
      return quantizeHalfPx(rawH * (clampedW / rawW) + 12);
    }
    return quantizeHalfPx(Math.min(colWidth * 0.5625, 360) + 12);
  }

  if (type === 'table') {
    const rows = Array.isArray(node.children) ? node.children : [];
    if (rows.length === 0) return quantizeHalfPx(baseLine + 16);
    let total = 12;
    for (const row of rows) {
      if (!isElementNode(row) || !Array.isArray(row.children)) {
        total += baseLine + 12;
        continue;
      }
      const cellCount = Math.max(1, row.children.length);
      const cellWidth = Math.max(48, (colWidth - cellCount * 16) / cellCount);
      const charsPerCellLine = Math.max(6, cellWidth / (baseFont * 0.55));
      let maxCellLines = 1;
      for (const cell of row.children) {
        const units = measureWeightedTextUnits(getPlainText([cell]));
        const lines = Math.max(1, Math.ceil(units / charsPerCellLine));
        if (lines > maxCellLines) maxCellLines = lines;
      }
      total += maxCellLines * baseLine + 14;
    }
    return quantizeHalfPx(total);
  }

  if (type === 'code_block' || type === 'code-block') {
    const text = getPlainText([node]);
    const explicitLines = Math.max(1, text.split('\n').length);
    const codeLineH = Math.max(14, baseFont * 0.875 * 1.45);
    return quantizeHalfPx(explicitLines * codeLineH + 28);
  }

  if (type === 'blockquote' || type === 'callout') {
    const innerCtx: EstimateBlockContext = {
      ...ctx,
      columnCount: 1,
      contentWidthPx: Math.max(80, colWidth - 32),
    };
    let sum = 16;
    for (const child of node.children) {
      sum += estimateBlockHeight(child, innerCtx);
    }
    return quantizeHalfPx(Math.max(baseLine + 16, sum));
  }

  const headingScale =
    HEADING_FONT_SCALE[type] ??
    (type === 'heading' && typeof node.level === 'number'
      ? HEADING_FONT_SCALE[`h${node.level}`]
      : undefined);

  const fontSize = headingScale ? baseFont * headingScale : baseFont;
  const lineHeight = headingScale ? fontSize * 1.3 : baseLine;
  const verticalPad = headingScale ? fontSize * 0.75 : 8;
  const charsPerLine = Math.max(8, colWidth / (fontSize * 0.54));
  const text = getPlainText([node]);
  const units = measureWeightedTextUnits(text);
  const lines = Math.max(1, Math.ceil(units / charsPerLine));

  return quantizeHalfPx(lines * lineHeight + verticalPad);
}
