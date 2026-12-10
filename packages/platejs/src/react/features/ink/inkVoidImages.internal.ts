import type { Node } from '../../../facade';
import type { InkCopy, InkMark } from '../../../features/ink/lib';
import {
  type InkLiveBlock,
  placeMark,
} from '../../../features/ink/lib/inkMatch.internal';
import { safeMediaBasename } from '../../../features/ink/lib/inkSvg.internal';
import type { Editor } from '../../core';
import {
  type PlacedImageMark,
  buildPassageFrameBounds,
  resolveVoidCanvasScale,
} from './inkCanvasPaint.internal';
import {
  type InkLayerOrigin,
  inkVoidBlockOf,
  inkVoidBoxOf,
} from './inkMeasure.internal';

export type CapturedVoidMedia = Readonly<{
  height: number;
  image?: HTMLCanvasElement;
  label: string;
  left: number;
  metadata: string;
  top: number;
  width: number;
}>;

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

const findVisibleMediaImage = (
  element: Element,
  doc: Document
): HTMLImageElement | undefined => {
  const scope = element.querySelector('[data-ink-box]') ?? element;
  const win = doc.defaultView;
  let best: HTMLImageElement | undefined;
  let bestArea = -1;

  for (const img of scope.querySelectorAll('img')) {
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
  pixelWidth: number,
  pixelHeight: number
): HTMLCanvasElement | undefined => {
  if (!img) return undefined;

  const scratch = doc.createElement('canvas');

  scratch.width = Math.max(1, Math.round(pixelWidth));
  scratch.height = Math.max(1, Math.round(pixelHeight));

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
  scale: number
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
  const image = extractReadableImageCanvas(
    visibleImg,
    doc,
    box.width * scale,
    box.height * scale
  );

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

export const captureVoidPassage = ({
  blockId,
  blockOrigin,
  cropPadding,
  doc,
  element,
  maxSide,
  node,
  passageMarks,
  priorMarkIds,
  read,
  schema,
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

  const placed: PlacedImageMark[] = [];

  for (const entry of passageMarks) {
    const mark = read.mark(entry.id);

    if (!mark) continue;

    const copies = mark.blocks.flatMap((block) => {
      const copy = read.copy(block.copy);

      return copy ? [copy] : [];
    });

    if (copies.length !== mark.blocks.length) continue;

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
    priorMarkIds,
    runs: [],
    voids: {},
  });

  if (!baseFrame || baseFrame.marks.length === 0) return null;

  const scale = resolveVoidCanvasScale(
    baseFrame.cssWidth,
    baseFrame.cssHeight,
    maxSide
  );
  const voidMedia = captureVoidMedia(element, node, doc, voidLive.box, scale);
  const frame = {
    ...baseFrame,
    voidMedia,
    voids: { 0: voidMedia.label },
  };

  return {
    doc,
    frames: [frame],
    height: Math.max(1, Math.round(frame.cssHeight * scale)),
    priorMarkIds,
    scale,
    width: Math.max(1, Math.round(frame.cssWidth * scale)),
  };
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
