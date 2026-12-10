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

const HANDLE_SIZE = 10;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;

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

const HANDLE_STYLE: React.CSSProperties = {
  background: 'var(--background, #ffffff)',
  border: '1.5px solid var(--ring, #3b82f6)',
  borderRadius: 2,
  bottom: -HANDLE_SIZE / 2,
  cursor: 'nwse-resize',
  height: HANDLE_SIZE,
  pointerEvents: 'auto',
  position: 'absolute',
  right: -HANDLE_SIZE / 2,
  width: HANDLE_SIZE,
};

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
  const [previewScale, setPreviewScale] = React.useState<Readonly<{
    sx: number;
    sy: number;
  }> | null>(null);

  if (!activeTool || readOnly || !layer || picked.length === 0) return null;

  const pickedSet = new Set(picked);
  const bounds = boundsOfPicked(painted, pickedSet);

  if (!bounds) return null;

  const shownWidth = bounds.width * (previewScale?.sx ?? 1);
  const shownHeight = bounds.height * (previewScale?.sy ?? 1);

  const onHandlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    // native-override: keep resize handle drag from starting browser text selection inside editable
    event.preventDefault();

    const origin = inkLayerOriginOf(layer);

    if (!origin) return;
    const target = event.currentTarget;

    target.setPointerCapture?.(event.pointerId);
    const items = painted.filter((entry) => pickedSet.has(entry.mark.id));
    let currentSx = 1;
    let currentSy = 1;

    const onMove = (moveEvent: PointerEvent) => {
      const [px, py] = inkPointIn(moveEvent.clientX, moveEvent.clientY, origin);

      currentSx = Math.max(
        MIN_SCALE,
        Math.min(MAX_SCALE, (px - bounds.left) / bounds.width)
      );
      currentSy = Math.max(
        MIN_SCALE,
        Math.min(MAX_SCALE, (py - bounds.top) / bounds.height)
      );
      if (moveEvent.shiftKey) {
        const uniform = (currentSx + currentSy) / 2;

        currentSx = uniform;
        currentSy = uniform;
      }
      setPreviewScale({ sx: currentSx, sy: currentSy });
    };

    const finish = (commit: boolean) => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      setPreviewScale(null);

      if (
        !commit ||
        (Math.abs(currentSx - 1) < 0.02 && Math.abs(currentSy - 1) < 0.02)
      ) {
        return;
      }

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
        const scaled = source.map(([x, y, p, t]) =>
          roundSample([
            bounds.left + (x + item.dx - bounds.left) * currentSx,
            bounds.top + (y + item.dy - bounds.top) * currentSy,
            p,
            t,
          ])
        );
        const result = resolver.anchor({
          at: item.mark.at,
          brush: item.mark.brush,
          samples: scaled,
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

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
  };

  return (
    <div
      data-ink-selection-box=""
      style={{
        ...BOX_BASE_STYLE,
        height: shownHeight + 8,
        left: bounds.left - 4,
        top: bounds.top - 4,
        width: shownWidth + 8,
      }}
    >
      <div
        aria-label="Resize selected ink"
        aria-valuemax={400}
        aria-valuemin={25}
        aria-valuenow={Math.round(
          ((previewScale?.sx ?? 1) + (previewScale?.sy ?? 1)) * 50
        )}
        data-ink-resize-handle=""
        onPointerDown={onHandlePointerDown}
        role="slider"
        style={HANDLE_STYLE}
      />
    </div>
  );
}
