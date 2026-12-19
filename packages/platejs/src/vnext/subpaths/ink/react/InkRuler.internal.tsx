import * as React from 'react';

import type { InkRulerState, InkTool } from '../../../features/ink';
import {
  type InkDragMove,
  listen,
  startPointerDrag,
} from './inkInput.internal';
import { normalizeRulerAngle } from './inkMeasure.internal';
import { InkPlugin } from './inkPlugin.internal';
import { type Editor, useViewStore } from './vnextCompat.internal';

const RULER_WIDTH = 440;
const RULER_HEIGHT = 44;
const RULER_HALF_W = RULER_WIDTH / 2;
const RULER_HALF_H = RULER_HEIGHT / 2;
const SNAP_DISTANCE = 18;
const SNAP_ANGLES = [
  -180, -135, -90, -45, -30, -15, 0, 15, 30, 45, 90, 135, 180,
];
const TICK_PATHS = (() => {
  let major = '';
  let minor = '';

  for (let tx = 10; tx < RULER_WIDTH; tx += 10) {
    const isMajor = tx % 50 === 0;
    const len = isMajor ? 10 : 5;
    const seg = `M${tx} 0v${len}M${tx} ${RULER_HEIGHT - len}v${len}`;

    if (isMajor) major += seg;
    else minor += seg;
  }

  return { major, minor };
})();

const snapAngle = (raw: number, shiftKey: boolean) => {
  const deg = normalizeRulerAngle(raw);

  if (shiftKey) return normalizeRulerAngle(Math.round(deg / 15) * 15);
  for (const target of SNAP_ANGLES) {
    if (Math.abs(deg - target) <= 3.5) return target;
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
  const rad = (ruler.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const along = (x - ruler.x) * cos + (y - ruler.y) * sin;
  const offset = edge * RULER_HALF_H;

  return [
    ruler.x + along * cos - offset * sin,
    ruler.y + along * sin + offset * cos,
  ];
};

/** Snap `(x, y)` to the nearest edge of `ruler` within `SNAP_DISTANCE` pixels. */
export const snapPointToInkRuler = (
  x: number,
  y: number,
  ruler: InkRulerState
): Readonly<{ edge: -1 | 1; point: readonly [number, number] }> | null => {
  if (!ruler.visible) return null;
  const rad = (ruler.angle * Math.PI) / 180;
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

  return Math.min(distTop, distBottom) <= SNAP_DISTANCE
    ? { edge, point: projectPointToInkRulerEdge(x, y, ruler, edge) }
    : null;
};

export function InkRuler({
  activeTool,
  layer,
  view,
}: Readonly<{
  activeTool: InkTool | null;
  layer: HTMLDivElement | null;
  view: Editor;
}>) {
  const ruler = useViewStore(InkPlugin, (state) => state.ruler);
  const rulerRef = React.useRef<HTMLDivElement>(null);
  const cancelDragRef = React.useRef<(() => void) | null>(null);

  const visible = ruler.visible && Boolean(activeTool) && Boolean(layer);

  React.useEffect(() => {
    if (!visible) {
      cancelDragRef.current?.();

      return undefined;
    }

    const stopWheel = listen(rulerRef.current, [
      [
        'wheel',
        (ev) => {
          const e = ev as WheelEvent;

          e.stopPropagation();
          // native-override: mouse wheel over the on-screen ruler rotates it instead of scrolling the document
          e.preventDefault();
          const step = e.shiftKey ? 15 : 5;
          const current = view.plugin(InkPlugin).viewStore.get('ruler').angle;

          view.plugin(InkPlugin).api.setRuler({
            angle: normalizeRulerAngle(current + (e.deltaY > 0 ? step : -step)),
          });
        },
        { passive: false },
      ],
    ]);

    return () => {
      cancelDragRef.current?.();
      stopWheel();
    };
  }, [layer, view, visible]);

  if (!visible || !layer) return null;

  const begin = (
    event: React.PointerEvent<HTMLElement>,
    onMove: InkDragMove
  ) => {
    cancelDragRef.current?.();
    cancelDragRef.current = startPointerDrag({
      event,
      layer,
      onEnd: () => {
        cancelDragRef.current = null;
      },
      onMove,
    });
  };

  return (
    <div
      aria-label={`Ink ruler at ${Math.round(ruler.angle)} degrees`}
      data-ink-ruler=""
      onPointerDown={(event) => {
        const { x: baseX, y: baseY } = ruler;

        begin(event, ([px, py], _me, [sx, sy]) => {
          view.plugin(InkPlugin).api.setRuler({
            x: Math.round(baseX + px - sx),
            y: Math.round(baseY + py - sy),
          });
        });
      }}
      ref={rulerRef}
      style={{
        left: ruler.x - RULER_HALF_W,
        position: 'absolute',
        top: ruler.y - RULER_HALF_H,
        transform: `rotate(${ruler.angle}deg)`,
      }}
    >
      <svg
        aria-hidden
        height={RULER_HEIGHT}
        viewBox={`0 0 ${RULER_WIDTH} ${RULER_HEIGHT}`}
        width={RULER_WIDTH}
      >
        <path
          d={TICK_PATHS.minor}
          stroke="rgba(15,23,42,0.32)"
          strokeWidth={0.8}
        />
        <path
          d={TICK_PATHS.major}
          stroke="rgba(15,23,42,0.32)"
          strokeWidth={1.2}
        />
      </svg>
      <button
        aria-label="Hide ruler"
        data-ink-ruler-close=""
        onClick={(e) => {
          e.stopPropagation();
          view.plugin(InkPlugin).api.setRuler({ visible: false });
        }}
        onPointerDown={(e) => e.stopPropagation()}
        title="Hide ruler"
        type="button"
      >
        ×
      </button>
      <span data-ink-ruler-angle="">{Math.round(ruler.angle)}°</span>
      <button
        aria-label="Rotate ruler"
        data-ink-ruler-rotate=""
        onPointerDown={(event) =>
          begin(event, ([px, py], moveEvent) => {
            const raw =
              (Math.atan2(py - ruler.y, px - ruler.x) * 180) / Math.PI;

            view
              .plugin(InkPlugin)
              .api.setRuler({ angle: snapAngle(raw, moveEvent.shiftKey) });
          })
        }
        title="Drag to rotate ruler (Shift for 15° steps)"
        type="button"
      >
        ↻
      </button>
    </div>
  );
}
