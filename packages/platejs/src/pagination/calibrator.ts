import { type Descendant, getPlainText, isElementNode } from '../core';
import {
  type EstimateBlockContext,
  estimateBlockHeight,
  measureWeightedTextUnits,
} from './estimate';
import type { BlockFlowHints } from './flow-types';

interface CalibratedTypeMetrics {
  readonly charsPerLine: number;
  readonly lineHeightPx: number;
  readonly marginBottomPx: number;
  readonly marginTopPx: number;
}

interface BlockHeightSample {
  readonly blockType: string;
  readonly heightPx: number;
  readonly lineCount: number;
  readonly marginBottomPx: number;
  readonly marginTopPx: number;
  readonly weightedUnits: number;
  readonly widthBucket: number;
}

export interface BlockHeightCalibrator {
  readonly isFrozen: () => boolean;
  readonly observe: (sample: BlockHeightSample) => void;
  readonly reset: () => void;
  readonly resolve: (
    blockType: string,
    widthBucket: number
  ) => CalibratedTypeMetrics | undefined;
}

interface EstimatedBlockMetrics {
  readonly flowHints: BlockFlowHints;
  readonly height: number;
  readonly marginBottom: number;
  readonly marginTop: number;
  readonly splittable: boolean;
  readonly syntheticLineHeight?: number;
}

const FREEZE_SAMPLE_COUNT = 32;
const NON_SPLITTABLE_TYPES = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'horizontal_rule',
  'hr',
  'image',
  'img',
  'media',
  'page_break',
  'section_break',
  'table',
  'video',
]);

interface BucketAccum {
  lineHeightSum: number;
  lineSumAdj: number;
  marginBottomSum: number;
  marginTopSum: number;
  samples: number;
  unitSum: number;
}

/** Unbiased online block-height calibrator (`sum(U) / sum(L - 0.5)`), frozen after bootstrap. */
export function createBlockHeightCalibrator(): BlockHeightCalibrator {
  const buckets = new Map<string, BucketAccum>();
  let totalMultiLineSamples = 0;
  let frozen = false;

  return {
    isFrozen: () => frozen,
    observe: (sample) => {
      if (frozen || sample.lineCount < 2 || sample.heightPx <= 0) return;
      const key = `${sample.blockType}:${sample.widthBucket}`;
      let acc = buckets.get(key);
      if (!acc) {
        acc = {
          lineHeightSum: 0,
          lineSumAdj: 0,
          marginBottomSum: 0,
          marginTopSum: 0,
          samples: 0,
          unitSum: 0,
        };
        buckets.set(key, acc);
      }
      acc.unitSum += Math.max(0, sample.weightedUnits);
      acc.lineSumAdj += Math.max(0.5, sample.lineCount - 0.5);
      acc.lineHeightSum += sample.heightPx / sample.lineCount;
      acc.marginTopSum += Math.max(0, sample.marginTopPx);
      acc.marginBottomSum += Math.max(0, sample.marginBottomPx);
      acc.samples += 1;
      totalMultiLineSamples += 1;
      if (totalMultiLineSamples >= FREEZE_SAMPLE_COUNT) frozen = true;
    },
    reset: () => {
      buckets.clear();
      totalMultiLineSamples = 0;
      frozen = false;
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
  };
}

/** Reads pagination flow hints directly from an AST block node (works for unmounted blocks). */
export function readAstBlockFlowHints(node: Descendant): BlockFlowHints {
  if (!isElementNode(node)) return {};
  const rec = node as Readonly<Record<string, unknown>>;
  const isHeading =
    node.type === 'heading' ||
    (node.type.length === 2 &&
      node.type.startsWith('h') &&
      node.type[1] >= '1' &&
      node.type[1] <= '6');
  return {
    ...(rec.keepLinesTogether === true ? { keepLinesTogether: true } : {}),
    ...(rec.keepWithNext === true || (isHeading && rec.keepWithNext !== false)
      ? { keepWithNext: true }
      : {}),
    ...(rec.pageBreakAfter === true ? { pageBreakAfter: true } : {}),
    ...(rec.pageBreakBefore === true || node.type === 'page_break'
      ? { pageBreakBefore: true }
      : {}),
    ...(rec.widowControl === false ? { widowControl: false } : {}),
  };
}

/** Estimates natural height, splittability, line pitch, and AST flow hints for an unmounted block. */
export function estimateBlockMetrics(
  node: Descendant,
  ctx: EstimateBlockContext,
  calibrator?: BlockHeightCalibrator
): EstimatedBlockMetrics {
  const flowHints = readAstBlockFlowHints(node);
  const blockType = isElementNode(node) ? node.type : 'p';
  const cols = Math.max(1, Math.floor(ctx.columnCount ?? 1));
  const colW = Math.max(
    80,
    (ctx.contentWidthPx - (cols - 1) * Math.max(0, ctx.columnGapPx ?? 24)) /
      cols
  );
  const widthBucket = Math.round(colW / 16);
  const splittable =
    !NON_SPLITTABLE_TYPES.has(blockType) && !flowHints.keepLinesTogether;
  const cal = calibrator?.resolve(blockType, widthBucket);

  if (
    cal &&
    splittable &&
    blockType !== 'code_block' &&
    blockType !== 'code-block'
  ) {
    const units = measureWeightedTextUnits(getPlainText([node]));
    const lines = Math.max(1, Math.ceil(units / cal.charsPerLine));
    const height = Math.max(cal.lineHeightPx, lines * cal.lineHeightPx);
    return {
      flowHints,
      height,
      marginBottom: cal.marginBottomPx,
      marginTop: cal.marginTopPx,
      splittable: lines > 1,
      ...(lines > 1 ? { syntheticLineHeight: cal.lineHeightPx } : {}),
    };
  }

  const height = estimateBlockHeight(node, ctx);
  const baseFont = Math.max(8, ctx.baseFontSizePx ?? 16);
  const baseLine = Math.max(12, ctx.baseLineHeightPx ?? baseFont * 1.5);
  const canSplit = splittable && height > baseLine * 1.5;
  return {
    flowHints,
    height,
    marginBottom: 0,
    marginTop: 0,
    splittable: canSplit,
    ...(canSplit ? { syntheticLineHeight: baseLine } : {}),
  };
}
