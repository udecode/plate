import type { CodecEntry } from '../../core';
import { type BoardArrowEnd, isBoardArrowEnd } from './boardArrow.internal';
import { isBoardFramePlace, isBoardShapePlace } from './boardFrame.internal';
import {
  BOARD_SHAPES_SLOT,
  type BoardSize,
  isBoardSize,
  isStackingKey,
} from './boardGeometry.internal';
import { isBoardStrokePoints } from './boardStroke.internal';
import {
  BOARD_ARROW_STYLES,
  BOARD_GEO_STYLES,
  BOARD_NOTE_STYLES,
  BOARD_STROKE_STYLES,
  BOARD_TEXT_STYLES,
  decodeBoardStyleAttributes,
  encodeBoardStyleAttributes,
  reportInvalidBoardAttribute,
} from './boardStyle.internal';

type HtmlAttrReader = Readonly<{
  readonly getAttribute: (name: string) => string | null;
}>;

const readJson = (element: HtmlAttrReader, attribute: string): unknown => {
  const value = element.getAttribute(attribute);

  if (value === null) return undefined;

  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

const encodeBoardShapeAttributes = (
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
  element: HtmlAttrReader,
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

export const decodeBoardShapeAttributes = (element: HtmlAttrReader) =>
  decodeBoxAttributes(element, isBoardShapePlace);

const BOARD_SHAPE_ATTRIBUTES = [
  'data-editor-html-board-place',
  'data-editor-html-board',
  'data-editor-html-board-shape-id',
  'data-editor-html-board-size',
  'data-editor-html-board-z-index',
] as const;

const BOARD_TEXT_ATTRIBUTES = [
  ...BOARD_SHAPE_ATTRIBUTES,
  'data-editor-html-board-auto-size',
] as const;

const encodeBoardTextAttributes = (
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
  element: HtmlAttrReader,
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

const encodeBoardArrowAttributes = (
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
  element: HtmlAttrReader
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

const BOARD_ARROW_ATTRIBUTES = [
  'data-editor-html-board',
  'data-editor-html-board-end',
  'data-editor-html-board-shape-id',
  'data-editor-html-board-start',
  'data-editor-html-board-z-index',
] as const;

const encodeBoardFrameAttributes = (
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

export const decodeBoardFrameAttributes = (element: HtmlAttrReader) => {
  const frame = decodeBoxAttributes(element, isBoardFramePlace);
  const name = element.getAttribute('data-editor-html-board-name');

  if (!frame) return undefined;

  return name === null ? frame : { ...frame, name };
};

const BOARD_FRAME_ATTRIBUTES = [
  ...BOARD_SHAPE_ATTRIBUTES,
  'data-editor-html-board-name',
] as const;

const encodeBoardStrokeAttributes = (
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

export const decodeBoardStrokeAttributes = (element: HtmlAttrReader) => {
  const shape = decodeBoardShapeAttributes(element);
  const points = readJson(element, 'data-editor-html-board-points');

  if (!shape || !isBoardStrokePoints(points)) return undefined;

  return { ...shape, points };
};

const BOARD_STROKE_ATTRIBUTES = [
  ...BOARD_SHAPE_ATTRIBUTES,
  'data-editor-html-board-points',
] as const;

type BoardHtmlReport = (diagnostic: {
  readonly action: string;
  readonly kind: string;
  readonly message: string;
}) => void;

type BoardHtmlDecodeContext = Readonly<{
  readonly element: HtmlAttrReader;
  readonly preserve?: (...attributes: readonly string[]) => void;
  readonly report?: BoardHtmlReport;
}>;

type BoardHtmlEncodeContext = Readonly<{
  readonly content: unknown;
  readonly contentRoot: (slot: string) => unknown;
  readonly node: Readonly<Record<string, unknown>>;
  readonly preserve?: (...keys: readonly string[]) => void;
}>;

const noop = () => {};

const renderBoardHtmlDiv = (
  attrs: Readonly<Record<string, number | string | undefined>>,
  children?: unknown
) => ({
  attributes: Object.fromEntries(
    Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  ),
  children,
  tag: 'div',
});

export const createBoardHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const raw = element.getAttribute('data-editor-html-board-height');
      const height = raw === null ? undefined : Number(raw);
      const valid =
        height !== undefined && Number.isFinite(height) && height > 0;

      if (raw !== null && !valid) {
        reportInvalidBoardAttribute(
          report,
          'data-editor-html-board-height',
          raw
        );
      }
      preserve('data-editor-html-board', 'data-editor-html-board-height');

      return {
        contentRoots: { [BOARD_SHAPES_SLOT]: element },
        height: valid ? height : 480,
      };
    },
    encode: ({
      content,
      contentRoot,
      node,
      preserve = noop,
    }: BoardHtmlEncodeContext) => {
      preserve('height');

      return renderBoardHtmlDiv(
        {
          'data-editor-html-board': 'board',
          'data-editor-html-board-height':
            typeof node.height === 'number' && Number.isFinite(node.height)
              ? node.height
              : undefined,
        },
        [content, contentRoot(BOARD_SHAPES_SLOT)]
      );
    },
    match: [{ attributes: { 'data-editor-html-board': 'board' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardNoteHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const shape = decodeBoardShapeAttributes(element);

      if (!shape) return undefined;
      preserve(...BOARD_SHAPE_ATTRIBUTES);

      return {
        ...shape,
        ...BOARD_NOTE_STYLES,
        ...decodeBoardStyleAttributes(element, BOARD_NOTE_STYLES, {
          preserve,
          report,
        }),
      };
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('place', 'size', 'zIndex');

      return renderBoardHtmlDiv(
        {
          ...encodeBoardShapeAttributes(node),
          ...encodeBoardStyleAttributes(node, BOARD_NOTE_STYLES, preserve),
          'data-editor-html-board': 'note',
        },
        content
      );
    },
    match: [{ attributes: { 'data-editor-html-board': 'note' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardTextHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const shape = decodeBoardTextAttributes(element, (raw) =>
        reportInvalidBoardAttribute(
          report,
          'data-editor-html-board-auto-size',
          raw
        )
      );

      if (!shape) return undefined;
      preserve(...BOARD_TEXT_ATTRIBUTES);

      return {
        autoSize: true,
        ...shape,
        ...BOARD_TEXT_STYLES,
        ...decodeBoardStyleAttributes(element, BOARD_TEXT_STYLES, {
          preserve,
          report,
        }),
      };
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('autoSize', 'place', 'size', 'zIndex');

      return renderBoardHtmlDiv(
        {
          ...encodeBoardTextAttributes(node),
          ...encodeBoardStyleAttributes(node, BOARD_TEXT_STYLES, preserve),
          'data-editor-html-board': 'text',
        },
        content
      );
    },
    match: [{ attributes: { 'data-editor-html-board': 'text' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardGeoHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const shape = decodeBoardShapeAttributes(element);

      if (!shape) return undefined;
      preserve(...BOARD_SHAPE_ATTRIBUTES, 'data-editor-html-board-geo');

      const geo = element.getAttribute('data-editor-html-board-geo');
      const known =
        geo === 'diamond' ||
        geo === 'ellipse' ||
        geo === 'rectangle' ||
        geo === 'triangle';

      if (geo !== null && !known) {
        reportInvalidBoardAttribute(report, 'data-editor-html-board-geo', geo);
      }

      return {
        ...shape,
        ...BOARD_GEO_STYLES,
        ...decodeBoardStyleAttributes(element, BOARD_GEO_STYLES, {
          preserve,
          report,
        }),
        geo: known ? geo : 'rectangle',
      };
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('geo', 'place', 'size', 'zIndex');

      return renderBoardHtmlDiv(
        {
          ...encodeBoardShapeAttributes(node),
          ...encodeBoardStyleAttributes(node, BOARD_GEO_STYLES, preserve),
          'data-editor-html-board': 'geo',
          'data-editor-html-board-geo':
            typeof node.geo === 'string' ? node.geo : undefined,
        },
        content
      );
    },
    match: [{ attributes: { 'data-editor-html-board': 'geo' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardImageHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({ element, preserve = noop }: BoardHtmlDecodeContext) => {
      const shape = decodeBoardShapeAttributes(element);

      if (!shape) return undefined;
      preserve(...BOARD_SHAPE_ATTRIBUTES);

      return shape;
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('place', 'size', 'zIndex');

      return renderBoardHtmlDiv(
        {
          ...encodeBoardShapeAttributes(node),
          'data-editor-html-board': 'image',
        },
        content
      );
    },
    match: [{ attributes: { 'data-editor-html-board': 'image' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardArrowHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const arrow = decodeBoardArrowAttributes(element);

      if (!arrow) return undefined;
      preserve(...BOARD_ARROW_ATTRIBUTES);

      return {
        ...arrow,
        ...BOARD_ARROW_STYLES,
        ...decodeBoardStyleAttributes(element, BOARD_ARROW_STYLES, {
          preserve,
          report,
        }),
      };
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('end', 'start', 'zIndex');

      return renderBoardHtmlDiv(
        {
          ...encodeBoardArrowAttributes(node),
          ...encodeBoardStyleAttributes(node, BOARD_ARROW_STYLES, preserve),
          'data-editor-html-board': 'arrow',
        },
        content
      );
    },
    match: [{ attributes: { 'data-editor-html-board': 'arrow' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardFrameHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({ element, preserve = noop }: BoardHtmlDecodeContext) => {
      const frame = decodeBoardFrameAttributes(element);

      if (!frame) return undefined;
      preserve(...BOARD_FRAME_ATTRIBUTES);

      return frame;
    },
    encode: ({ node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('name', 'place', 'size', 'zIndex');

      return renderBoardHtmlDiv({
        ...encodeBoardFrameAttributes(node),
        'data-editor-html-board': 'frame',
      });
    },
    match: [{ attributes: { 'data-editor-html-board': 'frame' }, tag: 'div' }],
  }) as unknown as CodecEntry;

export const createBoardStrokeHtmlCodec = (): CodecEntry =>
  ({
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const stroke = decodeBoardStrokeAttributes(element);

      if (!stroke) return undefined;
      preserve(...BOARD_STROKE_ATTRIBUTES);

      return {
        ...stroke,
        ...BOARD_STROKE_STYLES,
        ...decodeBoardStyleAttributes(element, BOARD_STROKE_STYLES, {
          preserve,
          report,
        }),
      };
    },
    encode: ({ node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('place', 'points', 'size', 'zIndex');

      return renderBoardHtmlDiv({
        ...encodeBoardStrokeAttributes(node),
        ...encodeBoardStyleAttributes(node, BOARD_STROKE_STYLES, preserve),
        'data-editor-html-board': 'stroke',
      });
    },
    match: [{ attributes: { 'data-editor-html-board': 'stroke' }, tag: 'div' }],
  }) as unknown as CodecEntry;
