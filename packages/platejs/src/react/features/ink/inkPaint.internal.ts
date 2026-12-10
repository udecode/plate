import type {
  InkBrush,
  InkDigitizedMode,
  InkMark,
  InkSample,
} from '../../../features/ink/lib';
import {
  strokeCurvedPolygon,
  strokePolygonPoints,
} from '../../../internal/penStroke.internal';
import type { InkPlaced } from './inkPlacement.internal';
import type { InkClipRect } from './inkScrollClip.internal';

// perfect-freehand draws a point's radius as size * (0.5 - thinning * (0.5 -
// pressure)), so a full-pressure point reaches size * (1 + thinning) / 2.
// Painting opaque pens at brush.size / (1 + thinning) keeps that reach at
// brush.size / 2 while showing pressure; translucent highlighters hold constant
// width (thinning 0) with flat chisel ends.
const INK_THINNING = 0.25;

const shapeOf = ({ opacity, size }: InkBrush) =>
  opacity < 1
    ? { flatEnds: true, size, thinning: 0 }
    : {
        size: size / (1 + INK_THINNING),
        thinning: INK_THINNING,
      };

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
  strokeCurvedPolygon(
    samples.map(([x, y, pressure]) => [x + dx, y + dy, pressure] as const),
    shapeOf(brush),
    last
  );

const inkStrokesOutline = (
  strokes: ReadonlyArray<readonly InkSample[]>,
  brush: InkBrush
) => strokes.map((samples) => inkOutline(samples, brush)).join(' ');

type InkPath = Readonly<{
  clipId: string | null;
  digitized: boolean;
  dimmed: boolean;
  drifted: boolean;
  dx: number;
  dy: number;
  erasing: boolean;
  geometry: object;
  halo: boolean;
  mark: InkMark;
  path: SVGPathElement;
  wrapper: SVGGElement | null;
}>;

const SVG_NS = 'http://www.w3.org/2000/svg';
const CLIP_FALLBACK_SPAN = 1e7;
const DIGITIZED_OPACITY = 0.3;
const DRIFTED_OPACITY = 0.35;
const ERASING_PREVIEW_OPACITY = 0.25;
const HALO = ['data-picked', 'stroke', 'stroke-opacity', 'stroke-width'];
const EMPTY_ERASING: ReadonlySet<string> = new Set();
let nextSurfaceClipPrefix = 0;

const clipKeyOf = (clip: InkClipRect): string => {
  const q = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) : 'inf');

  return `${q(clip.left)}_${q(clip.top)}_${q(clip.right)}_${q(clip.bottom)}`;
};

const clipBoxOf = (clip: InkClipRect) => {
  const finiteMax = Math.max(
    CLIP_FALLBACK_SPAN,
    Number.isFinite(clip.left) ? Math.abs(clip.left) * 2 : 0,
    Number.isFinite(clip.right) ? Math.abs(clip.right) * 2 : 0,
    Number.isFinite(clip.top) ? Math.abs(clip.top) * 2 : 0,
    Number.isFinite(clip.bottom) ? Math.abs(clip.bottom) * 2 : 0
  );
  const x = Number.isFinite(clip.left) ? clip.left : -finiteMax;
  const y = Number.isFinite(clip.top) ? clip.top : -finiteMax;
  const right = Number.isFinite(clip.right) ? clip.right : finiteMax;
  const bottom = Number.isFinite(clip.bottom) ? clip.bottom : finiteMax;

  return {
    height: Math.max(0, bottom - y),
    width: Math.max(0, right - x),
    x,
    y,
  };
};

export const createInkSurface = (
  highlightsInto: SVGGElement,
  strokesInto: SVGGElement = highlightsInto
) => {
  nextSurfaceClipPrefix += 1;
  const surfaceId = nextSurfaceClipPrefix;
  let nextSvgIndex = 0;
  const outlines = new WeakMap<object, string>();
  const paths = new Map<string, InkPath>();
  const defsBySvg = new Map<
    SVGSVGElement,
    {
      clips: Map<string, SVGClipPathElement>;
      defs: SVGDefsElement;
      svgIndex: number;
    }
  >();
  let digitizedMode: InkDigitizedMode = 'hide';
  let erasingIds: ReadonlySet<string> = EMPTY_ERASING;
  let hidden = false;
  let ink: InkPlaced['ink'] = [];
  let picked: readonly string[] = [];

  const ensureClipId = (
    group: SVGGElement,
    clip: InkClipRect,
    usedBySvg: Map<SVGSVGElement, Set<string>>
  ): string | null => {
    const svg = group.ownerSVGElement;

    if (!svg) return null;

    let slot = defsBySvg.get(svg);

    if (!slot) {
      nextSvgIndex += 1;
      const defs = group.ownerDocument.createElementNS(SVG_NS, 'defs');

      defs.setAttribute('data-ink-clip-defs', '');
      svg.prepend(defs);
      slot = { clips: new Map(), defs, svgIndex: nextSvgIndex };
      defsBySvg.set(svg, slot);
    }

    const key = clipKeyOf(clip);
    const id = `ink-clip-${surfaceId}-${slot.svgIndex}-${key}`;
    let used = usedBySvg.get(svg);

    if (!used) {
      used = new Set();
      usedBySvg.set(svg, used);
    }
    used.add(id);

    if (!slot.clips.has(id)) {
      const clipPath = group.ownerDocument.createElementNS(SVG_NS, 'clipPath');
      const rect = group.ownerDocument.createElementNS(SVG_NS, 'rect');
      const { height, width, x, y } = clipBoxOf(clip);

      clipPath.setAttribute('id', id);
      clipPath.setAttribute('clipPathUnits', 'userSpaceOnUse');
      rect.setAttribute('x', String(x));
      rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(width));
      rect.setAttribute('height', String(height));
      clipPath.append(rect);
      slot.defs.append(clipPath);
      slot.clips.set(id, clipPath);
    }

    return id;
  };

  const pruneClips = (usedBySvg: Map<SVGSVGElement, Set<string>>) => {
    for (const [svg, slot] of [...defsBySvg]) {
      const used = usedBySvg.get(svg);

      for (const [id, el] of [...slot.clips]) {
        if (!used?.has(id)) {
          el.remove();
          slot.clips.delete(id);
        }
      }
      if (slot.clips.size === 0) {
        slot.defs.remove();
        defsBySvg.delete(svg);
      }
    }
  };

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
    const shownHighlights: SVGElement[] = [];
    const shownStrokes: SVGElement[] = [];
    const usedClips = new Map<SVGSVGElement, Set<string>>();
    const left = new Set(paths.keys());

    for (const {
      clip,
      digitized = false,
      drifted = false,
      dx,
      dy,
      mark,
      strokes,
    } of hidden ? [] : ink) {
      const { color, opacity, size } = mark.brush;
      const isHighlight = opacity < 1;
      const targetGroup = isHighlight ? highlightsInto : strokesInto;
      const geometry: object = strokes ?? mark;
      const dimmed = digitized && digitizedMode === 'dim';
      const erasing = erasingIds.has(mark.id);
      const halo = picked.includes(mark.id);
      const kept = paths.get(mark.id);
      const inked = kept?.mark !== mark || kept?.geometry !== geometry;
      const digitizedChanged = kept?.digitized !== digitized;
      const driftedChanged = kept?.drifted !== drifted;
      const opacityChanged =
        kept?.dimmed !== dimmed || driftedChanged || kept?.erasing !== erasing;
      const moved = kept?.dx !== dx || kept?.dy !== dy;
      const clipId = clip ? ensureClipId(targetGroup, clip, usedClips) : null;
      const clipChanged = (kept?.clipId ?? null) !== clipId;
      const path =
        kept?.path ?? targetGroup.ownerDocument.createElementNS(SVG_NS, 'path');

      if (!kept) path.setAttribute('data-ink-mark', mark.id);
      if (inked) {
        path.setAttribute('d', outlineOf(mark, strokes));
        path.setAttribute('fill', color);
      }
      if (inked || digitizedChanged || opacityChanged) {
        const baseOpacity = dimmed
          ? opacity * DIGITIZED_OPACITY
          : drifted
            ? opacity * DRIFTED_OPACITY
            : opacity;
        const nextOpacity = erasing
          ? baseOpacity * ERASING_PREVIEW_OPACITY
          : baseOpacity;

        path.setAttribute('opacity', String(nextOpacity));
      }
      if (inked || digitizedChanged) {
        if (digitized) path.setAttribute('data-ink-digitized', 'true');
        else path.removeAttribute('data-ink-digitized');
      }
      if (inked || driftedChanged) {
        if (drifted) path.setAttribute('data-ink-drifted', 'true');
        else path.removeAttribute('data-ink-drifted');
      }
      if (inked || kept?.erasing !== erasing) {
        if (erasing) path.setAttribute('data-ink-erasing', 'true');
        else path.removeAttribute('data-ink-erasing');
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

      let wrapper = kept?.wrapper ?? null;

      if (clipId !== null) {
        if (!wrapper) {
          wrapper = targetGroup.ownerDocument.createElementNS(SVG_NS, 'g');
          wrapper.setAttribute('data-ink-clip', '');
        }
        if (clipChanged || !kept?.wrapper) {
          wrapper.setAttribute('clip-path', `url(#${clipId})`);
        }
        if (path.parentNode !== wrapper) wrapper.append(path);
      } else if (wrapper) {
        wrapper.remove();
        wrapper = null;
      }

      if (
        inked ||
        digitizedChanged ||
        opacityChanged ||
        moved ||
        clipChanged ||
        kept?.halo !== halo
      ) {
        paths.set(mark.id, {
          clipId,
          digitized,
          dimmed,
          drifted,
          dx,
          dy,
          erasing,
          geometry,
          halo,
          mark,
          path,
          wrapper,
        });
      }
      left.delete(mark.id);

      const node: SVGElement = wrapper ?? path;

      if (isHighlight) shownHighlights.push(node);
      else shownStrokes.push(node);
    }
    for (const id of left) {
      const gone = paths.get(id);

      gone?.wrapper?.remove();
      gone?.path.remove();
      paths.delete(id);
    }
    pruneClips(usedClips);

    const orderGroup = (group: SVGGElement, items: readonly SVGElement[]) => {
      let previous: SVGElement | null = null;

      for (const node of items) {
        if (node.parentNode !== group || node.previousSibling !== previous) {
          if (previous) previous.after(node);
          else group.prepend(node);
        }
        previous = node;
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
    destroy: () => {
      for (const entry of paths.values()) {
        entry.wrapper?.remove();
        entry.path.remove();
      }
      paths.clear();
      ink = [];
      pruneClips(new Map());
    },
    painted: () => ink,
    paint: (placed: InkPlaced['ink']) => {
      ink = placed;
      draw();
    },
    setErasing: (nextErasing: ReadonlySet<string>) => {
      if (
        nextErasing.size === erasingIds.size &&
        [...nextErasing].every((id) => erasingIds.has(id))
      ) {
        return;
      }
      erasingIds = nextErasing;
      draw();
    },
    setLook: (
      nextHidden: boolean,
      nextPicked: readonly string[],
      nextDigitizedMode: InkDigitizedMode = digitizedMode
    ) => {
      hidden = nextHidden;
      picked = nextPicked;
      digitizedMode = nextDigitizedMode;
      draw();
    },
  };
};
