import * as React from 'react';

import type { InkBox } from '../../../features/ink';
import {
  boundsOfPlacedItems,
  type InkDragMove,
  reanchorPlacedMarks,
  startPointerDrag,
} from './inkInput.internal';
import type { InkPlaced } from './inkPlacement.internal';
import type { Editor } from './vnextCompat.internal';

const HANDLE_POS = (axis: -1 | 0 | 1) =>
  axis < 0 ? '-5px' : axis > 0 ? 'calc(100% - 5px)' : 'calc(50% - 5px)';

const RESIZE_HANDLES = (
  [
    ['nw', -1, -1, 'nwse-resize'],
    ['n', 0, -1, 'ns-resize'],
    ['ne', 1, -1, 'nesw-resize'],
    ['e', 1, 0, 'ew-resize'],
    ['se', 1, 1, 'nwse-resize'],
    ['s', 0, 1, 'ns-resize'],
    ['sw', -1, 1, 'nesw-resize'],
    ['w', -1, 0, 'ew-resize'],
  ] as const
).map(([id, ax, ay, cursor]) => ({
  ax,
  ay,
  cursor,
  id,
  left: HANDLE_POS(ax),
  top: HANDLE_POS(ay),
}));

export function InkSelectionBox({
  activeTool,
  editor,
  layer,
  onAnchorFlash,
  painted,
  picked,
  readOnly,
  view,
}: Readonly<{
  activeTool: boolean;
  editor: Editor;
  layer: HTMLDivElement | null;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  painted: InkPlaced['ink'];
  picked: readonly string[];
  readOnly: boolean;
  view: Editor;
}>) {
  const [preview, setPreview] = React.useState<
    (InkBox & Readonly<{ angleDeg: number; session: string }>) | null
  >(null);
  const cancelDragRef = React.useRef<(() => void) | null>(null);
  const visible =
    activeTool && !readOnly && Boolean(layer) && picked.length > 0;
  const session = visible ? picked.join('\0') : '';

  React.useEffect(
    () => () => {
      cancelDragRef.current?.();
    },
    [layer, session, visible]
  );

  if (!visible || !layer) return null;
  const pickedSet = new Set(picked);
  const bounds = boundsOfPlacedItems(painted, pickedSet);

  if (!bounds) return null;

  const beginDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    onMove: InkDragMove,
    onCommit: () => ((x: number, y: number) => readonly [number, number]) | null
  ) => {
    const items = painted.filter((entry) => pickedSet.has(entry.mark.id));

    cancelDragRef.current?.();
    cancelDragRef.current = startPointerDrag({
      event,
      layer,
      onEnd: (commit) => {
        cancelDragRef.current = null;
        setPreview(null);
        const transform = commit ? onCommit() : null;

        if (transform) {
          reanchorPlacedMarks({
            editor,
            items,
            layer,
            onAnchorFlash,
            transform,
            view,
          });
        }
      },
      onMove,
    });
  };

  const onResizePointerDown =
    (spec: (typeof RESIZE_HANDLES)[number]) =>
    (event: React.PointerEvent<HTMLDivElement>) => {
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

      beginDrag(
        event,
        ([px, py], moveEvent) => {
          sx =
            spec.ax === 0
              ? 1
              : Math.max(
                  0.25,
                  Math.min(4, ((px - anchorX) * spec.ax) / bounds.width)
                );
          sy =
            spec.ay === 0
              ? 1
              : Math.max(
                  0.25,
                  Math.min(4, ((py - anchorY) * spec.ay) / bounds.height)
                );
          if (moveEvent.shiftKey && spec.ax !== 0 && spec.ay !== 0) {
            const uniform = (sx + sy) / 2;

            sx = uniform;
            sy = uniform;
          }
          const width = bounds.width * sx;
          const height = bounds.height * sy;

          setPreview({
            angleDeg: 0,
            height,
            left:
              spec.ax < 0
                ? anchorX - width
                : spec.ax > 0
                  ? anchorX
                  : bounds.left,
            session,
            top:
              spec.ay < 0
                ? anchorY - height
                : spec.ay > 0
                  ? anchorY
                  : bounds.top,
            width,
          });
        },
        () =>
          Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02
            ? null
            : (x, y) => [
                anchorX + (x - anchorX) * sx,
                anchorY + (y - anchorY) * sy,
              ]
      );
    };

  const onRotatePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const cx = bounds.left + bounds.width / 2;
    const cy = bounds.top + bounds.height / 2;
    let deltaDeg = 0;

    beginDrag(
      event,
      ([px, py], moveEvent, [startX, startY]) => {
        const raw =
          ((Math.atan2(py - cy, px - cx) -
            Math.atan2(startY - cy, startX - cx)) *
            180) /
          Math.PI;

        deltaDeg = moveEvent.shiftKey
          ? Math.round(raw / 15) * 15
          : Math.round(raw);
        setPreview({ ...bounds, angleDeg: deltaDeg, session });
      },
      () => {
        if (Math.abs(deltaDeg) < 1) return null;
        const rad = (deltaDeg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);

        return (x, y) => [
          cx + (x - cx) * cos - (y - cy) * sin,
          cy + (x - cx) * sin + (y - cy) * cos,
        ];
      }
    );
  };

  const box =
    preview && preview.session === session
      ? preview
      : { ...bounds, angleDeg: 0 };

  return (
    <div
      data-ink-selection-box=""
      style={{
        height: box.height + 8,
        left: box.left - 4,
        pointerEvents: 'none',
        position: 'absolute',
        top: box.top - 4,
        transform:
          box.angleDeg === 0 ? undefined : `rotate(${box.angleDeg}deg)`,
        width: box.width + 8,
      }}
    >
      <div data-ink-rotate-stem="" />
      <div
        aria-label="Rotate selected ink"
        aria-valuemax={180}
        aria-valuemin={-180}
        aria-valuenow={box.angleDeg}
        data-ink-rotate-handle=""
        onPointerDown={onRotatePointerDown}
        role="slider"
        title="Rotate selected ink (Shift for 15° snap)"
      />
      {box.angleDeg !== 0 && <div data-ink-angle-pill="">{box.angleDeg}°</div>}
      {RESIZE_HANDLES.map((spec) => (
        <div
          aria-label={`Resize selected ink (${spec.id})`}
          aria-valuemax={400}
          aria-valuemin={25}
          aria-valuenow={Math.round(
            (spec.ax === 0
              ? box.height / bounds.height
              : box.width / bounds.width) * 100
          )}
          data-ink-resize-handle={spec.id}
          key={spec.id}
          onPointerDown={onResizePointerDown(spec)}
          role="slider"
          style={{ cursor: spec.cursor, left: spec.left, top: spec.top }}
        />
      ))}
    </div>
  );
}
