import { isElementNode, isTextNode, type NodeJSON } from '../core';
import type { BlockFlowHints } from './flow-types';

const getPlainText = (nodes: readonly NodeJSON[]): string => {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) out += node.text;
    else out += getPlainText(node.children);
  }
  return out;
};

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
const NON_SPLITTABLE_TYPES = new Set(
  'h1 h2 h3 h4 h5 h6 heading horizontal_rule hr image img media page_break sectionBreak section_break table video'.split(
    ' '
  )
);

/** Estimates a block's gapless natural height in CSS px before DOM mounting. */
export function estimateBlockHeight(
  node: NodeJSON,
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
  if (
    type === 'page_break' ||
    type === 'section_break' ||
    type === 'sectionBreak'
  ) {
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
      const nCols = Math.max(1, row.children.length);
      const cpl = Math.max(
        6,
        Math.max(48, (colW - nCols * 16) / nCols) / (baseFont * 0.55)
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

interface CalibratedTypeMetrics {
  readonly charsPerLine: number;
  readonly lineHeightPx: number;
  readonly marginBottomPx: number;
  readonly marginTopPx: number;
}
interface BlockHeightSample {
  readonly blockKey?: string;
  readonly blockType: string;
  readonly heightPx: number;
  readonly lineCount: number;
  readonly marginBottomPx: number;
  readonly marginTopPx: number;
  readonly weightedUnits: number;
  readonly widthBucket: number;
}
export interface BlockHeightCalibrator {
  readonly isBucketFrozen: (blockType: string, widthBucket: number) => boolean;
  readonly observe: (sample: BlockHeightSample) => void;
  readonly reset: () => void;
  readonly resolve: (
    blockType: string,
    widthBucket: number
  ) => CalibratedTypeMetrics | undefined;
  readonly version: () => number;
}
interface EstimatedBlockMetrics {
  readonly flowHints: BlockFlowHints;
  readonly height: number;
  readonly marginBottom: number;
  readonly marginTop: number;
  readonly splittable: boolean;
  readonly syntheticLineHeight?: number;
}
interface BucketAccum {
  frozen: boolean;
  lineHeightSum: number;
  lineSumAdj: number;
  marginBottomSum: number;
  marginTopSum: number;
  samples: number;
  seenKeys: Set<string>;
  unitSum: number;
}

/** Unbiased per-bucket online block-height calibrator (`sum(U) / sum(L - 0.5)`), deduplicated by block key. */
export function createBlockHeightCalibrator(): BlockHeightCalibrator {
  const buckets = new Map<string, BucketAccum>();
  let ver = 0;
  return {
    isBucketFrozen: (blockType, widthBucket) =>
      buckets.get(`${blockType}:${widthBucket}`)?.frozen ?? false,
    observe: (sample) => {
      if (sample.lineCount < 2 || sample.heightPx <= 0) return;
      const key = `${sample.blockType}:${sample.widthBucket}`;
      let acc = buckets.get(key);
      if (!acc) {
        acc = {
          frozen: false,
          lineHeightSum: 0,
          lineSumAdj: 0,
          marginBottomSum: 0,
          marginTopSum: 0,
          samples: 0,
          seenKeys: new Set(),
          unitSum: 0,
        };
        buckets.set(key, acc);
      }
      if (acc.frozen) return;
      if (sample.blockKey !== undefined) {
        if (acc.seenKeys.has(sample.blockKey)) return;
        acc.seenKeys.add(sample.blockKey);
      }
      acc.unitSum += Math.max(0, sample.weightedUnits);
      acc.lineSumAdj += Math.max(0.5, sample.lineCount - 0.5);
      acc.lineHeightSum += sample.heightPx / sample.lineCount;
      acc.marginTopSum += Math.max(0, sample.marginTopPx);
      acc.marginBottomSum += Math.max(0, sample.marginBottomPx);
      acc.samples += 1;
      ver += 1;
      if (acc.samples >= 32) acc.frozen = true;
    },
    reset: () => {
      buckets.clear();
      ver += 1;
    },
    resolve: (blockType, widthBucket) => {
      const acc = buckets.get(`${blockType}:${widthBucket}`);
      if (!acc || acc.samples === 0 || acc.lineSumAdj <= 0) return undefined;
      return {
        charsPerLine: Math.max(8, acc.unitSum / acc.lineSumAdj),
        lineHeightPx: Math.max(12, acc.lineHeightSum / acc.samples),
        marginBottomPx: acc.marginBottomSum / acc.samples,
        marginTopPx: acc.marginTopSum / acc.samples,
      };
    },
    version: () => ver,
  };
}

/** Reads pagination flow hints directly from an AST block node (works for unmounted blocks). */
export function readAstBlockFlowHints(node: NodeJSON): BlockFlowHints {
  if (!isElementNode(node)) return {};
  const rec = node as Readonly<Record<string, unknown>>;
  const isHeading =
    node.type === 'heading' ||
    (node.type.length === 2 &&
      node.type.startsWith('h') &&
      node.type[1] >= '1' &&
      node.type[1] <= '6');
  return {
    ...(rec.columnBreakBefore === true ? { columnBreakBefore: true } : {}),
    ...(rec.keepLinesTogether === true ? { keepLinesTogether: true } : {}),
    ...(rec.keepWithNext === true || (isHeading && rec.keepWithNext !== false)
      ? { keepWithNext: true }
      : {}),
    ...(rec.pageBreakAfter === true || node.type === 'page_break'
      ? { pageBreakAfter: true }
      : {}),
    ...(rec.pageBreakBefore === true ? { pageBreakBefore: true } : {}),
    ...(rec.widowControl === false ? { widowControl: false } : {}),
  };
}

const NODE_ESTIMATE_CACHE = new WeakMap<
  object,
  {
    readonly cal: BlockHeightCalibrator | undefined;
    readonly calRev: number;
    readonly result: EstimatedBlockMetrics;
    readonly widthKey: string;
  }
>();

/** Estimates natural height, splittability, line pitch, and AST flow hints for an unmounted block. */
export function estimateBlockMetrics(
  node: NodeJSON,
  ctx: EstimateBlockContext,
  calibrator?: BlockHeightCalibrator
): EstimatedBlockMetrics {
  const cols = Math.max(1, Math.floor(ctx.columnCount ?? 1));
  const gap = Math.max(0, ctx.columnGapPx ?? 24);
  const widthKey = `${ctx.contentWidthPx}|${cols}|${gap}|${ctx.baseFontSizePx ?? 16}|${ctx.baseLineHeightPx ?? 0}`;
  const calRev = calibrator ? calibrator.version() : 0;
  if (typeof node === 'object' && node !== null) {
    const hit = NODE_ESTIMATE_CACHE.get(node);
    if (
      hit &&
      hit.widthKey === widthKey &&
      hit.cal === calibrator &&
      hit.calRev === calRev
    ) {
      return hit.result;
    }
  }

  const flowHints = readAstBlockFlowHints(node);
  const blockType = isElementNode(node) ? node.type : 'p';
  const colW = Math.max(80, (ctx.contentWidthPx - (cols - 1) * gap) / cols);
  const splittable =
    !NON_SPLITTABLE_TYPES.has(blockType) && !flowHints.keepLinesTogether;
  const cal = calibrator?.resolve(blockType, Math.round(colW / 16));

  let result: EstimatedBlockMetrics;
  if (
    cal &&
    splittable &&
    blockType !== 'code_block' &&
    blockType !== 'code-block'
  ) {
    const lines = Math.max(
      1,
      Math.ceil(
        measureWeightedTextUnits(getPlainText([node])) / cal.charsPerLine
      )
    );
    result = {
      flowHints,
      height: Math.max(cal.lineHeightPx, lines * cal.lineHeightPx),
      marginBottom: cal.marginBottomPx,
      marginTop: cal.marginTopPx,
      splittable: lines > 1,
      ...(lines > 1 ? { syntheticLineHeight: cal.lineHeightPx } : {}),
    };
  } else {
    const height = estimateBlockHeight(node, ctx);
    const baseFont = Math.max(8, ctx.baseFontSizePx ?? 16);
    const baseLine = Math.max(12, ctx.baseLineHeightPx ?? baseFont * 1.5);
    const canSplit = splittable && height > baseLine * 1.5;
    result = {
      flowHints,
      height,
      marginBottom: cal?.marginBottomPx ?? 0,
      marginTop: cal?.marginTopPx ?? 0,
      splittable: canSplit,
      ...(canSplit
        ? { syntheticLineHeight: cal?.lineHeightPx ?? baseLine }
        : {}),
    };
  }
  if (typeof node === 'object' && node !== null) {
    NODE_ESTIMATE_CACHE.set(node, {
      cal: calibrator,
      calRev,
      result,
      widthKey,
    });
  }
  return result;
}
