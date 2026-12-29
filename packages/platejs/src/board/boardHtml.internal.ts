import type { CodecEntry } from '../core';
import { type BoardArrowEnd, isBoardArrowEnd } from './boardArrow.internal';
import { isBoardFramePlace, isBoardShapePlace } from './boardFrame.internal';
import {
  BOARD_GEO_DEFAULT,
  BOARD_SHAPES_SLOT,
  type BoardSize,
  isBoardGeo,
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
  type BoardStyles,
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

const decodeBoardArrowAttributes = (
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

const marker = 'data-editor-html-board';
const extra = {
  frame: 'name',
  geo: 'geo',
  stroke: 'points',
  text: 'auto-size',
} as const;
type Member = 'image' | 'note' | 'arrow' | keyof typeof extra;

const memberCodec = (
  kind: Member,
  styles?: Partial<BoardStyles>
): CodecEntry => {
  const attribute =
    kind === 'frame' || kind === 'geo' || kind === 'stroke' || kind === 'text'
      ? `${marker}-${extra[kind]}`
      : undefined;
  const attributes =
    kind === 'arrow'
      ? BOARD_ARROW_ATTRIBUTES
      : [
          `${marker}-place`,
          marker,
          `${marker}-shape-id`,
          `${marker}-size`,
          `${marker}-z-index`,
          ...(attribute ? [attribute] : []),
        ];
  const fields = {
    arrow: ['end', 'start', 'zIndex'],
    frame: ['name', 'place', 'size', 'zIndex'],
    geo: ['geo', 'place', 'size', 'zIndex'],
    image: ['place', 'size', 'zIndex'],
    note: ['place', 'size', 'zIndex'],
    stroke: ['place', 'points', 'size', 'zIndex'],
    text: ['autoSize', 'place', 'size', 'zIndex'],
  }[kind];
  return {
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const shape =
        kind === 'arrow'
          ? decodeBoardArrowAttributes(element)
          : kind === 'frame'
            ? decodeBoxAttributes(element, isBoardFramePlace)
            : decodeBoxAttributes(element, isBoardShapePlace);
      if (!shape) return undefined;
      const raw =
        attribute && kind !== 'stroke' ? element.getAttribute(attribute) : null;
      let member: Record<string, unknown> = shape;
      if (kind === 'stroke') {
        const points = readJson(element, `${marker}-points`);
        if (!isBoardStrokePoints(points)) return undefined;
        member = { ...shape, points };
      } else if (kind === 'frame' && raw !== null) {
        member = { ...shape, name: raw };
      } else if (kind === 'text') {
        if (raw !== null && raw !== 'true' && raw !== 'false') {
          reportInvalidBoardAttribute(report, `${marker}-auto-size`, raw);
        }
        member = { autoSize: raw !== 'false', ...shape };
      }
      preserve(...attributes);
      if (kind === 'geo') {
        const known = isBoardGeo(raw);
        if (raw !== null && !known) {
          reportInvalidBoardAttribute(report, `${marker}-geo`, raw);
        }
        member = { ...shape, geo: known ? raw : BOARD_GEO_DEFAULT };
      }
      return styles
        ? {
            ...member,
            ...styles,
            ...decodeBoardStyleAttributes(element, styles, {
              preserve,
              report,
            }),
          }
        : member;
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve('shapeId', ...fields);
      const attrs: Record<string, string | undefined> =
        kind === 'arrow'
          ? encodeBoardArrowAttributes(node)
          : encodeBoardShapeAttributes(node);
      if (attribute) {
        if (kind === 'text') {
          attrs[attribute] =
            typeof node.autoSize === 'boolean'
              ? String(node.autoSize)
              : undefined;
        }
        if (kind === 'stroke') attrs[attribute] = JSON.stringify(node.points);
        if (kind === 'frame' || kind === 'geo') {
          const value = node[extra[kind]];
          attrs[attribute] = typeof value === 'string' ? value : undefined;
        }
      }
      if (styles) {
        Object.assign(
          attrs,
          encodeBoardStyleAttributes(node, styles, preserve)
        );
      }
      attrs[marker] = kind;
      return renderBoardHtmlDiv(
        attrs,
        kind === 'frame' || kind === 'stroke' ? undefined : content
      );
    },
    match: [{ attributes: { [marker]: kind }, tag: 'div' }],
  } as unknown as CodecEntry;
};
export const createBoardNoteHtmlCodec = () =>
  memberCodec('note', BOARD_NOTE_STYLES);
export const createBoardTextHtmlCodec = () =>
  memberCodec('text', BOARD_TEXT_STYLES);
export const createBoardGeoHtmlCodec = () =>
  memberCodec('geo', BOARD_GEO_STYLES);
export const createBoardImageHtmlCodec = () => memberCodec('image');
export const createBoardArrowHtmlCodec = () =>
  memberCodec('arrow', BOARD_ARROW_STYLES);
export const createBoardFrameHtmlCodec = () => memberCodec('frame');
export const createBoardStrokeHtmlCodec = () =>
  memberCodec('stroke', BOARD_STROKE_STYLES);
