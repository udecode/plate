import * as React from 'react';

import {
  BaseInkPlugin,
  type InkBox,
  type InkSample,
} from '../../../features/ink/lib';
import { roundSample } from '../../../features/ink/lib/inkCodec.internal';
import type { Editor } from '../../core';
import { createDocumentAnchorResolver } from './inkAnchorCapture.internal';
import { inkLayerOriginOf, inkPointIn } from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';

type Bounds = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

type ResizeHandleId = 'e' | 'n' | 'ne' | 'nw' | 's' | 'se' | 'sw' | 'w';

type HandleSpec = Readonly<{
  ax: -1 | 0 | 1;
  ay: -1 | 0 | 1;
  cursor: string;
  id: ResizeHandleId;
  left: string;
  top: string;
}>;

const HANDLE_SIZE = 10;
const HALF = HANDLE_SIZE / 2;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

const RESIZE_HANDLES: readonly HandleSpec[] = [
  {
    ax: -1,
    ay: -1,
    cursor: 'nwse-resize',
    id: 'nw',
    left: `${-HALF}px`,
    top: `${-HALF}px`,
  },
  {
    ax: 0,
    ay: -1,
    cursor: 'ns-resize',
    id: 'n',
    left: `calc(50% - ${HALF}px)`,
    top: `${-HALF}px`,
  },
  {
    ax: 1,
    ay: -1,
    cursor: 'nesw-resize',
    id: 'ne',
    left: `calc(100% - ${HALF}px)`,
    top: `${-HALF}px`,
  },
  {
    ax: 1,
    ay: 0,
    cursor: 'ew-resize',
    id: 'e',
    left: `calc(100% - ${HALF}px)`,
    top: `calc(50% - ${HALF}px)`,
  },
  {
    ax: 1,
    ay: 1,
    cursor: 'nwse-resize',
    id: 'se',
    left: `calc(100% - ${HALF}px)`,
    top: `calc(100% - ${HALF}px)`,
  },
  {
    ax: 0,
    ay: 1,
    cursor: 'ns-resize',
    id: 's',
    left: `calc(50% - ${HALF}px)`,
    top: `calc(100% - ${HALF}px)`,
  },
  {
    ax: -1,
    ay: 1,
    cursor: 'nesw-resize',
    id: 'sw',
    left: `${-HALF}px`,
    top: `calc(100% - ${HALF}px)`,
  },
  {
    ax: -1,
    ay: 0,
    cursor: 'ew-resize',
    id: 'w',
    left: `${-HALF}px`,
    top: `calc(50% - ${HALF}px)`,
  },
];

const boundsOfPicked = (
  items: InkPlaced['ink'],
  pickedSet: ReadonlySet<string>
): Bounds | null => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const item of items) {
    if (!pickedSet.has(item.mark.id)) continue;
    const pad = item.mark.brush.size / 2;
    const strokes: ReadonlyArray<readonly InkSample[]> = item.strokes ?? [
      item.mark.samples,
    ];

    for (const samples of strokes) {
      for (const [x, y] of samples) {
        const px = x + item.dx;
        const py = y + item.dy;

        if (px - pad < minX) minX = px - pad;
        if (py - pad < minY) minY = py - pad;
        if (px + pad > maxX) maxX = px + pad;
        if (py + pad > maxY) maxY = py + pad;
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;

  return {
    height: Math.max(12, maxY - minY),
    left: minX,
    top: minY,
    width: Math.max(12, maxX - minX),
  };
};

type InkSelectionBoxProps = Readonly<{
  activeTool: boolean;
  editor: Editor;
  layer: HTMLDivElement | null;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  painted: InkPlaced['ink'];
  picked: readonly string[];
  readOnly: boolean;
  view: Editor;
}>;

const BOX_BASE_STYLE: React.CSSProperties = {
  border: '1.5px dashed var(--ring, #3b82f6)',
  borderRadius: 4,
  boxSizing: 'border-box',
  pointerEvents: 'none',
  position: 'absolute',
  zIndex: 55,
};

const HANDLE_BASE_STYLE: React.CSSProperties = {
  background: 'var(--background, #ffffff)',
  border: '1.5px solid var(--ring, #3b82f6)',
  borderRadius: 2,
  height: HANDLE_SIZE,
  pointerEvents: 'auto',
  position: 'absolute',
  width: HANDLE_SIZE,
};

const ROTATE_STEM_STYLE: React.CSSProperties = {
  background: 'var(--ring, #3b82f6)',
  height: 16,
  left: '50%',
  pointerEvents: 'none',
  position: 'absolute',
  top: -16,
  transform: 'translateX(-50%)',
  width: 1.5,
};

const ROTATE_HANDLE_STYLE: React.CSSProperties = {
  background: 'var(--background, #ffffff)',
  border: '1.5px solid var(--ring, #3b82f6)',
  borderRadius: 999,
  cursor: 'grab',
  height: 12,
  left: '50%',
  pointerEvents: 'auto',
  position: 'absolute',
  top: -26,
  transform: 'translateX(-50%)',
  width: 12,
};

const ANGLE_PILL_STYLE: React.CSSProperties = {
  background: 'rgba(15, 23, 42, 0.85)',
  borderRadius: 999,
  color: '#ffffff',
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 12,
  left: '50%',
  padding: '1px 6px',
  pointerEvents: 'none',
  position: 'absolute',
  top: -48,
  transform: 'translateX(-50%)',
  whiteSpace: 'nowrap',
};

type TransformPreview = Readonly<{
  angleDeg: number;
  height: number;
  left: number;
  top: number;
  width: number;
}>;

export function InkSelectionBox({
  activeTool,
  editor,
  layer,
  onAnchorFlash,
  painted,
  picked,
  readOnly,
  view,
}: InkSelectionBoxProps) {
  const [preview, setPreview] = React.useState<TransformPreview | null>(null);

  if (!activeTool || readOnly || !layer || picked.length === 0) return null;

  const pickedSet = new Set(picked);
  const bounds = boundsOfPicked(painted, pickedSet);

  if (!bounds) return null;

  const commitSamples = (
    items: InkPlaced['ink'],
    transformPoint: (x: number, y: number) => readonly [number, number]
  ) => {
    const dropOrigin = inkLayerOriginOf(layer);

    if (!dropOrigin) return;
    const resolver = createDocumentAnchorResolver(view, dropOrigin);
    const readInk = view.plugin(InkPlugin).read;
    const anchored: Array<
      Readonly<{
        flashRects: readonly InkBox[];
        id: string;
        input: NonNullable<ReturnType<typeof resolver.anchor>>['input'];
      }>
    > = [];

    for (const item of items) {
      if (!readInk.canRemoveMark(item.mark.id)) continue;
      const source: readonly InkSample[] =
        item.strokes?.length === 1 ? item.strokes[0] : item.mark.samples;
      const nextSamples = source.map(([x, y, p, t]) => {
        const [tx, ty] = transformPoint(x + item.dx, y + item.dy);

        return roundSample([tx, ty, p, t]);
      });
      const result = resolver.anchor({
        at: item.mark.at,
        brush: item.mark.brush,
        samples: nextSamples,
      });

      if (result) {
        anchored.push({
          flashRects: result.flashRects,
          id: item.mark.id,
          input: result.input,
        });
      }
    }

    if (anchored.length === 0) return;

    let reanchored: string[] = [];

    editor.update((tx) => {
      reanchored = tx
        .plugin(BaseInkPlugin)
        .reanchor(anchored.map(({ id, input }) => ({ id, input })));
    });
    if (reanchored.length > 0) {
      const set = new Set(reanchored);
      const rects = anchored
        .filter((entry) => set.has(entry.id))
        .flatMap((entry) => entry.flashRects);

      if (rects.length > 0) onAnchorFlash?.(rects);
    }
  };

  const onResizePointerDown =
    (spec: HandleSpec) => (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      // native-override: keep resize handle drag from starting browser text selection inside editable
      event.preventDefault();

      const origin = inkLayerOriginOf(layer);

      if (!origin) return;
      const target = event.currentTarget;

      target.setPointerCapture?.(event.pointerId);
      const items = painted.filter((entry) => pickedSet.has(entry.mark.id));
      const anchorX =
        spec.ax < 0
          ? bounds.left + bounds.width
          : spec.ax > 0
            ? bounds.left
            : bounds.left + bounds.width / 2;
      const anchorY =
        spec.ay < 0
          ? bounds.top + bounds.height
          : spec.ay > 0
            ? bounds.top
            : bounds.top + bounds.height / 2;

      let sx = 1;
      let sy = 1;

      const onMove = (moveEvent: PointerEvent) => {
        const [px, py] = inkPointIn(
          moveEvent.clientX,
          moveEvent.clientY,
          origin
        );

        sx =
          spec.ax === 0
            ? 1
            : Math.max(
                MIN_SCALE,
                Math.min(MAX_SCALE, ((px - anchorX) * spec.ax) / bounds.width)
              );
        sy =
          spec.ay === 0
            ? 1
            : Math.max(
                MIN_SCALE,
                Math.min(MAX_SCALE, ((py - anchorY) * spec.ay) / bounds.height)
              );
        if (moveEvent.shiftKey && spec.ax !== 0 && spec.ay !== 0) {
          const uniform = (sx + sy) / 2;

          sx = uniform;
          sy = uniform;
        }
        const nextW = bounds.width * sx;
        const nextH = bounds.height * sy;
        const nextLeft =
          spec.ax < 0 ? anchorX - nextW : spec.ax > 0 ? anchorX : bounds.left;
        const nextTop =
          spec.ay < 0 ? anchorY - nextH : spec.ay > 0 ? anchorY : bounds.top;

        setPreview({
          angleDeg: 0,
          height: nextH,
          left: nextLeft,
          top: nextTop,
          width: nextW,
        });
      };

      const finish = (commit: boolean) => {
        target.removeEventListener('pointermove', onMove);
        target.removeEventListener('pointerup', onUp);
        target.removeEventListener('pointercancel', onCancel);
        setPreview(null);

        if (!commit || (Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02)) {
          return;
        }

        commitSamples(items, (x, y) => [
          anchorX + (x - anchorX) * sx,
          anchorY + (y - anchorY) * sy,
        ]);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);

      target.addEventListener('pointermove', onMove);
      target.addEventListener('pointerup', onUp);
      target.addEventListener('pointercancel', onCancel);
    };

  const onRotatePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // native-override: keep rotate handle drag from starting browser text selection inside editable
    event.preventDefault();

    const origin = inkLayerOriginOf(layer);

    if (!origin) return;
    const target = event.currentTarget;

    target.setPointerCapture?.(event.pointerId);
    const items = painted.filter((entry) => pickedSet.has(entry.mark.id));
    const cx = bounds.left + bounds.width / 2;
    const cy = bounds.top + bounds.height / 2;
    const [startX, startY] = inkPointIn(event.clientX, event.clientY, origin);
    const baseAngle = Math.atan2(startY - cy, startX - cx);
    let deltaDeg = 0;

    const onMove = (moveEvent: PointerEvent) => {
      const [px, py] = inkPointIn(moveEvent.clientX, moveEvent.clientY, origin);
      const rawDeg =
        ((Math.atan2(py - cy, px - cx) - baseAngle) * 180) / Math.PI;

      deltaDeg = moveEvent.shiftKey
        ? Math.round(rawDeg / 15) * 15
        : Math.round(rawDeg);
      setPreview({
        angleDeg: deltaDeg,
        height: bounds.height,
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
      });
    };

    const finish = (commit: boolean) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      setPreview(null);

      if (!commit || Math.abs(deltaDeg) < 1) return;

      const rad = (deltaDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);

      commitSamples(items, (x, y) => {
        const dx = x - cx;
        const dy = y - cy;

        return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
      });
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
  };

  const boxLeft = preview?.left ?? bounds.left;
  const boxTop = preview?.top ?? bounds.top;
  const boxWidth = preview?.width ?? bounds.width;
  const boxHeight = preview?.height ?? bounds.height;
  const boxAngle = preview?.angleDeg ?? 0;

  return (
    <div
      data-ink-selection-box=""
      style={{
        ...BOX_BASE_STYLE,
        height: boxHeight + 8,
        left: boxLeft - 4,
        top: boxTop - 4,
        transform: boxAngle === 0 ? undefined : `rotate(${boxAngle}deg)`,
        transformOrigin: 'center center',
        width: boxWidth + 8,
      }}
    >
      <div style={ROTATE_STEM_STYLE} />
      <div
        aria-label="Rotate selected ink"
        aria-valuemax={180}
        aria-valuemin={-180}
        aria-valuenow={boxAngle}
        data-ink-rotate-handle=""
        onPointerDown={onRotatePointerDown}
        role="slider"
        style={ROTATE_HANDLE_STYLE}
        title="Rotate selected ink (Shift for 15° snap)"
      />
      {boxAngle !== 0 && <div style={ANGLE_PILL_STYLE}>{boxAngle}°</div>}
      {RESIZE_HANDLES.map((spec) => (
        <div
          aria-label={`Resize selected ink (${spec.id})`}
          aria-valuemax={400}
          aria-valuemin={25}
          aria-valuenow={Math.round((boxWidth / bounds.width) * 100)}
          data-ink-resize-handle={spec.id}
          key={spec.id}
          onPointerDown={onResizePointerDown(spec)}
          role="slider"
          style={{
            ...HANDLE_BASE_STYLE,
            cursor: spec.cursor,
            left: spec.left,
            top: spec.top,
          }}
        />
      ))}
    </div>
  );
}
