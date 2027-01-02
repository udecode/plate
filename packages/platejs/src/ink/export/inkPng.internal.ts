import { crc32 } from '../../core/crc32';
import {
  clamp,
  distanceToSegment,
  type InkRect,
} from '../lib/inkGeometry.internal';
import {
  inkBrushOpacity,
  inkLines,
  isInkHighlighter,
} from '../lib/inkPen.internal';
import { type InkDrawnMark, paperRgb } from './inkSvg.internal';

const MAX_SIDE = 800;
const MAX_STORED = 65_535;
const u32 = (value: number) =>
  [24, 16, 8, 0].map((shift) => (value >>> shift) & 255);
const joined = (...parts: ReadonlyArray<ArrayLike<number>>): Uint8Array => {
  const size = parts.reduce((sum, { length }) => sum + length, 0);
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};
const chunk = (type: string, data: ArrayLike<number>) => {
  const body = joined(new TextEncoder().encode(type), data);
  return joined(u32(data.length), body, u32(crc32(body)));
};

/** A zlib stream that stores its bytes, so no compressor is needed. */
const stored = (raw: Uint8Array): Uint8Array => {
  const parts: Array<ArrayLike<number>> = [[0x78, 1]];
  let [low, high] = [1, 0];
  for (let at = 0; at < raw.length; at += MAX_STORED) {
    const part = raw.subarray(at, at + MAX_STORED);
    const isLast = at + MAX_STORED >= raw.length;
    const sizes = [part.length, ~part.length].flatMap((size) => [
      size & 255,
      (size >>> 8) & 255,
    ]);
    parts.push([isLast ? 1 : 0, ...sizes], part);
  }
  for (const byte of raw) {
    low = (low + byte) % 65_521;
    high = (high + low) % 65_521;
  }
  return joined(...parts, u32(high * 65_536 + low));
};
const encodePng = (width: number, height: number, rgb: Uint8Array) => {
  const row = width * 3;
  const raw = new Uint8Array(height * (row + 1));
  for (let y = 0; y < height; y += 1) {
    raw.set(rgb.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  }
  return joined(
    [137, 80, 78, 71, 13, 10, 26, 10],
    chunk('IHDR', [...u32(width), ...u32(height), 8, 2, 0, 0, 0]),
    chunk('IDAT', stored(raw)),
    chunk('IEND', [])
  );
};

/** Draws placed marks on white, without a page or a canvas. */
export const rasterizeInk = (
  marks: readonly InkDrawnMark[],
  { left, top, ...bounds }: InkRect
): Readonly<{ height: number; pngBytes: Uint8Array; width: number }> => {
  const scale = Math.min(1, MAX_SIDE / Math.max(bounds.width, bounds.height));
  const width = Math.max(1, Math.round(bounds.width * scale));
  const height = Math.max(1, Math.round(bounds.height * scale));
  const rgb = new Uint8Array(width * height * 3).fill(255);
  const cover = new Float32Array(width * height);
  for (const { mark, placement } of marks.toSorted(
    (a, b) => a.mark.brush.opacity - b.mark.brush.opacity
  )) {
    const { brush, samples } = mark;
    const { drifted, dx, dy, strokes = [samples] } = placement;
    const color = paperRgb(mark);
    const opacity = inkBrushOpacity(brush) * (drifted ? 0.35 : 1);
    // Coverage is collected first, so that a line does not darken itself where it crosses.
    for (const line of strokes.flatMap((stroke) => inkLines(stroke, brush))) {
      const points = line.map(([x, y, radius]) => ({
        at: [(x + dx - left) * scale, (y + dy - top) * scale] as const,
        radius: Math.max(0.75, radius * scale),
      }));
      for (let i = 0; i < Math.max(1, points.length - 1); i += 1) {
        const from = points[i];
        const to = points[i + 1] ?? from;
        const wide = Math.max(from.radius, to.radius) + 1;
        const radius = (from.radius + to.radius) / 2;
        const rangeOf = (axis: 0 | 1, size: number) => [
          Math.max(0, Math.floor(Math.min(from.at[axis], to.at[axis]) - wide)),
          Math.min(
            size,
            Math.ceil(Math.max(from.at[axis], to.at[axis]) + wide) + 1
          ),
        ];
        const [low, high] = rangeOf(0, width);
        const [first, last] = rangeOf(1, height);
        for (let y = first; y < last; y += 1) {
          for (let x = low; x < high; x += 1) {
            const at = [x + 0.5, y + 0.5] as const;
            const away = distanceToSegment(at, from.at, to.at);
            const inside = clamp(radius + 0.5 - away, 0, 1);
            const pixel = y * width + x;
            cover[pixel] = Math.max(cover[pixel], inside);
          }
        }
      }
    }
    for (const [at, inside] of cover.entries()) {
      if (inside === 0) continue;
      cover[at] = 0;
      for (const [channel, value] of color.entries()) {
        const under = rgb[at * 3 + channel];
        const over = isInkHighlighter(brush) ? (value * under) / 255 : value;
        rgb[at * 3 + channel] = Math.round(
          under + (over - under) * opacity * inside
        );
      }
    }
  }
  return { height, pngBytes: encodePng(width, height, rgb), width };
};
