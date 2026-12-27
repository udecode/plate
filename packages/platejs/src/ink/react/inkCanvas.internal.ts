import type { InkBox } from '..';
import type { InkPassageImages } from '../inkImageRendererPort.internal';
import {
  INK_AUTHORED_COLORS,
  INK_PRIOR_OPACITY,
  INK_TEXT_COLOR,
  INK_VOID_PILL_COLOR,
  passageLayers,
  type InkBounds4,
  type PassageCrop,
  type PreparedPassageMark,
} from '../lib/inkPassageScene.internal';

export const SUBFRAME_DIVIDER_PX = 1;
export type AuthoredVisualKind = 'delete' | 'insert';

export type DrawableMark = Readonly<{
  bounds: InkBounds4;
  item: PreparedPassageMark;
  outlines: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}>;

export type AuthoredVisual = Readonly<{
  bg?: string;
  color?: string;
  kind: AuthoredVisualKind;
  lineColor?: string;
}>;

export type DrawableRun = InkBox &
  Readonly<{
    authored?: AuthoredVisual;
    bg?: string;
    borderRadius?: number;
    color?: string;
    font: string;
    isVoid: boolean;
    letterSpacing: string;
    text: string;
    textOffsetX?: number;
    wordSpacing: string;
  }>;

export type CapturedVoidMedia = InkBox &
  Readonly<{
    image?: HTMLCanvasElement;
    imageBox?: InkBox;
    label: string;
    metadata: string;
  }>;

export type CapturedFrame = PassageCrop &
  Readonly<{
    driftedActiveCount: number;
    marks: readonly DrawableMark[];
    runs: readonly DrawableRun[];
    voidMedia?: CapturedVoidMedia;
    voids: Readonly<Record<number, string>>;
  }>;

export type CapturedPassage = Readonly<{
  doc: Document;
  frames: readonly CapturedFrame[];
  height: number;
  priorMarkIds: ReadonlySet<string>;
  scale: number;
  width: number;
}>;

const paintInkMarks = (
  ctx: CanvasRenderingContext2D,
  { cropLeft, cropTop, marks }: CapturedFrame,
  yOffset: number
) => {
  for (const { prior, isHighlighter } of passageLayers) {
    for (const { item, outlines } of marks) {
      if (item.prior !== prior || item.isHighlighter !== isHighlighter) {
        continue;
      }
      const shiftX = item.dx - cropLeft;
      const shiftY = item.dy - cropTop + yOffset;

      ctx.save();
      if (item.isHighlighter) ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = item.color;
      ctx.globalAlpha = item.prior
        ? item.effectiveOpacity * INK_PRIOR_OPACITY
        : item.effectiveOpacity;
      for (const outline of outlines) {
        if (outline.length === 0) continue;
        ctx.beginPath();
        ctx.moveTo(outline[0][0] + shiftX, outline[0][1] + shiftY);
        for (let i = 1; i < outline.length; i += 1) {
          ctx.lineTo(outline[i][0] + shiftX, outline[i][1] + shiftY);
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }
};

const paintVoidMedia = (
  ctx: CanvasRenderingContext2D,
  media: CapturedVoidMedia,
  x: number,
  y: number
) => {
  ctx.save();
  ctx.strokeStyle = '#d1d5db';
  ctx.lineWidth = 1;
  if (media.image) {
    const box = media.imageBox ?? media;
    const dx = x + (box.left - media.left);
    const dy = y + (box.top - media.top);
    ctx.drawImage(media.image, dx, dy, box.width, box.height);
    ctx.strokeRect(dx, dy, box.width, box.height);
    ctx.restore();

    return;
  }
  ctx.fillStyle = INK_VOID_PILL_COLOR;
  ctx.fillRect(x, y, media.width, media.height);
  ctx.strokeRect(x, y, media.width, media.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '14px system-ui, sans-serif';
  ctx.fillStyle = INK_TEXT_COLOR;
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

export const drawCapturedPassage = (
  captured: CapturedPassage
): InkPassageImages | null => {
  const makeCanvas = () => {
    const canvas = captured.doc.createElement('canvas');

    canvas.width = captured.width;
    canvas.height = captured.height;
    const ctx = canvas.getContext('2d');

    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;

      return null;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, captured.width, captured.height);
    ctx.scale(captured.scale, captured.scale);

    return { canvas, ctx };
  };

  const alone = makeCanvas();
  let onText: ReturnType<typeof makeCanvas> = null;
  try {
    onText = makeCanvas();
    if (!alone || !onText) return null;
    const { ctx } = onText;
    const cssWidth = captured.width / captured.scale;
    const boxes: Record<
      string,
      readonly [left: number, top: number, right: number, bottom: number]
    > = {};
    const voids: Record<number, string> = {};
    let yOffset = 0;

    ctx.textBaseline = 'middle';

    for (const [frameIndex, frame] of captured.frames.entries()) {
      if (frameIndex > 0) {
        for (const target of [alone.ctx, ctx]) {
          target.fillStyle = '#e5e7eb';
          target.fillRect(0, yOffset, cssWidth, SUBFRAME_DIVIDER_PX);
        }
        yOffset += SUBFRAME_DIVIDER_PX;
      }

      paintInkMarks(alone.ctx, frame, yOffset);
      if (frame.voidMedia) {
        paintVoidMedia(
          ctx,
          frame.voidMedia,
          frame.voidMedia.left - frame.cropLeft,
          frame.voidMedia.top - frame.cropTop + yOffset
        );
      }

      for (const run of frame.runs) {
        const x = run.left - frame.cropLeft;
        const y = run.top - frame.cropTop + yOffset;
        const fallbackColors = run.authored
          ? INK_AUTHORED_COLORS[run.authored.kind]
          : null;
        const fillRounded = (
          bx: number,
          by: number,
          bw: number,
          bh: number,
          radius: number
        ) => {
          if (radius > 0 && typeof ctx.roundRect === 'function') {
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, radius);
            ctx.fill();
          } else {
            ctx.fillRect(bx, by, bw, bh);
          }
        };

        if (run.isVoid) {
          ctx.fillStyle = fallbackColors?.bg ?? INK_VOID_PILL_COLOR;
          if (run.authored?.bg) ctx.fillStyle = run.authored.bg;
          else if (run.bg) ctx.fillStyle = run.bg;
          fillRounded(x, y, run.width, run.height, run.borderRadius ?? 4);
        } else if (run.authored?.bg) {
          ctx.fillStyle = fallbackColors?.bg ?? 'transparent';
          ctx.fillStyle = run.authored.bg;
          fillRounded(x, y, run.width, run.height, 3);
        }
        ctx.font = run.font;
        if ('letterSpacing' in ctx) {
          ctx.letterSpacing = run.letterSpacing;
        }
        if ('wordSpacing' in ctx) {
          ctx.wordSpacing = run.wordSpacing;
        }
        ctx.fillStyle = fallbackColors?.text ?? INK_TEXT_COLOR;
        if (run.authored?.color) ctx.fillStyle = run.authored.color;
        else if (run.color) ctx.fillStyle = run.color;
        ctx.fillText(run.text, x + (run.textOffsetX ?? 0), y + run.height / 2);

        if (run.authored) {
          const lineY =
            run.authored.kind === 'delete'
              ? y + run.height / 2
              : y + Math.max(1, run.height - 2);

          ctx.save();
          ctx.strokeStyle = fallbackColors?.text ?? INK_TEXT_COLOR;
          if (run.authored.lineColor) {
            ctx.strokeStyle = run.authored.lineColor;
          }
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(x, lineY);
          ctx.lineTo(x + run.width, lineY);
          ctx.stroke();
          ctx.restore();
        }
      }

      paintInkMarks(ctx, frame, yOffset);
      Object.assign(voids, frame.voids);

      const { height: canvasH, scale, width: canvasW } = captured;
      const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));

      for (const {
        bounds: [x0, y0, x1, y1],
        item: { mark },
      } of frame.marks) {
        if (captured.priorMarkIds.has(mark.id) && boxes[mark.id]) continue;
        boxes[mark.id] = [
          clamp(Math.floor((x0 - frame.cropLeft) * scale), canvasW),
          clamp(Math.floor((y0 - frame.cropTop + yOffset) * scale), canvasH),
          clamp(Math.ceil((x1 - frame.cropLeft) * scale), canvasW),
          clamp(Math.ceil((y1 - frame.cropTop + yOffset) * scale), canvasH),
        ];
      }

      yOffset += frame.cssHeight;
    }

    return {
      boxes,
      inkAlone: alone.canvas.toDataURL('image/png'),
      inkOnText: onText.canvas.toDataURL('image/png'),
      voids,
    };
  } finally {
    for (const c of [alone, onText]) {
      if (c) {
        c.canvas.width = 0;
        c.canvas.height = 0;
      }
    }
  }
};
