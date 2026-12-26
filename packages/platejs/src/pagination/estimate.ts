import { type Descendant, getPlainText, isElementNode } from '../core';

/** Layout metrics context for Frame-0 structure/script/width-aware height estimation. */
export interface EstimateBlockContext {
  readonly baseFontSizePx?: number;
  readonly baseLineHeightPx?: number;
  readonly columnCount?: number;
  readonly columnGapPx?: number;
  readonly contentWidthPx: number;
}

const quantizeHalfPx = (v: number) => Math.max(0, Math.round(v * 2) / 2);
const isWideCodePoint = (c: number) =>
  (c >= 0x11_00 && c <= 0x11_5f) ||
  (c >= 0x2e_80 && c <= 0x9f_ff) ||
  (c >= 0xac_00 && c <= 0xd7_a3) ||
  (c >= 0xf9_00 && c <= 0xfa_ff) ||
  (c >= 0xfe_10 && c <= 0xfe_6f) ||
  (c >= 0xff_00 && c <= 0xff_60) ||
  (c >= 0x2_00_00 && c <= 0x2_ff_fd);

/** Computes effective Latin-equivalent character units accounting for CJK (~1.95x). */
export function measureWeightedTextUnits(text: string): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c >= 0xd8_00 && c <= 0xdb_ff && i + 1 < text.length) {
      units += isWideCodePoint(text.codePointAt(i) ?? c) ? 1.95 : 1.7;
      i += 1;
    } else units += isWideCodePoint(c) ? 1.95 : 1;
  }
  return units;
}

const HEADING_SCALE: Readonly<Record<string, number>> = {
  h1: 2,
  h2: 1.5,
  h3: 1.25,
  h4: 1.125,
  h5: 1,
  h6: 0.95,
};

/** Estimates a block's gapless natural height in CSS px before DOM mounting. */
export function estimateBlockHeight(
  node: Descendant,
  ctx: EstimateBlockContext
): number {
  const baseFont = Math.max(8, ctx.baseFontSizePx ?? 16);
  const baseLine = Math.max(12, ctx.baseLineHeightPx ?? baseFont * 1.5);
  const cols = Math.max(1, Math.floor(ctx.columnCount ?? 1));
  const colW = Math.max(
    80,
    (ctx.contentWidthPx - (cols - 1) * Math.max(0, ctx.columnGapPx ?? 24)) /
      cols
  );

  if (!isElementNode(node)) {
    return quantizeHalfPx(
      Math.max(
        1,
        Math.ceil(
          measureWeightedTextUnits(node.text) /
            Math.max(8, colW / (baseFont * 0.54))
        )
      ) * baseLine
    );
  }
  const { type } = node;
  if (type === 'page_break' || type === 'section_break') return 0;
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
      typeof node.width === 'number' && node.width > 0 ? node.width : colW;
    const rawH =
      typeof node.height === 'number' && node.height > 0 ? node.height : 0;
    return quantizeHalfPx(
      (rawH > 0
        ? rawH * (Math.min(colW, rawW) / rawW)
        : Math.min(colW * 0.5625, 360)) + 12
    );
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
      const cpl = Math.max(
        6,
        Math.max(
          48,
          (colW - Math.max(1, row.children.length) * 16) /
            Math.max(1, row.children.length)
        ) /
          (baseFont * 0.55)
      );
      let maxL = 1;
      for (const cell of row.children) {
        maxL = Math.max(
          maxL,
          Math.ceil(measureWeightedTextUnits(getPlainText([cell])) / cpl)
        );
      }
      total += maxL * baseLine + 14;
    }
    return quantizeHalfPx(total);
  }
  if (type === 'code_block' || type === 'code-block') {
    return quantizeHalfPx(
      Math.max(1, getPlainText([node]).split('\n').length) *
        Math.max(14, baseFont * 0.875 * 1.45) +
        28
    );
  }
  if (type === 'blockquote' || type === 'callout') {
    const inner: EstimateBlockContext = {
      ...ctx,
      columnCount: 1,
      contentWidthPx: Math.max(80, colW - 32),
    };
    return quantizeHalfPx(
      Math.max(
        baseLine + 16,
        node.children.reduce((s, c) => s + estimateBlockHeight(c, inner), 16)
      )
    );
  }

  const scale =
    HEADING_SCALE[type] ??
    (type === 'heading' && typeof node.level === 'number'
      ? HEADING_SCALE[`h${node.level}`]
      : undefined);
  const font = scale ? baseFont * scale : baseFont;
  const lh = scale ? font * 1.3 : baseLine;
  const lines = Math.max(
    1,
    Math.ceil(
      measureWeightedTextUnits(getPlainText([node])) /
        Math.max(8, colW / (font * 0.54))
    )
  );
  return quantizeHalfPx(lines * lh + (scale ? font * 0.75 : 8));
}
