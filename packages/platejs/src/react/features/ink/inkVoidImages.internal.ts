import type { Node } from '../../../facade';
import type { InkCopy, InkMark, InkSample } from '../../../features/ink/lib';
import { alignClusterPlacements } from '../../../features/ink/lib/inkCluster.internal';
import {
  type InkLiveBlock,
  placeMark,
} from '../../../features/ink/lib/inkMatch.internal';
import {
  paperColor,
  safeMediaBasename,
} from '../../../features/ink/lib/inkSvg.internal';
import type { Editor } from '../../core';
import {
  type InkLayerOrigin,
  inkVoidBlockOf,
  inkVoidBoxOf,
} from './inkMeasure.internal';
import { inkOutlinePoints, inkStrokeOutlinesPoints } from './inkPaint.internal';

export type CapturedVoidMedia = Readonly<{
  height: number;
  image?: HTMLCanvasElement;
  label: string;
  left: number;
  metadata: string;
  top: number;
  width: number;
}>;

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

export const voidLiveOf = (
  schema: Editor['read']['schema'],
  node: Node,
  element: Element,
  origin: InkLayerOrigin
): InkLiveBlock | undefined => {
  if (!inkVoidBlockOf(schema, node)) return undefined;

  const box = inkVoidBoxOf(element, origin);

  return (
    box && {
      box,
      line: () => undefined,
      measure: () => undefined,
      text: '',
    }
  );
};

export const buildPassageFrameBounds = <TRun>({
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
  voidMedia?: CapturedVoidMedia;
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
    ...(voidMedia ? { voidMedia } : {}),
    voids,
  };
};

const findVisibleMediaImage = (
  element: Element,
  doc: Document
): HTMLImageElement | undefined => {
  const win = doc.defaultView;
  let best: HTMLImageElement | undefined;
  let bestArea = -1;

  for (const img of element.querySelectorAll('img')) {
    if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
      continue;
    }
    if (img.hidden || img.getAttribute('aria-hidden') === 'true') continue;

    const style = win?.getComputedStyle(img);

    if (
      style &&
      (style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number.parseFloat(style.opacity) === 0)
    ) {
      continue;
    }

    const rect = img.getBoundingClientRect();
    const area =
      rect.width > 0 && rect.height > 0
        ? rect.width * rect.height
        : img.naturalWidth * img.naturalHeight;

    if (area > bestArea) {
      best = img;
      bestArea = area;
    }
  }

  return best;
};

const extractReadableImageCanvas = (
  img: HTMLImageElement | undefined,
  doc: Document,
  width: number,
  height: number
): HTMLCanvasElement | undefined => {
  if (!img) return undefined;

  const scratch = doc.createElement('canvas');

  scratch.width = Math.max(1, Math.round(width));
  scratch.height = Math.max(1, Math.round(height));

  const ctx = scratch.getContext('2d');

  if (!ctx) {
    scratch.width = 0;
    scratch.height = 0;

    return undefined;
  }

  try {
    ctx.drawImage(img, 0, 0, scratch.width, scratch.height);
    // 1x1 pixel readback probes CORS taint without encoding a full PNG.
    ctx.getImageData(0, 0, 1, 1);

    return scratch;
  } catch {
    scratch.width = 0;
    scratch.height = 0;

    return undefined;
  }
};

const captureVoidMedia = (
  element: Element,
  node: Node,
  doc: Document,
  box: InkLiveBlock['box'],
  capturePixels: boolean
): CapturedVoidMedia => {
  const record = node as Readonly<Record<string, unknown>>;
  const visibleImg = findVisibleMediaImage(element, doc);
  const imgAlt = visibleImg?.getAttribute('alt')?.trim();
  const label =
    imgAlt ||
    (typeof record.alt === 'string' && record.alt.trim()) ||
    (typeof record.name === 'string' && record.name.trim()) ||
    (typeof record.title === 'string' && record.title.trim()) ||
    (typeof record.type === 'string' && record.type.trim()) ||
    'media';
  const basename = safeMediaBasename(record.url);
  const dims = `${Math.round(box.width)}x${Math.round(box.height)}`;
  const metadata = [basename, dims].filter(Boolean).join(' · ');
  const image = capturePixels
    ? extractReadableImageCanvas(visibleImg, doc, box.width, box.height)
    : undefined;

  return {
    height: box.height,
    ...(image ? { image } : {}),
    label,
    left: box.left,
    metadata,
    top: box.top,
    width: box.width,
  };
};

const buildVoidPassageFrame = ({
  blockId,
  cropPadding,
  doc,
  element,
  maxSide,
  node,
  resolvedMarks,
  voidLive,
}: Readonly<{
  blockId: string;
  cropPadding: number;
  doc: Document;
  element: Element;
  maxSide: number;
  node: Node;
  resolvedMarks: ReadonlyArray<
    Readonly<{ copies: readonly InkCopy[]; mark: InkMark }>
  >;
  voidLive: InkLiveBlock;
}>) => {
  const placed: PlacedImageMark[] = [];

  for (const { copies, mark } of resolvedMarks) {
    const placement = placeMark({
      copies,
      live: copies.map((c) => (c.block === blockId ? voidLive : undefined)),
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
      ...(placement.strokes ? { strokes: placement.strokes } : {}),
    });
  }

  const baseFrame = buildPassageFrameBounds({
    blockId,
    cropPadding,
    initialBounds: [
      voidLive.box.left,
      voidLive.box.top,
      voidLive.box.left + voidLive.box.width,
      voidLive.box.top + voidLive.box.height,
    ],
    placedMarks: placed,
    runs: [],
    voids: {},
  });

  if (!baseFrame || baseFrame.marks.length === 0) return null;
  if (Math.max(baseFrame.cssWidth, baseFrame.cssHeight) > maxSide) return null;

  const voidMedia = captureVoidMedia(element, node, doc, voidLive.box, true);

  return {
    ...baseFrame,
    driftedActiveCount: 0,
    voidMedia,
    voids: { 0: voidMedia.label },
  };
};

export const captureVoidPassage = ({
  blockId,
  cropPadding,
  doc,
  element,
  maxSide,
  node,
  passageMarks,
  priorMarkIds,
  read,
  schema,
  blockOrigin,
}: Readonly<{
  blockId: string;
  blockOrigin: InkLayerOrigin;
  cropPadding: number;
  doc: Document;
  element: Element;
  maxSide: number;
  node: Node;
  passageMarks: ReadonlyArray<Readonly<{ id: string }>>;
  priorMarkIds: ReadonlySet<string>;
  read: Readonly<{
    copy: (id: string) => InkCopy | undefined;
    mark: (id: string) => InkMark | undefined;
  }>;
  schema: Editor['read']['schema'];
}>) => {
  const voidLive = voidLiveOf(schema, node, element, blockOrigin);

  if (!voidLive) return null;

  const resolvedMarks = passageMarks.flatMap((entry) => {
    const mark = read.mark(entry.id);

    if (!mark) return [];

    const copies = mark.blocks.flatMap((block) => {
      const copy = read.copy(block.copy);

      return copy ? [copy] : [];
    });

    return copies.length === mark.blocks.length ? [{ copies, mark }] : [];
  });
  const frame = buildVoidPassageFrame({
    blockId,
    cropPadding,
    doc,
    element,
    maxSide,
    node,
    resolvedMarks,
    voidLive,
  });

  if (!frame) return null;

  const longSide = Math.max(frame.cssWidth, frame.cssHeight);

  if (longSide > maxSide) return null;

  const scale: 1 | 2 = longSide * 2 <= maxSide ? 2 : 1;

  return {
    doc,
    frames: [frame],
    height: Math.round(frame.cssHeight * scale),
    priorMarkIds,
    scale,
    width: Math.round(frame.cssWidth * scale),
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

export const paintVoidMedia = (
  ctx: CanvasRenderingContext2D,
  media: CapturedVoidMedia,
  x: number,
  y: number,
  fallbackFill: string,
  textColor: string
) => {
  if (media.image) {
    ctx.drawImage(media.image, x, y, media.width, media.height);
    ctx.save();
    ctx.strokeStyle = '#d1d5db';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, media.width, media.height);
    ctx.restore();

    return;
  }

  ctx.fillStyle = fallbackFill;
  ctx.fillRect(x, y, media.width, media.height);
  ctx.save();
  ctx.strokeStyle = '#d1d5db';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, media.width, media.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillStyle = textColor;
  ctx.fillText(
    media.label,
    x + media.width / 2,
    y + media.height / 2 - (media.metadata ? 9 : 0)
  );
  if (media.metadata) {
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = '#6b7280';
    ctx.fillText(
      media.metadata,
      x + media.width / 2,
      y + media.height / 2 + 11
    );
  }
  ctx.restore();
};
