import type { InkCopy, InkMark, InkSample } from '../../../features/ink/lib';
import { alignClusterPlacements } from '../../../features/ink/lib/inkCluster.internal';
import { paperColor } from '../../../features/ink/lib/inkSvg.internal';
import { inkOutlinePoints, inkStrokeOutlinesPoints } from './inkPaint.internal';

export type DrawableMark = Readonly<{
  bounds: readonly [minX: number, minY: number, maxX: number, maxY: number];
  dx: number;
  dy: number;
  mark: InkMark;
  outlines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}>;

export type PlacedImageMark = {
  copies: readonly InkCopy[];
  drifted?: true;
  dx: number;
  dy: number;
  mark: InkMark;
  resynthesized?: true;
  strokes?: ReadonlyArray<readonly InkSample[]>;
  wrapSplit?: true;
};

export const resolveVoidCanvasScale = (
  cssWidth: number,
  cssHeight: number,
  maxSide: number
): number => {
  const longSide = Math.max(1, cssWidth, cssHeight);

  if (longSide > maxSide) return maxSide / longSide;

  return longSide * 2 <= maxSide ? 2 : 1;
};

const buildDrawableMarks = (
  placed: PlacedImageMark[],
  blockId: string,
  priorMarkIds?: ReadonlySet<string>
): Readonly<{
  driftedActiveCount: number;
  marks: DrawableMark[];
}> => {
  const copiesByMark = new Map<string, readonly InkCopy[]>(
    placed.map((item) => [item.mark.id, item.copies])
  );

  alignClusterPlacements(
    placed,
    (mark) => copiesByMark.get(mark.id) ?? [],
    blockId
  );

  const marks: DrawableMark[] = [];
  let driftedActiveCount = 0;

  for (const item of placed) {
    if (
      priorMarkIds &&
      (item.drifted || item.resynthesized) &&
      !priorMarkIds.has(item.mark.id)
    ) {
      driftedActiveCount += 1;
    }

    const outlines = (
      item.strokes
        ? inkStrokeOutlinesPoints(item.mark.brush, item.strokes)
        : [inkOutlinePoints(item.mark)]
    ).filter((poly) => poly.length > 0);

    if (outlines.length === 0) continue;

    let mMinX = Number.POSITIVE_INFINITY;
    let mMinY = Number.POSITIVE_INFINITY;
    let mMaxX = Number.NEGATIVE_INFINITY;
    let mMaxY = Number.NEGATIVE_INFINITY;

    for (const outline of outlines) {
      for (const [x, y] of outline) {
        const lx = x + item.dx;
        const ly = y + item.dy;

        mMinX = Math.min(mMinX, lx);
        mMinY = Math.min(mMinY, ly);
        mMaxX = Math.max(mMaxX, lx);
        mMaxY = Math.max(mMaxY, ly);
      }
    }

    marks.push({
      bounds: [mMinX, mMinY, mMaxX, mMaxY],
      dx: item.dx,
      dy: item.dy,
      mark: item.mark,
      outlines,
    });
  }

  return { driftedActiveCount, marks };
};

export const buildPassageFrameBounds = <TRun, TVoidMedia = undefined>({
  blockId,
  cropPadding,
  initialBounds,
  placedMarks,
  priorMarkIds,
  runs,
  voidMedia,
  voids,
}: Readonly<{
  blockId: string;
  cropPadding: number;
  initialBounds: readonly [
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
  ];
  placedMarks: PlacedImageMark[];
  priorMarkIds?: ReadonlySet<string>;
  runs: readonly TRun[];
  voidMedia?: TVoidMedia;
  voids: Record<number, string>;
}>) => {
  const { driftedActiveCount, marks } = buildDrawableMarks(
    placedMarks,
    blockId,
    priorMarkIds
  );
  let [minX, minY, maxX, maxY] = initialBounds;

  for (const { bounds } of marks) {
    minX = Math.min(minX, bounds[0]);
    minY = Math.min(minY, bounds[1]);
    maxX = Math.max(maxX, bounds[2]);
    maxY = Math.max(maxY, bounds[3]);
  }
  if (
    !Number.isFinite(minX) ||
    !Number.isFinite(minY) ||
    !Number.isFinite(maxX) ||
    !Number.isFinite(maxY)
  ) {
    return null;
  }

  return {
    cropLeft: minX - cropPadding,
    cropTop: minY - cropPadding,
    cssHeight: Math.max(1, Math.ceil(maxY - minY + cropPadding * 2)),
    cssWidth: Math.max(1, Math.ceil(maxX - minX + cropPadding * 2)),
    driftedActiveCount,
    marks,
    runs,
    ...(voidMedia !== undefined ? { voidMedia } : {}),
    voids,
  };
};

export const paintInkMarks = (
  ctx: CanvasRenderingContext2D,
  cropLeft: number,
  cropTop: number,
  marks: readonly DrawableMark[],
  priorMarkIds: ReadonlySet<string>,
  priorOpacity: number,
  yOffset: number
) => {
  const ordered = [
    ...marks.filter((item) => priorMarkIds.has(item.mark.id)),
    ...marks.filter((item) => !priorMarkIds.has(item.mark.id)),
  ];

  for (const { dx, dy, mark, outlines } of ordered) {
    const shiftX = dx - cropLeft;
    const shiftY = dy - cropTop + yOffset;
    const isPrior = priorMarkIds.has(mark.id);

    ctx.save();
    if (mark.brush.opacity < 1) {
      ctx.globalCompositeOperation = 'multiply';
    }
    ctx.fillStyle = paperColor(mark.brush.color, mark.brush.opacity);
    ctx.globalAlpha = isPrior
      ? mark.brush.opacity * priorOpacity
      : mark.brush.opacity;
    for (const outline of outlines) {
      if (outline.length === 0) continue;
      ctx.beginPath();
      ctx.moveTo(outline[0][0] + shiftX, outline[0][1] + shiftY);
      for (let index = 1; index < outline.length; index += 1) {
        ctx.lineTo(outline[index][0] + shiftX, outline[index][1] + shiftY);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }
};
