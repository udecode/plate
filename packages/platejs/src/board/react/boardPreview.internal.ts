import type { BoardArrowEnds, BoardGeo, BoardPlace, BoardSize } from '..';
import type { SnapGuide } from '../../spatial';
import { BOARD_GEO_DEFAULT } from '../boardGeometry.internal';
import type { BoardIndex } from '../boardIndex.internal';
import type { BoardBox, BoardCorner } from '../lib/boardBounds.internal';
import type { BoardPlaceTool } from './boardViewTypes.internal';

export const endTransform = ({ end, start }: BoardArrowEnds) =>
  `translate(${end.x} ${end.y}) rotate(${(Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI})`;

export const svgNode =
  (doc: Document) =>
  <K extends keyof SVGElementTagNameMap>(
    tag: K,
    attrs: Record<string, string | number | undefined>
  ) => {
    const element = doc.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (value !== undefined) element.setAttribute(name, String(value));
    }
    return element;
  };

export const elementOf = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-board-shape="${CSS.escape(id)}"]`);

export const placeElement = (element: HTMLElement, box: BoardBox) => {
  element.style.left = `${box.x}px`;
  element.style.top = `${box.y}px`;
  element.style.width = `${box.width}px`;
  element.style.height = `${box.height}px`;
};

export const hostOf = (shape: HTMLElement) => shape.parentElement ?? shape;

const placeShape = (shape: HTMLElement, box: BoardBox) =>
  placeElement(hostOf(shape), box);

const noteHeightTolerance = (zoom: number) => Math.max(1 / 32, 1 / (32 * zoom));

const measuredAxis = (
  rootExtent: number,
  hostExtent: number,
  placedExtent: number,
  zoom: number
): number | null => {
  if (rootExtent <= 0) return null;
  if (hostExtent > 0 && placedExtent > 0) {
    return rootExtent > hostExtent + 1e-6
      ? (placedExtent * rootExtent) / hostExtent
      : placedExtent;
  }

  const extent = rootExtent / zoom;

  return extent - placedExtent > noteHeightTolerance(zoom)
    ? extent
    : placedExtent;
};

export const measuredTextSize = (
  shape: HTMLElement,
  placedSize: BoardSize,
  zoom: number,
  autoWidth: boolean
): Readonly<{ height: number; width?: number }> | null => {
  const rootRect = shape.getBoundingClientRect();
  const host = hostOf(shape);
  const hostRect = host !== shape ? host.getBoundingClientRect() : null;
  const height = measuredAxis(
    rootRect.height,
    hostRect?.height ?? 0,
    placedSize.height,
    zoom
  );

  if (height === null) return null;
  if (!autoWidth) return { height };

  const width = measuredAxis(
    rootRect.width,
    hostRect?.width ?? 0,
    placedSize.width,
    zoom
  );

  return width === null ? { height } : { height, width };
};

const setResizeTextWrap = (
  shape: HTMLElement,
  wrapping: boolean,
  autoWidth: boolean
) => {
  if (!autoWidth) return;
  shape.style.width = wrapping ? '100%' : 'max-content';
  shape.style.justifySelf = wrapping ? 'stretch' : 'left';
};

export const applyResizePreview = (
  index: BoardIndex,
  id: string,
  placed: BoardBox,
  drawn: BoardBox,
  element: HTMLElement | null
) => {
  index.previewShape(id, placed, drawn);
  if (element) placeShape(element, placed);
  index.previewArrows([id], (target) => (target === id ? drawn : undefined), {
    x: 0,
    y: 0,
  });
};

export const restoreResizeElement = (
  index: BoardIndex,
  id: string,
  element: HTMLElement | null
) => {
  if (!element) return;
  setResizeTextWrap(element, false, index.placementOf(id)?.grow === 'both');

  const box = index.storedBoxOf(id);

  if (box) placeShape(element, box);
};

export function resizeBoxes(
  shape: HTMLElement | null,
  grow: 'both' | 'height' | 'none',
  dragged: BoardBox,
  start: BoardBox,
  corner: BoardCorner,
  zoom: number,
  center = false,
  offset = 0
) {
  if (!shape || grow === 'none') return { drawn: dragged, placed: dragged };
  setResizeTextWrap(shape, true, grow === 'both');
  placeShape(shape, dragged);
  const height = Math.max(
    dragged.height,
    measuredTextSize(shape, dragged, zoom, false)?.height ?? 0
  );
  const bottom = start.y + start.height + offset;
  const top = corner === 'topLeft' || corner === 'topRight';
  const y =
    height > dragged.height
      ? center
        ? start.y + start.height / 2 - height / 2
        : top
          ? bottom - height
          : dragged.y
      : top && !center && Math.abs(dragged.y + height - bottom) > 1e-9
        ? bottom - height
        : dragged.y;
  const placed = { ...dragged, y };

  return {
    drawn: height > dragged.height ? { ...placed, height } : placed,
    placed,
  };
}

export const previewCopy = (
  shape: HTMLElement,
  layer: HTMLElement | null,
  rank: number
) => {
  const preview = hostOf(shape).cloneNode(true) as HTMLElement;

  for (const handle of preview.querySelectorAll('[data-board-handle]')) {
    handle.remove();
  }
  for (const node of [preview, ...preview.querySelectorAll('*')]) {
    for (const { name } of [...node.attributes]) {
      if (
        name === 'contenteditable' ||
        name === 'data-board-shape' ||
        name.startsWith('data-editor')
      ) {
        node.removeAttribute(name);
      }
    }
  }
  preview.inert = true;
  return overlay(layer, preview, 'copy-preview', rank);
};

function overlay<T extends HTMLElement | SVGSVGElement>(
  layer: HTMLElement | null,
  node: T,
  name: string,
  rank: number,
  value = ''
) {
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('data-editor-root-chrome-ignore', 'true');
  node.setAttribute(`data-board-${name}`, value);
  Object.assign(node.style, {
    position: 'absolute',
    pointerEvents: 'none',
    zIndex: String(rank),
  });
  layer?.append(node);
  return node;
}
function previewSvg(layer: HTMLElement | null, name: string, rank: number) {
  const svg = svgNode(layer?.ownerDocument ?? document)('svg', {
    width: 1,
    height: 1,
  });
  Object.assign(svg.style, { left: '0', top: '0', overflow: 'visible' });
  return overlay(layer, svg, name, rank);
}
export function previewArrowLine(
  layer: HTMLElement | null,
  { x, y }: BoardPlace,
  rank: number
) {
  const svg = previewSvg(layer, 'arrow-preview', rank);
  const line = svgNode(svg.ownerDocument)('line', {
    stroke: 'currentColor',
    'stroke-width': 2,
    x1: x,
    x2: x,
    y1: y,
    y2: y,
  });
  svg.append(line);
  return line;
}
export function previewArrowMark(line: SVGLineElement, { x, y }: BoardPlace) {
  const mark = svgNode(line.ownerDocument)('circle', {
    cx: x,
    cy: y,
    fill: 'currentColor',
    r: 4,
  });
  line.after(mark);
  return mark;
}
function outline(
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number,
  name: string,
  value = ''
) {
  const box = (layer?.ownerDocument ?? document).createElement('div');
  box.style.boxSizing = 'border-box';
  placeElement(box, { ...from, width: 0, height: 0 });
  return overlay(layer, box, name, rank, value);
}
export function previewPlaceOutline(
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number,
  tool: BoardPlaceTool,
  geo: BoardGeo = BOARD_GEO_DEFAULT
) {
  if (tool === 'frame') return outline(layer, from, rank, 'frame-preview');
  const kind = tool === 'geo' ? geo : tool;
  const box = outline(layer, from, rank, 'shape-preview', kind);
  const make = svgNode(box.ownerDocument);
  const svg = make('svg', {
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    viewBox: '0 0 100 100',
    width: '100%',
    height: '100%',
    preserveAspectRatio: 'none',
  });
  const shape =
    kind === 'ellipse'
      ? make('ellipse', { cx: 50, cy: 50, rx: 50, ry: 50 })
      : kind === 'diamond' || kind === 'triangle'
        ? make('polygon', {
            points:
              kind === 'diamond'
                ? '50,0 100,50 50,100 0,50'
                : '50,0 100,100 0,100',
          })
        : make('rect', { width: 100, height: 100 });
  shape.setAttribute('vector-effect', 'non-scaling-stroke');
  Object.assign(svg.style, { display: 'block', overflow: 'visible' });
  svg.append(shape);
  box.append(svg);
  return box;
}
export const previewSelectBox = (
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number
) => outline(layer, from, rank, 'select-box');
export const previewGuides = (layer: HTMLElement | null, rank: number) =>
  previewSvg(layer, 'guides', rank);
export function drawGuides(
  svg: SVGSVGElement,
  guides: readonly SnapGuide[],
  zoom: number
) {
  const make = svgNode(svg.ownerDocument);
  const line = { stroke: 'currentColor', 'stroke-width': 1 / zoom };
  svg.replaceChildren(
    ...guides.map(({ from, kind, to }) => {
      if (kind === 'line') {
        return make('line', {
          ...line,
          x1: from.x,
          x2: to.x,
          y1: from.y,
          y2: to.y,
        });
      }
      const dx = from.y === to.y ? 0 : 4 / zoom;
      const dy = dx ? 0 : 4 / zoom;
      const tick = ({ x, y }: BoardPlace) =>
        `M${x - dx} ${y - dy}L${x + dx} ${y + dy}`;
      return make('path', {
        ...line,
        fill: 'none',
        d: `${tick(from)}M${from.x} ${from.y}L${to.x} ${to.y}${tick(to)}`,
      });
    })
  );
}
export function previewStroke(
  layer: HTMLElement | null,
  rank: number,
  style?: Readonly<{ opacity?: number; strokeColor?: string }>
) {
  const svg = previewSvg(layer, 'stroke-preview', rank);
  const color = style?.strokeColor;
  const path = svgNode(svg.ownerDocument)('path', {
    fill: 'currentColor',
    'data-board-stroke-color': color || undefined,
  });
  path.style.color =
    color && color !== 'currentColor' && /^[a-z][a-z0-9-]*$/i.test(color)
      ? `var(--board-${color}, ${color})`
      : color || 'currentColor';
  if (style?.opacity !== undefined) path.style.opacity = String(style.opacity);
  svg.append(path);
  return path;
}
