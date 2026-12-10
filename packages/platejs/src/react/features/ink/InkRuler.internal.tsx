import * as React from 'react';

import type { InkRulerState, InkTool } from '../../../features/ink/lib';
import { type Editor, useViewStore } from '../../core';
import { inkLayerOriginOf, inkPointIn } from './inkMeasure.internal';
import { InkPlugin } from './InkPlugin';

const RULER_WIDTH = 440;
const RULER_HEIGHT = 44;
const RULER_HALF_W = RULER_WIDTH / 2;
const RULER_HALF_H = RULER_HEIGHT / 2;
const SNAP_DISTANCE = 18;
const SNAP_ANGLES = [
  -180, -135, -90, -45, -30, -15, 0, 15, 30, 45, 90, 135, 180,
];
const MAGNETIC_DEG = 3.5;

const toRad = (deg: number) => (deg * Math.PI) / 180;

export const normalizeRulerAngle = (raw: number): number => {
  if (!Number.isFinite(raw)) return 0;

  let deg = ((((raw + 180) % 360) + 360) % 360) - 180;

  if (deg === -180) deg = 180;

  return Math.round(deg * 10) / 10;
};

const snapAngle = (raw: number, shiftKey: boolean): number => {
  const deg = normalizeRulerAngle(raw);

  if (shiftKey) {
    return normalizeRulerAngle(Math.round(deg / 15) * 15);
  }
  for (const target of SNAP_ANGLES) {
    if (Math.abs(deg - target) <= MAGNETIC_DEG) return target;
  }

  return Math.round(deg);
};

/** Project a point onto the top (`edge = -1`) or bottom (`edge = 1`) straightedge of `ruler`. */
export const projectPointToInkRulerEdge = (
  x: number,
  y: number,
  ruler: InkRulerState,
  edge: -1 | 1
): readonly [number, number] => {
  const rad = toRad(ruler.angle);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - ruler.x;
  const dy = y - ruler.y;
  const along = dx * cos + dy * sin;
  const edgeOffset = edge * RULER_HALF_H;

  return [
    ruler.x + along * cos - edgeOffset * sin,
    ruler.y + along * sin + edgeOffset * cos,
  ];
};

/**
 * Snap `(x, y)` to the nearest edge of `ruler` when the pointer lands within
 * `SNAP_DISTANCE` pixels of either straightedge along its length.
 */
export const snapPointToInkRuler = (
  x: number,
  y: number,
  ruler: InkRulerState
): Readonly<{ edge: -1 | 1; point: readonly [number, number] }> | null => {
  if (!ruler.visible) return null;

  const rad = toRad(ruler.angle);
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - ruler.x;
  const dy = y - ruler.y;
  const along = dx * cos + dy * sin;
  const perp = -dx * sin + dy * cos;

  if (Math.abs(along) > RULER_HALF_W + SNAP_DISTANCE) return null;

  const distTop = Math.abs(perp + RULER_HALF_H);
  const distBottom = Math.abs(perp - RULER_HALF_H);
  const edge: -1 | 1 = distTop <= distBottom ? -1 : 1;

  if (Math.min(distTop, distBottom) > SNAP_DISTANCE) return null;

  return {
    edge,
    point: projectPointToInkRulerEdge(x, y, ruler, edge),
  };
};

const RULER_CONTAINER_STYLE: React.CSSProperties = {
  alignItems: 'center',
  backdropFilter: 'blur(6px)',
  background: 'rgba(255, 255, 255, 0.86)',
  border: '1px solid rgba(15, 23, 42, 0.22)',
  borderRadius: 6,
  boxShadow: '0 4px 16px rgba(15, 23, 42, 0.14)',
  color: '#0f172a',
  cursor: 'grab',
  display: 'flex',
  height: RULER_HEIGHT,
  justifyContent: 'space-between',
  padding: '0 10px',
  pointerEvents: 'auto',
  position: 'absolute',
  touchAction: 'none',
  userSelect: 'none',
  width: RULER_WIDTH,
  zIndex: 54,
};

const RULER_BADGE_STYLE: React.CSSProperties = {
  background: 'rgba(15, 23, 42, 0.08)',
  borderRadius: 999,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  fontSize: 12,
  fontWeight: 600,
  padding: '2px 8px',
  pointerEvents: 'none',
};

const RULER_KNOB_STYLE: React.CSSProperties = {
  alignItems: 'center',
  background: '#ffffff',
  border: '1.5px solid #3b82f6',
  borderRadius: 999,
  color: '#2563eb',
  cursor: 'grab',
  display: 'flex',
  fontSize: 12,
  fontWeight: 700,
  height: 24,
  justifyContent: 'center',
  width: 24,
};

const RULER_CLOSE_STYLE: React.CSSProperties = {
  alignItems: 'center',
  background: 'transparent',
  border: 'none',
  borderRadius: 4,
  color: '#475569',
  cursor: 'pointer',
  display: 'flex',
  fontSize: 14,
  height: 24,
  justifyContent: 'center',
  width: 24,
};

const RULER_TICKS_SVG_STYLE: React.CSSProperties = {
  inset: 0,
  pointerEvents: 'none',
  position: 'absolute',
};

const TICK_POSITIONS = Array.from({ length: 43 }, (_, idx) => (idx + 1) * 10);

type InkRulerProps = Readonly<{
  activeTool: InkTool | null;
  layer: HTMLDivElement | null;
  view: Editor;
}>;

export function InkRuler({ activeTool, layer, view }: InkRulerProps) {
  const ruler = useViewStore(InkPlugin, (state) => state.ruler);

  if (!ruler.visible || !activeTool || !layer) return null;

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // native-override: keep ruler body drag from starting browser text selection or ink drawing
    event.preventDefault();

    const origin = inkLayerOriginOf(layer);

    if (!origin) return;
    const [startX, startY] = inkPointIn(event.clientX, event.clientY, origin);
    const baseX = ruler.x;
    const baseY = ruler.y;
    const target = event.currentTarget;

    target.setPointerCapture?.(event.pointerId);

    const onMove = (moveEvent: PointerEvent) => {
      const [px, py] = inkPointIn(moveEvent.clientX, moveEvent.clientY, origin);

      view.plugin(InkPlugin).api.setRuler({
        x: Math.round(baseX + (px - startX)),
        y: Math.round(baseY + (py - startY)),
      });
    };
    const cleanup = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', cleanup);
      target.removeEventListener('pointercancel', cleanup);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', cleanup);
    target.addEventListener('pointercancel', cleanup);
  };

  const startRotate = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // native-override: keep ruler rotation drag from selecting text or starting an ink stroke
    event.preventDefault();

    const origin = inkLayerOriginOf(layer);

    if (!origin) return;
    const target = event.currentTarget;

    target.setPointerCapture?.(event.pointerId);

    const onMove = (moveEvent: PointerEvent) => {
      const [px, py] = inkPointIn(moveEvent.clientX, moveEvent.clientY, origin);
      const rawDeg = (Math.atan2(py - ruler.y, px - ruler.x) * 180) / Math.PI;

      view.plugin(InkPlugin).api.setRuler({
        angle: snapAngle(rawDeg, moveEvent.shiftKey),
      });
    };
    const cleanup = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', cleanup);
      target.removeEventListener('pointercancel', cleanup);
    };

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', cleanup);
    target.addEventListener('pointercancel', cleanup);
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.stopPropagation();
    // native-override: mouse wheel over the on-screen ruler rotates it instead of scrolling the document
    event.preventDefault();
    const step = event.shiftKey ? 15 : 5;
    const delta = event.deltaY > 0 ? step : -step;

    view.plugin(InkPlugin).api.setRuler({
      angle: normalizeRulerAngle(ruler.angle + delta),
    });
  };

  return (
    <div
      aria-label={`Ink ruler at ${Math.round(ruler.angle)} degrees`}
      data-ink-ruler=""
      onPointerDown={startDrag}
      onWheel={onWheel}
      style={{
        ...RULER_CONTAINER_STYLE,
        left: ruler.x - RULER_HALF_W,
        top: ruler.y - RULER_HALF_H,
        transform: `rotate(${ruler.angle}deg)`,
        transformOrigin: 'center center',
      }}
    >
      <svg
        aria-hidden
        height={RULER_HEIGHT}
        style={RULER_TICKS_SVG_STYLE}
        viewBox={`0 0 ${RULER_WIDTH} ${RULER_HEIGHT}`}
        width={RULER_WIDTH}
      >
        {TICK_POSITIONS.map((tx) => {
          const major = tx % 50 === 0;
          const len = major ? 10 : 5;

          return (
            <React.Fragment key={tx}>
              <line
                stroke="rgba(15,23,42,0.32)"
                strokeWidth={major ? 1.2 : 0.8}
                x1={tx}
                x2={tx}
                y1={0}
                y2={len}
              />
              <line
                stroke="rgba(15,23,42,0.32)"
                strokeWidth={major ? 1.2 : 0.8}
                x1={tx}
                x2={tx}
                y1={RULER_HEIGHT - len}
                y2={RULER_HEIGHT}
              />
            </React.Fragment>
          );
        })}
      </svg>
      <button
        aria-label="Hide ruler"
        data-ink-ruler-close=""
        onClick={(event) => {
          event.stopPropagation();
          view.plugin(InkPlugin).api.setRuler({ visible: false });
        }}
        onPointerDown={(event) => event.stopPropagation()}
        style={RULER_CLOSE_STYLE}
        title="Hide ruler"
        type="button"
      >
        ×
      </button>
      <span data-ink-ruler-angle="" style={RULER_BADGE_STYLE}>
        {Math.round(ruler.angle)}°
      </span>
      <button
        aria-label="Rotate ruler"
        data-ink-ruler-rotate=""
        onPointerDown={startRotate}
        style={RULER_KNOB_STYLE}
        title="Drag to rotate ruler (Shift for 15° steps)"
        type="button"
      >
        ↻
      </button>
    </div>
  );
}
