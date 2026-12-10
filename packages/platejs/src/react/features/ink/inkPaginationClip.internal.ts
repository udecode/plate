import type { InkSample } from '../../../features/ink/lib';
import { type InkLayerOrigin, inkBoxOf } from './inkMeasure.internal';

export type InkPageGutter = Readonly<{
  bottom: number;
  top: number;
}>;

const mergeVerticalBands = (
  raw: readonly InkPageGutter[]
): readonly InkPageGutter[] => {
  if (raw.length <= 1) return raw;

  const sorted = [...raw].sort((a, b) => a.top - b.top);
  const merged: InkPageGutter[] = [sorted[0]];

  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i];
    const last = merged.at(-1);

    if (last && next.top <= last.bottom + 0.5) {
      merged[merged.length - 1] = {
        bottom: Math.max(last.bottom, next.bottom),
        top: last.top,
      };
    } else {
      merged.push(next);
    }
  }

  return merged;
};

/**
 * Collect every non-content vertical page-break zone in layer coordinates when
 * `editable` sits inside a paged `PaginationSurface`: inter-page gutters,
 * headers, footers, footnotes, and page top/bottom margin bands.
 */
export const pageGutterBandsOf = (
  editable: HTMLElement,
  origin: InkLayerOrigin
): readonly InkPageGutter[] => {
  const shell = editable.closest(
    '[data-editor-pagination-shell="true"][data-editor-paged="true"]'
  );

  if (!shell) return [];

  const bands: InkPageGutter[] = [];
  const chromeNodes = shell.querySelectorAll(
    '[data-editor-page-gutter], [data-editor-page-header], [data-editor-page-footer], [data-editor-page-footnotes]'
  );

  for (const node of chromeNodes) {
    const box = inkBoxOf(node, origin);

    if (box.height > 0) {
      bands.push({ bottom: box.top + box.height, top: box.top });
    }
  }

  const surfaces = shell.querySelectorAll('[data-editor-page-surface="true"]');

  for (const surface of surfaces) {
    const topMargin = Number(
      surface.getAttribute('data-editor-page-margin-top') ?? 0
    );
    const bottomMargin = Number(
      surface.getAttribute('data-editor-page-margin-bottom') ?? 0
    );

    if (
      (!Number.isFinite(topMargin) || topMargin <= 0) &&
      (!Number.isFinite(bottomMargin) || bottomMargin <= 0)
    ) {
      continue;
    }

    const box = inkBoxOf(surface, origin);

    if (box.height <= 0) continue;
    if (Number.isFinite(topMargin) && topMargin > 0) {
      bands.push({
        bottom: Math.min(box.top + box.height, box.top + topMargin),
        top: box.top,
      });
    }
    if (Number.isFinite(bottomMargin) && bottomMargin > 0) {
      const bottom = box.top + box.height;

      bands.push({
        bottom,
        top: Math.max(box.top, bottom - bottomMargin),
      });
    }
  }

  return mergeVerticalBands(bands);
};

const lerpSample = (a: InkSample, b: InkSample, t: number): InkSample => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
  a[3] + (b[3] - a[3]) * t,
];

const insideAnyGutter = (
  y: number,
  gutters: readonly InkPageGutter[]
): boolean => gutters.some((g) => y >= g.top && y <= g.bottom);

/**
 * Split one placed stroke polyline around inter-page gutters and page
 * margin/header/footer bands so strokes spanning a page break stay clean on
 * each page's content area. Returns `null` when the stroke never touches any
 * forbidden band.
 */
export const splitSamplesAroundGutters = (
  samples: readonly InkSample[],
  dy: number,
  gutters: readonly InkPageGutter[]
): ReadonlyArray<readonly InkSample[]> | null => {
  if (samples.length === 0 || gutters.length === 0) return null;

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [, y] of samples) {
    const ly = y + dy;

    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
  }

  const overlaps = gutters.some((g) => maxY >= g.top && minY <= g.bottom);

  if (!overlaps) return null;
  if (samples.length === 1) {
    return insideAnyGutter(samples[0][1] + dy, gutters) ? [] : [samples];
  }

  const out: InkSample[][] = [];
  let current: InkSample[] = [];
  const flush = () => {
    if (current.length >= 2) out.push(current);
    current = [];
  };

  for (let i = 0; i < samples.length - 1; i += 1) {
    const a = samples[i];
    const b = samples[i + 1];
    const ya = a[1] + dy;
    const yb = b[1] + dy;
    const delta = yb - ya;

    if (Math.abs(delta) < 1e-6) {
      if (insideAnyGutter(ya, gutters)) {
        flush();
      } else {
        if (current.length === 0) current.push(a);
        current.push(b);
      }
      continue;
    }

    const forbidden: Array<readonly [number, number]> = [];

    for (const g of gutters) {
      const u1 = (g.top - ya) / delta;
      const u2 = (g.bottom - ya) / delta;
      const lo = Math.max(0, Math.min(u1, u2));
      const hi = Math.min(1, Math.max(u1, u2));

      if (hi > lo) forbidden.push([lo, hi]);
    }
    forbidden.sort((x, y) => x[0] - y[0]);

    let cursor = 0;
    const visible: Array<readonly [number, number]> = [];

    for (const [lo, hi] of forbidden) {
      if (lo > cursor) visible.push([cursor, lo]);
      if (hi > cursor) cursor = hi;
    }
    if (cursor < 1) visible.push([cursor, 1]);

    if (visible.length === 0) {
      flush();
      continue;
    }

    for (const [uStart, uEnd] of visible) {
      if (uStart > 0) flush();
      if (current.length === 0) {
        current.push(uStart === 0 ? a : lerpSample(a, b, uStart));
      }
      current.push(uEnd === 1 ? b : lerpSample(a, b, uEnd));
      if (uEnd < 1) flush();
    }
  }
  flush();

  return out;
};
