import { type BoardArrowEnd, isBoardArrowEnd } from './boardArrow.internal';
import { isBoardFramePlace, isBoardShapePlace } from './boardFrame.internal';
import {
  type BoardSize,
  isBoardSize,
  isStackingKey,
} from './boardShape.internal';
import { isBoardStrokePoints } from './boardStroke.internal';

const readJson = (
  element: Readonly<HTMLElement>,
  attribute: string
): unknown => {
  const value = element.getAttribute(attribute);

  if (value === null) return undefined;

  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

export const encodeBoardShapeAttributes = (
  node: Readonly<{
    place?: unknown;
    shapeId?: unknown;
    size?: unknown;
    zIndex?: unknown;
  }>
) => ({
  'data-editor-html-board-place': JSON.stringify(node.place),
  'data-editor-html-board-shape-id':
    typeof node.shapeId === 'string' ? node.shapeId : undefined,
  'data-editor-html-board-size': JSON.stringify(node.size),
  'data-editor-html-board-z-index':
    typeof node.zIndex === 'string' ? node.zIndex : undefined,
});

const decodeBoxAttributes = <TPlace>(
  element: Readonly<HTMLElement>,
  isPlace: (value: unknown) => value is TPlace
):
  | Readonly<{
      place: TPlace;
      shapeId?: string;
      size: BoardSize;
      zIndex: string;
    }>
  | undefined => {
  const place = readJson(element, 'data-editor-html-board-place');
  const size = readJson(element, 'data-editor-html-board-size');
  const zIndex = element.getAttribute('data-editor-html-board-z-index');
  const shapeId = element.getAttribute('data-editor-html-board-shape-id');

  if (!isPlace(place) || !isBoardSize(size) || !isStackingKey(zIndex)) {
    return undefined;
  }

  return { place, ...(shapeId ? { shapeId } : {}), size, zIndex };
};

export const decodeBoardShapeAttributes = (element: Readonly<HTMLElement>) =>
  decodeBoxAttributes(element, isBoardShapePlace);

export const BOARD_SHAPE_ATTRIBUTES = [
  'data-editor-html-board-place',
  'data-editor-html-board',
  'data-editor-html-board-shape-id',
  'data-editor-html-board-size',
  'data-editor-html-board-z-index',
] as const;

export const BOARD_TEXT_ATTRIBUTES = [
  ...BOARD_SHAPE_ATTRIBUTES,
  'data-editor-html-board-auto-size',
] as const;

export const encodeBoardTextAttributes = (
  node: Readonly<{
    autoSize?: unknown;
    place?: unknown;
    shapeId?: unknown;
    size?: unknown;
    zIndex?: unknown;
  }>
) => ({
  ...encodeBoardShapeAttributes(node),
  'data-editor-html-board-auto-size':
    typeof node.autoSize === 'boolean' ? String(node.autoSize) : undefined,
});

export const decodeBoardTextAttributes = (
  element: Readonly<HTMLElement>,
  reportInvalid?: (raw: string) => void
) => {
  const shape = decodeBoardShapeAttributes(element);

  if (!shape) return undefined;

  const raw = element.getAttribute('data-editor-html-board-auto-size');

  if (raw === null) return shape;
  if (raw === 'true' || raw === 'false') {
    return { ...shape, autoSize: raw === 'true' };
  }
  reportInvalid?.(raw);

  return shape;
};

export const encodeBoardArrowAttributes = (
  node: Readonly<{
    end?: unknown;
    shapeId?: unknown;
    start?: unknown;
    zIndex?: unknown;
  }>
) => ({
  'data-editor-html-board-end': JSON.stringify(node.end),
  'data-editor-html-board-shape-id':
    typeof node.shapeId === 'string' ? node.shapeId : undefined,
  'data-editor-html-board-start': JSON.stringify(node.start),
  'data-editor-html-board-z-index':
    typeof node.zIndex === 'string' ? node.zIndex : undefined,
});

export const decodeBoardArrowAttributes = (
  element: Readonly<HTMLElement>
):
  | Readonly<{
      end: BoardArrowEnd;
      shapeId?: string;
      start: BoardArrowEnd;
      zIndex: string;
    }>
  | undefined => {
  const end = readJson(element, 'data-editor-html-board-end');
  const start = readJson(element, 'data-editor-html-board-start');
  const zIndex = element.getAttribute('data-editor-html-board-z-index');
  const shapeId = element.getAttribute('data-editor-html-board-shape-id');

  if (
    !isBoardArrowEnd(start) ||
    !isBoardArrowEnd(end) ||
    !isStackingKey(zIndex)
  ) {
    return undefined;
  }

  return { end, ...(shapeId ? { shapeId } : {}), start, zIndex };
};

export const BOARD_ARROW_ATTRIBUTES = [
  'data-editor-html-board',
  'data-editor-html-board-end',
  'data-editor-html-board-shape-id',
  'data-editor-html-board-start',
  'data-editor-html-board-z-index',
] as const;

export const encodeBoardFrameAttributes = (
  node: Readonly<{
    name?: unknown;
    place?: unknown;
    shapeId?: unknown;
    size?: unknown;
    zIndex?: unknown;
  }>
) => ({
  ...encodeBoardShapeAttributes(node),
  'data-editor-html-board-name':
    typeof node.name === 'string' ? node.name : undefined,
});

export const decodeBoardFrameAttributes = (element: Readonly<HTMLElement>) => {
  const frame = decodeBoxAttributes(element, isBoardFramePlace);
  const name = element.getAttribute('data-editor-html-board-name');

  if (!frame) return undefined;

  return name === null ? frame : { ...frame, name };
};

export const BOARD_FRAME_ATTRIBUTES = [
  ...BOARD_SHAPE_ATTRIBUTES,
  'data-editor-html-board-name',
] as const;

export const encodeBoardStrokeAttributes = (
  node: Readonly<{
    place?: unknown;
    points?: unknown;
    shapeId?: unknown;
    size?: unknown;
    zIndex?: unknown;
  }>
) => ({
  ...encodeBoardShapeAttributes(node),
  'data-editor-html-board-points': JSON.stringify(node.points),
});

export const decodeBoardStrokeAttributes = (element: Readonly<HTMLElement>) => {
  const shape = decodeBoardShapeAttributes(element);
  const points = readJson(element, 'data-editor-html-board-points');

  if (!shape || !isBoardStrokePoints(points)) return undefined;

  return { ...shape, points };
};

export const BOARD_STROKE_ATTRIBUTES = [
  ...BOARD_SHAPE_ATTRIBUTES,
  'data-editor-html-board-points',
] as const;
