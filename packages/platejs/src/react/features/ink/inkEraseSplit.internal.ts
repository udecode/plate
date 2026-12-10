import { BaseInkPlugin, type InkSample } from '../../../features/ink/lib';
import { roundSample } from '../../../features/ink/lib/inkCodec.internal';
import type { Editor } from '../../core';
import { createDocumentAnchorResolver } from './inkAnchorCapture.internal';
import type { InkLayerOrigin } from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';

type ErasePoint = Readonly<{ x: number; y: number }>;

const distPointToSegment = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  if (lenSq <= 1e-6) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));

  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
};

const hitsEraserPath = (
  x: number,
  y: number,
  eraserPath: readonly ErasePoint[],
  radius: number
): boolean => {
  if (eraserPath.length === 0) return false;
  if (eraserPath.length === 1) {
    return Math.hypot(x - eraserPath[0].x, y - eraserPath[0].y) <= radius;
  }
  for (let i = 1; i < eraserPath.length; i += 1) {
    if (
      distPointToSegment(
        x,
        y,
        eraserPath[i - 1].x,
        eraserPath[i - 1].y,
        eraserPath[i].x,
        eraserPath[i].y
      ) <= radius
    ) {
      return true;
    }
  }

  return false;
};

/**
 * Split a stroke polyline around an eraser sweep path, returning every
 * contiguous surviving sub-stroke with at least 2 samples.
 */
const splitStrokeAroundEraser = (
  samples: readonly InkSample[],
  eraserPath: readonly ErasePoint[],
  radius: number
): InkSample[][] => {
  if (samples.length < 2 || eraserPath.length === 0) return [];

  // Densify long segments slightly so a narrow eraser crossing a long straight
  // segment splits cleanly rather than skipping between distant vertices.
  const dense: InkSample[] = [];
  const maxStep = Math.max(4, radius * 0.5);

  for (let i = 0; i < samples.length; i += 1) {
    const curr = samples[i];

    if (i > 0) {
      const prev = samples[i - 1];
      const dist = Math.hypot(curr[0] - prev[0], curr[1] - prev[1]);

      if (dist > maxStep) {
        const steps = Math.ceil(dist / maxStep);

        for (let s = 1; s < steps; s += 1) {
          const f = s / steps;

          dense.push(
            roundSample([
              prev[0] + (curr[0] - prev[0]) * f,
              prev[1] + (curr[1] - prev[1]) * f,
              prev[2] + (curr[2] - prev[2]) * f,
              prev[3] + (curr[3] - prev[3]) * f,
            ])
          );
        }
      }
    }
    dense.push(curr);
  }

  const segments: InkSample[][] = [];
  let current: InkSample[] = [];

  for (const sample of dense) {
    if (hitsEraserPath(sample[0], sample[1], eraserPath, radius)) {
      if (current.length >= 2) segments.push(current);
      current = [];
    } else {
      current.push(sample);
    }
  }
  if (current.length >= 2) segments.push(current);

  return segments;
};

export const applyPartialErase = ({
  editor,
  eraserPath,
  eraserRadius,
  items,
  origin,
  view,
}: Readonly<{
  editor: Editor;
  eraserPath: readonly ErasePoint[];
  eraserRadius: number;
  items: ReadonlyArray<InkPlaced['ink'][number]>;
  origin: InkLayerOrigin;
  view: Editor;
}>): void => {
  if (items.length === 0 || eraserPath.length === 0) return;

  const resolver = createDocumentAnchorResolver(view, origin);
  const toRemove: string[] = [];
  const toReanchor: Array<
    Readonly<{
      id: string;
      input: NonNullable<ReturnType<typeof resolver.anchor>>['input'];
    }>
  > = [];
  const toAdd: Array<NonNullable<ReturnType<typeof resolver.anchor>>['input']> =
    [];

  for (const item of items) {
    const { dx, dy, mark } = item;
    const baseSamples: readonly InkSample[] =
      item.strokes?.length === 1
        ? item.strokes[0]
        : mark.samples.map(([x, y, p, t]) =>
            roundSample([x + dx, y + dy, p, t])
          );
    const radius = eraserRadius + mark.brush.size / 2;
    const pieces = splitStrokeAroundEraser(baseSamples, eraserPath, radius);

    if (pieces.length === 0) {
      toRemove.push(mark.id);
      continue;
    }

    const anchoredPieces = pieces.flatMap((piece) => {
      const result = resolver.anchor({
        at: mark.at,
        brush: mark.brush,
        samples: piece,
      });

      return result ? [result.input] : [];
    });

    if (anchoredPieces.length === 0) {
      toRemove.push(mark.id);
      continue;
    }

    toReanchor.push({ id: mark.id, input: anchoredPieces[0] });
    for (let i = 1; i < anchoredPieces.length; i += 1) {
      toAdd.push(anchoredPieces[i]);
    }
  }

  if (toRemove.length === 0 && toReanchor.length === 0 && toAdd.length === 0) {
    return;
  }

  editor.update((tx) => {
    const ink = tx.plugin(BaseInkPlugin);

    if (toRemove.length > 0) ink.remove(toRemove);
    if (toReanchor.length > 0) ink.reanchor(toReanchor);
    for (const input of toAdd) ink.add(input);
  });
};
