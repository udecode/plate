import type { InkBrush, InkMark, InkSample } from '../../../features/ink/lib';
import {
  strokePolygon,
  strokePolygonPoints,
} from '../../../internal/penStroke.internal';
import type { InkPlaced } from './inkPlacement.internal';

// perfect-freehand draws a point's radius as size * (0.5 - thinning * (0.5 -
// pressure)), so a full-pressure point reaches size * (1 + thinning) / 2.
// Painting at brush.size / (1 + thinning) keeps that reach at brush.size / 2,
// the radius capture and placement test words against, while a pen still shows
// its pressure.
const INK_THINNING = 0.25;

const shapeOf = ({ size }: InkBrush) => ({
  size: size / (1 + INK_THINNING),
  thinning: INK_THINNING,
});

export const inkStrokeOutlinesPoints = (
  brush: InkBrush,
  strokes: ReadonlyArray<readonly InkSample[]>
): ReadonlyArray<ReadonlyArray<readonly [number, number]>> => {
  const shape = shapeOf(brush);

  return strokes.map((samples) =>
    strokePolygonPoints(
      samples.map(([x, y, pressure]) => [x, y, pressure] as const),
      shape,
      true
    )
  );
};

export const inkOutlinePoints = ({ brush, samples }: InkMark) =>
  inkStrokeOutlinesPoints(brush, [samples])[0];

export const inkOutline = (
  samples: readonly InkSample[],
  brush: InkBrush,
  { dx = 0, dy = 0, last = true } = {}
) =>
  strokePolygon(
    samples.map(([x, y, pressure]) => [x + dx, y + dy, pressure] as const),
    shapeOf(brush),
    last
  );

export const inkStrokesOutline = (
  strokes: ReadonlyArray<readonly InkSample[]>,
  brush: InkBrush
) => strokes.map((samples) => inkOutline(samples, brush)).join(' ');

type InkPath = Readonly<{
  digitized: boolean;
  dx: number;
  dy: number;
  geometry: object;
  halo: boolean;
  mark: InkMark;
  path: SVGPathElement;
}>;

const DIGITIZED_OPACITY = 0.3;
const HALO = ['data-picked', 'stroke', 'stroke-opacity', 'stroke-width'];

export const createInkSurface = (
  highlightsInto: SVGGElement,
  strokesInto: SVGGElement = highlightsInto
) => {
  const outlines = new WeakMap<object, string>();
  const paths = new Map<string, InkPath>();
  let hidden = false;
  let ink: InkPlaced['ink'] = [];
  let picked: readonly string[] = [];

  const outlineOf = (
    mark: InkMark,
    strokes: ReadonlyArray<readonly InkSample[]> | undefined
  ) => {
    const key: object = strokes ?? mark;
    let outline = outlines.get(key);

    if (outline === undefined) {
      outline = strokes
        ? inkStrokesOutline(strokes, mark.brush)
        : inkOutline(mark.samples, mark.brush);
      outlines.set(key, outline);
    }

    return outline;
  };

  const draw = () => {
    const shownHighlights: SVGPathElement[] = [];
    const shownStrokes: SVGPathElement[] = [];
    const left = new Set(paths.keys());

    for (const { digitized = false, dx, dy, mark, strokes } of hidden
      ? []
      : ink) {
      const { color, opacity, size } = mark.brush;
      const isHighlight = opacity < 1;
      const targetGroup = isHighlight ? highlightsInto : strokesInto;
      const geometry: object = strokes ?? mark;
      const halo = picked.includes(mark.id);
      const kept = paths.get(mark.id);
      const inked = kept?.mark !== mark || kept?.geometry !== geometry;
      const fadedChanged = kept?.digitized !== digitized;
      const moved = kept?.dx !== dx || kept?.dy !== dy;
      const path =
        kept?.path ??
        targetGroup.ownerDocument.createElementNS(
          'http://www.w3.org/2000/svg',
          'path'
        );

      if (!kept) path.setAttribute('data-ink-mark', mark.id);
      if (inked) {
        path.setAttribute('d', outlineOf(mark, strokes));
        path.setAttribute('fill', color);
      }
      if (inked || fadedChanged) {
        path.setAttribute(
          'opacity',
          String(digitized ? opacity * DIGITIZED_OPACITY : opacity)
        );
        if (digitized) path.setAttribute('data-ink-digitized', 'true');
        else path.removeAttribute('data-ink-digitized');
      }
      if (halo && (inked || !kept?.halo)) {
        path.setAttribute('data-picked', 'true');
        path.setAttribute('stroke', color);
        path.setAttribute('stroke-opacity', '0.35');
        path.setAttribute('stroke-width', String(size * 2));
      } else if (!halo && kept?.halo) {
        for (const name of HALO) path.removeAttribute(name);
      }
      if (moved) path.setAttribute('transform', `translate(${dx} ${dy})`);
      if (inked || fadedChanged || moved || kept?.halo !== halo) {
        paths.set(mark.id, { digitized, dx, dy, geometry, halo, mark, path });
      }
      left.delete(mark.id);
      if (isHighlight) shownHighlights.push(path);
      else shownStrokes.push(path);
    }
    for (const id of left) {
      paths.get(id)?.path.remove();
      paths.delete(id);
    }

    const orderGroup = (
      group: SVGGElement,
      items: readonly SVGPathElement[]
    ) => {
      let previous: SVGPathElement | null = null;

      for (const path of items) {
        if (path.parentNode !== group || path.previousSibling !== previous) {
          if (previous) previous.after(path);
          else group.prepend(path);
        }
        previous = path;
      }
    };

    if (highlightsInto === strokesInto) {
      orderGroup(highlightsInto, [...shownHighlights, ...shownStrokes]);
    } else {
      orderGroup(highlightsInto, shownHighlights);
      orderGroup(strokesInto, shownStrokes);
    }
  };

  return {
    painted: () => ink,
    paint: (placed: InkPlaced['ink']) => {
      ink = placed;
      draw();
    },
    setLook: (nextHidden: boolean, nextPicked: readonly string[]) => {
      hidden = nextHidden;
      picked = nextPicked;
      draw();
    },
  };
};
