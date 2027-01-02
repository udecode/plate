import type { FormatRule as CodecEntry } from '../core';
import { isBoardArrowEnd } from './boardArrow.internal';
import { isBoardFramePlace, isBoardShapePlace } from './boardFrame.internal';
import {
  BOARD_GEO_DEFAULT,
  BOARD_SHAPES_SLOT,
  isBoardGeo,
  isBoardSize,
  isStackingKey,
} from './boardGeometry.internal';
import { isBoardStrokePoints } from './boardStroke.internal';
import {
  type BoardStyles,
  BOARD_STYLE_KEYS,
  parseBoardStyle,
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
function reportInvalidBoardAttribute(
  report: BoardHtmlReport,
  attribute: string,
  raw: string
) {
  report({
    action: 'dropped',
    kind: 'attribute',
    message: `Board HTML dropped ${attribute}="${raw}", a value the shape does not take, and gave the shape its default.`,
  });
}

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

export const createBoardHtmlCodec = (): CodecEntry => ({
  compilerCodec: true,
  decode: ({
    element,
    preserve = noop,
    report = noop,
  }: BoardHtmlDecodeContext) => {
    const raw = element.getAttribute('data-editor-html-board-height');
    const height = raw === null ? undefined : Number(raw);
    const valid = height !== undefined && Number.isFinite(height) && height > 0;

    if (raw !== null && !valid) {
      reportInvalidBoardAttribute(report, 'data-editor-html-board-height', raw);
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
});

const marker = 'data-editor-html-board';
const extra = {
  frame: 'name',
  geo: 'geo',
  stroke: 'points',
  text: 'auto-size',
} as const;
export type Member = 'image' | 'note' | 'arrow' | keyof typeof extra;

export const memberCodec = (
  kind: Member,
  styles?: Partial<BoardStyles>
): CodecEntry => {
  const attribute =
    kind === 'frame' || kind === 'geo' || kind === 'stroke' || kind === 'text'
      ? `${marker}-${extra[kind]}`
      : undefined;
  const geometry = kind === 'arrow' ? ['start', 'end'] : ['place', 'size'];
  const attributes = [
    marker,
    `${marker}-shape-id`,
    `${marker}-z-index`,
    ...geometry.map((k) => `${marker}-${k}`),
  ];
  const fields = ['shapeId', 'zIndex', ...geometry];
  const styled = BOARD_STYLE_KEYS.filter((key) => styles && key in styles).map(
    (key) => ({
      key,
      attr: `${marker}-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`,
    })
  );
  for (const { key, attr } of styled) {
    fields.push(key);
    attributes.push(attr);
  }
  if (attribute) {
    attributes.push(attribute);
    fields.push(
      kind === 'text' ? 'autoSize' : attribute.slice(marker.length + 1)
    );
  }
  return {
    compilerCodec: true,
    decode: ({
      element,
      preserve = noop,
      report = noop,
    }: BoardHtmlDecodeContext) => {
      const zIndex = element.getAttribute(`${marker}-z-index`);
      if (!isStackingKey(zIndex)) return undefined;
      const shapeId = element.getAttribute(`${marker}-shape-id`);
      const member: Record<string, unknown> = { zIndex };
      if (shapeId) member.shapeId = shapeId;
      for (const field of geometry) {
        member[field] = readJson(element, `${marker}-${field}`);
      }
      if (kind === 'arrow') {
        if (!isBoardArrowEnd(member.start) || !isBoardArrowEnd(member.end)) {
          return undefined;
        }
      } else {
        const isPlace =
          kind === 'frame' ? isBoardFramePlace : isBoardShapePlace;
        if (!isBoardSize(member.size) || !isPlace(member.place)) {
          return undefined;
        }
      }
      const raw =
        attribute && kind !== 'stroke' ? element.getAttribute(attribute) : null;
      if (kind === 'stroke') {
        const points = readJson(element, `${marker}-points`);
        if (!isBoardStrokePoints(points)) return undefined;
        member.points = points;
      } else if (kind === 'frame' && raw !== null) {
        member.name = raw;
      } else if (kind === 'text') {
        if (raw !== null && raw !== 'true' && raw !== 'false') {
          reportInvalidBoardAttribute(report, `${marker}-auto-size`, raw);
        }
        member.autoSize = raw !== 'false';
      }
      preserve(...attributes);
      if (kind === 'geo') {
        const known = isBoardGeo(raw);
        if (raw !== null && !known) {
          reportInvalidBoardAttribute(report, `${marker}-geo`, raw);
        }
        member.geo = known ? raw : BOARD_GEO_DEFAULT;
      }
      for (const { key, attr } of styled) {
        const value = element.getAttribute(attr);
        const parsed = value === null ? undefined : parseBoardStyle(key, value);
        if (value !== null && parsed === undefined) {
          reportInvalidBoardAttribute(report, attr, value);
        }
        member[key] = parsed ?? styles?.[key];
      }
      return member;
    },
    encode: ({ content, node, preserve = noop }: BoardHtmlEncodeContext) => {
      preserve(...fields);
      const attrs: Record<string, string | number | undefined> = {
        [`${marker}-shape-id`]:
          typeof node.shapeId === 'string' ? node.shapeId : undefined,
        [`${marker}-z-index`]:
          typeof node.zIndex === 'string' ? node.zIndex : undefined,
      };
      for (const field of geometry) {
        attrs[`${marker}-${field}`] = JSON.stringify(node[field]);
      }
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
      for (const { key, attr } of styled) {
        const value = node[key];
        if (typeof value === 'number' || typeof value === 'string') {
          attrs[attr] = value;
        }
      }
      attrs[marker] = kind;
      return renderBoardHtmlDiv(
        attrs,
        kind === 'frame' || kind === 'stroke' ? undefined : content
      );
    },
    match: [{ attributes: { [marker]: kind }, tag: 'div' }],
  };
};
