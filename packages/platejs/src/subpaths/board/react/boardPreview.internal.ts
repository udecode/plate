import type { BoardGeo, BoardPlace, BoardSize } from '../../../features/board';
import type {
  BoardBox,
  BoardCorner,
  BoardIndex,
} from '../../../features/board/boardIndex.internal';
import { BOARD_GEO_DEFAULT } from '../../../features/board/boardShape.internal';
import type { BoardGuide } from './boardSnap.internal';
import type { BoardPlaceTool } from './boardView.internal';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const elementOf = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-board-shape="${CSS.escape(id)}"]`);

export const placeElement = (element: HTMLElement, box: BoardBox) => {
  element.style.left = `${box.x}px`;
  element.style.top = `${box.y}px`;
  element.style.width = `${box.width}px`;
  element.style.height = `${box.height}px`;
};

export const hostOf = (shape: HTMLElement) => shape.parentElement ?? shape;

export const placeShape = (shape: HTMLElement, box: BoardBox) =>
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

const measuredNoteHeight = (
  shape: HTMLElement,
  placedHeight: number,
  zoom: number
): number | null => {
  const rootRect = shape.getBoundingClientRect();
  const host = hostOf(shape);
  const hostHeight = host !== shape ? host.getBoundingClientRect().height : 0;

  return measuredAxis(rootRect.height, hostHeight, placedHeight, zoom);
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

export const setResizeTextWrap = (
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

export const drawnNoteHeight = (
  shape: HTMLElement,
  placedHeight: number,
  zoom: number
) => measuredNoteHeight(shape, placedHeight, zoom) ?? placedHeight;

export const placedAndDrawn = (
  dragged: BoardBox,
  anchor: Readonly<{ bottom: number; centerY: number }>,
  corner: BoardCorner,
  center: boolean,
  drawnHeight: number
): Readonly<{ drawn: BoardBox; placed: BoardBox }> => {
  const height = Math.max(dragged.height, drawnHeight);
  const top = corner === 'topLeft' || corner === 'topRight';
  const y =
    height > dragged.height
      ? center
        ? anchor.centerY - height / 2
        : top
          ? anchor.bottom - height
          : dragged.y
      : top && !center && Math.abs(dragged.y + height - anchor.bottom) > 1e-9
        ? anchor.bottom - height
        : dragged.y;
  const placed: BoardBox = {
    height: dragged.height,
    width: dragged.width,
    x: dragged.x,
    y,
  };

  return {
    drawn: height > dragged.height ? { ...placed, height } : placed,
    placed,
  };
};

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
  preview.setAttribute('aria-hidden', 'true');
  preview.setAttribute('data-board-copy-preview', '');
  preview.setAttribute('data-editor-root-chrome-ignore', 'true');
  preview.style.pointerEvents = 'none';
  preview.style.zIndex = String(rank);
  layer?.append(preview);

  return preview;
};

const previewSvg = (layer: HTMLElement | null, name: string, rank: number) => {
  const svg = (layer?.ownerDocument ?? document).createElementNS(SVG_NS, 'svg');

  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute(name, '');
  svg.setAttribute('data-editor-root-chrome-ignore', 'true');
  svg.setAttribute('height', '1');
  svg.setAttribute('width', '1');
  Object.assign(svg.style, {
    left: '0',
    overflow: 'visible',
    pointerEvents: 'none',
    position: 'absolute',
    top: '0',
    zIndex: String(rank),
  });
  layer?.append(svg);

  return svg;
};

/** The line an arrow drag shows in `layer` from board point `from`. */
export const previewArrowLine = (
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number
) => {
  const svg = previewSvg(layer, 'data-board-arrow-preview', rank);
  const line = svg.ownerDocument.createElementNS(SVG_NS, 'line');

  for (const [name, value] of [
    ['stroke', 'currentColor'],
    ['stroke-width', '2'],
    ['x1', from.x],
    ['x2', from.x],
    ['y1', from.y],
    ['y2', from.y],
  ] as const) {
    line.setAttribute(name, String(value));
  }
  svg.append(line);

  return line;
};

export const previewArrowMark = (line: SVGLineElement, at: BoardPlace) => {
  const mark = line.ownerDocument.createElementNS(SVG_NS, 'circle');

  for (const [name, value] of [
    ['cx', at.x],
    ['cy', at.y],
    ['fill', 'currentColor'],
    ['r', '4'],
  ] as const) {
    mark.setAttribute(name, String(value));
  }
  line.after(mark);

  return mark;
};

const previewOutline = (
  layer: HTMLElement | null,
  name: string,
  value: string,
  from: BoardPlace,
  rank: number
) => {
  const outline = (layer?.ownerDocument ?? document).createElement('div');

  outline.setAttribute('aria-hidden', 'true');
  outline.setAttribute(name, value);
  outline.setAttribute('data-editor-root-chrome-ignore', 'true');
  Object.assign(outline.style, {
    boxSizing: 'border-box',
    pointerEvents: 'none',
    position: 'absolute',
    zIndex: String(rank),
  });
  placeElement(outline, { ...from, height: 0, width: 0 });
  layer?.append(outline);

  return outline;
};

const SHAPE_OUTLINES: Readonly<
  Record<BoardGeo, readonly [string, Readonly<Record<string, string>>]>
> = {
  diamond: ['polygon', { points: '50,0 100,50 50,100 0,50' }],
  ellipse: ['ellipse', { cx: '50', cy: '50', rx: '50', ry: '50' }],
  rectangle: ['rect', { height: '100', width: '100' }],
  triangle: ['polygon', { points: '50,0 100,100 0,100' }],
};

const previewShapeOutline = (
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number,
  kind: BoardGeo | 'note' | 'text'
) => {
  const outline = previewOutline(
    layer,
    'data-board-shape-preview',
    kind,
    from,
    rank
  );
  const { ownerDocument } = outline;
  const svg = ownerDocument.createElementNS(SVG_NS, 'svg');
  const [tag, attributes] =
    SHAPE_OUTLINES[kind === 'note' || kind === 'text' ? 'rectangle' : kind];
  const shape = ownerDocument.createElementNS(SVG_NS, tag);

  for (const [name, value] of [
    ['fill', 'none'],
    ['height', '100%'],
    ['preserveAspectRatio', 'none'],
    ['stroke', 'currentColor'],
    ['stroke-width', '2'],
    ['viewBox', '0 0 100 100'],
    ['width', '100%'],
  ] as const) {
    svg.setAttribute(name, value);
  }
  svg.style.display = 'block';
  svg.style.overflow = 'visible';
  for (const [name, value] of Object.entries(attributes)) {
    shape.setAttribute(name, value);
  }
  shape.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(shape);
  outline.append(svg);

  return outline;
};

export const previewPlaceOutline = (
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number,
  tool: BoardPlaceTool,
  geo: BoardGeo = BOARD_GEO_DEFAULT
) => {
  if (tool === 'frame') {
    return previewOutline(layer, 'data-board-frame-preview', '', from, rank);
  }

  return previewShapeOutline(
    layer,
    from,
    rank,
    tool === 'note' || tool === 'text' ? tool : geo
  );
};

/** The box a selection drag shows in `layer` from board point `from`. */
export const previewSelectBox = (
  layer: HTMLElement | null,
  from: BoardPlace,
  rank: number
) => previewOutline(layer, 'data-board-select-box', '', from, rank);

export const previewGuides = (layer: HTMLElement | null, rank: number) =>
  previewSvg(layer, 'data-board-guides', rank);

export const drawGuides = (
  svg: SVGSVGElement,
  guides: readonly BoardGuide[],
  zoom: number
) => {
  const tick = 4 / zoom;

  svg.replaceChildren(
    ...guides.map(({ from, gap, to }) => {
      const mark = svg.ownerDocument.createElementNS(
        SVG_NS,
        gap ? 'path' : 'line'
      );
      const across = from.y === to.y ? { x: 0, y: tick } : { x: tick, y: 0 };
      const ticked = ({ x, y }: BoardPlace) =>
        `M${x - across.x} ${y - across.y}L${x + across.x} ${y + across.y}`;
      const shape: Record<string, number | string> = gap
        ? {
            d: `${ticked(from)}M${from.x} ${from.y}L${to.x} ${to.y}${ticked(to)}`,
            fill: 'none',
          }
        : { x1: from.x, x2: to.x, y1: from.y, y2: to.y };

      for (const [name, value] of Object.entries({
        stroke: 'currentColor',
        'stroke-width': 1 / zoom,
        ...shape,
      })) {
        mark.setAttribute(name, String(value));
      }

      return mark;
    })
  );
};

const BOARD_NAMED_COLOR = /^[a-z][a-z0-9-]*$/i;

const previewColorOf = (color: string | undefined) => {
  if (!color || color === 'currentColor') return 'currentColor';

  return BOARD_NAMED_COLOR.test(color)
    ? `var(--board-${color}, ${color})`
    : color;
};

/** The line a pen drag shows in `layer`, drawn in board coordinates. */
export const previewStroke = (
  layer: HTMLElement | null,
  rank: number,
  style?: Readonly<{ opacity?: number; strokeColor?: string }>
) => {
  const svg = previewSvg(layer, 'data-board-stroke-preview', rank);
  const path = svg.ownerDocument.createElementNS(SVG_NS, 'path');
  const strokeColor = style?.strokeColor;

  path.setAttribute('fill', 'currentColor');
  path.style.color = previewColorOf(strokeColor);
  if (strokeColor) path.setAttribute('data-board-stroke-color', strokeColor);
  if (style?.opacity !== undefined) path.style.opacity = String(style.opacity);
  svg.append(path);

  return path;
};
