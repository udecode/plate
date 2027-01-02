import {
  type Editor,
  type ElementNode,
  hasPlugin,
  type NodeJSON,
  type NodeKey,
  type PluginHandle,
  setProps,
  type Transaction,
  type Json,
  replace,
} from '../core';
import { nanoid } from '../core/nanoid';
import {
  ARROW_SIDES,
  BOARD_ARROW_TYPE,
  type BoardArrowAnchor,
  type BoardArrowEnd,
  type BoardArrowSide,
  boardTargetsOn,
  isBoardArrowEnd,
  isBoundArrowEnd,
  resolveBoardArrow,
  arrowEndsOf,
} from './boardArrow.internal';
import {
  BOARD_FRAME_SIZE,
  BOARD_FRAME_TYPE,
  type BoardFramePlace,
  boardFramesIn,
  boardPointOf,
  type BoardShapePlace,
  framedPlace,
  frameTakes,
  isFrameable,
  placeAmong,
} from './boardFrame.internal';
import {
  type BOARD_GEOS,
  type BoardPlace,
  boardRootChildren,
  boardRootEntries,
  boardShapesRootOf,
  type BoardSize,
  definedProps,
  readInstalledBoardNodeType,
  stackingKeyAboveLayer,
  writeBoard,
} from './boardGeometry.internal';
import { boardMembersOf, findUniqueShapeHolder } from './boardMember.internal';
import {
  BoardNotePlugin,
  BoardGeoPlugin,
  BoardTextPlugin,
  shapeMeta,
} from './boardShapePlugins';
import {
  BOARD_STROKE_TYPE,
  type BoardInkPoint,
  type BoardStrokePoints,
  boardStrokeReach,
} from './boardStroke.internal';
import {
  BOARD_ARROW_STYLES,
  BOARD_STROKE_STYLES,
  type BOARD_NOTE_STYLES,
  type BOARD_TEXT_STYLES,
  type BOARD_GEO_STYLES,
  type BoardDash,
  type BoardStyles,
  type BoardStyleSize,
} from './boardStyle.internal';

type Target = Editor | Transaction;
type BoardShapeInsertProps<T = Record<string, unknown>> = Partial<
  BoardPlace &
    BoardSize &
    Readonly<{ children: readonly NodeJSON[]; frame: string }> &
    T
>;
interface BoardBoxElement extends ElementNode {
  readonly place?: BoardShapePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly zIndex?: string;
}
type BoxInput<K extends keyof BoardStyles> = BoardShapeInsertProps<
  Pick<BoardStyles, K> & Record<string, unknown>
>;
type Destination = Readonly<{ board: NodeKey | string }>;
/** Element node representing a free text box on a board. */
export interface BoardTextElement extends BoardBoxElement {
  readonly autoSize?: boolean;
  readonly opacity: number;
  readonly strokeColor?: string;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardText' | 'board_text';
}
/** Input options for inserting a free text box onto a board. */
export type BoardTextInsertInput = BoxInput<keyof typeof BOARD_TEXT_STYLES>;
/** Element node representing a sticky note on a board. */
export interface BoardNoteElement extends BoardBoxElement {
  readonly fill: string;
  readonly opacity: number;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardNote' | 'board_note';
}
/** Input options for inserting a sticky note onto a board. */
export type BoardNoteInsertInput = BoxInput<keyof typeof BOARD_NOTE_STYLES>;
/** The outline a geo shape draws. */
export type BoardGeo = (typeof BOARD_GEOS)[number];
/** Element node representing a geometric shape on a board. */
export interface BoardGeoElement extends BoardBoxElement {
  readonly dash: BoardDash;
  readonly fill: string;
  readonly geo: BoardGeo;
  readonly opacity: number;
  readonly strokeColor: string;
  readonly strokeWidth: BoardStyleSize;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardGeo' | 'board_geo';
}
/** Input options for inserting a geometric shape onto a board. */
export type BoardGeoInsertInput = BoxInput<keyof typeof BOARD_GEO_STYLES>;
/** Element type string for board image shapes. */
export const BOARD_IMAGE_TYPE = 'boardImage';
/** Element node representing an image item on a board. */
export interface BoardImageElement extends BoardBoxElement {
  readonly opacity?: number;
  readonly type: typeof BOARD_IMAGE_TYPE | 'board_image';
}
/** Input options for inserting an image element onto a board. */
export type BoardImageInsertInput = BoardShapeInsertProps<{
  readonly opacity: number;
  readonly url: string;
}>;
/** Element node representing a freehand stroke on a board. */
export interface BoardStrokeElement extends BoardBoxElement {
  readonly opacity: number;
  readonly points?: BoardStrokePoints;
  readonly strokeColor: string;
  readonly strokeWidth: BoardStyleSize;
  readonly type: 'boardStroke' | 'board_stroke';
}
/** Input options for inserting a freehand stroke onto a board. */
export type BoardStrokeInsertInput = Readonly<{
  points: readonly BoardInkPoint[];
}> &
  Partial<Pick<BoardStyles, keyof typeof BOARD_STROKE_STYLES>>;

/** Element node representing a grouping frame on a board. */
export interface BoardFrameElement extends ElementNode {
  readonly fill?: string;
  readonly name?: string;
  readonly opacity?: number;
  readonly place?: BoardFramePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly strokeColor?: string;
  readonly type: 'boardFrame' | 'board_frame';
  readonly zIndex?: string;
}

/** Input options for inserting a new board frame element. */
export type BoardFrameInsertInput = Partial<
  BoardSize & BoardPlace & Readonly<{ name: string }>
>;

export type {
  BoardArrowAnchor,
  BoardArrowEnd,
  BoardArrowEnds,
  BoardArrowSide,
} from './boardArrow.internal';

/** Input specifying an arrow endpoint by position, shape ID, or anchor. */
export type BoardArrowEndInput =
  | BoardPlace
  | string
  | Readonly<{ anchor?: BoardArrowAnchor; shape: string }>;

/** Element node representing a connector arrow on a board. */
export interface BoardArrowElement extends ElementNode {
  readonly dash: BoardDash;
  readonly end?: BoardArrowEnd;
  readonly opacity: number;
  readonly shapeId?: string;
  readonly start?: BoardArrowEnd;
  readonly strokeColor: string;
  readonly strokeWidth: BoardStyleSize;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardArrow' | 'board_arrow';
  readonly zIndex?: string;
}

/** Input options for inserting a new board arrow element. */
export type BoardArrowInsertInput = Readonly<{
  children?: readonly NodeJSON[];
  end: BoardArrowEndInput;
  start: BoardArrowEndInput;
}> &
  Partial<Pick<BoardStyles, keyof typeof BOARD_ARROW_STYLES>>;

function append(
  tx: Transaction,
  root: string,
  type: string,
  props: Record<string, unknown>,
  children?: readonly NodeJSON[]
) {
  const def = tx.state.schema.nodes[type];
  const end = tx.state.doc.size(root);
  const empty = { text: '' };
  const shapeId = nanoid();
  const node: ElementNode = {
    ...def?.defaults,
    ...(props as Record<string, Json | undefined>),
    shapeId,
    type,
    children: children?.length
      ? [...children]
      : def?.void
        ? [empty]
        : [{ children: [empty], type: 'paragraph' }],
  };
  replace(tx, end, end, root, [node]);
  return shapeId;
}
function insertBox(
  editor: Editor,
  tx: Transaction,
  type: string,
  board: Destination['board'],
  size: BoardSize,
  defaults: Readonly<Record<string, unknown>>,
  {
    children,
    frame,
    height = size.height,
    width = size.width,
    x = 0,
    y = 0,
    ...own
  }: BoardShapeInsertProps
) {
  const root = boardShapesRootOf(tx, board);
  if (!root) return undefined;
  const frameType = readInstalledBoardNodeType(editor, BOARD_FRAME_TYPE);
  const shapes = boardRootChildren(tx, root);
  const box = { place: { x, y }, size: { height, width } };
  const place = placeAmong(boardFramesIn(shapes, frameType).values(), box, {
    requested: frame,
  });
  if (![place.x, place.y, height, width].every(Number.isFinite)) {
    return undefined;
  }
  return append(
    tx,
    root,
    type,
    {
      ...defaults,
      ...definedProps(own),
      place,
      size: box.size,
      zIndex: stackingKeyAboveLayer(shapes, 1, frameType),
    },
    children
  );
}
/** Insert a shape registered with defineBoardShape. */
export function boardShapeInsert(
  target: Target,
  shape: PluginHandle,
  props: BoardShapeInsertProps,
  { board }: Destination
) {
  const meta = shapeMeta.get(shape);
  if (!meta) return undefined;
  return writeBoard(
    target,
    (editor, tx, type) =>
      insertBox(editor, tx, type, board, meta.size, meta.defaults, props),
    undefined,
    meta.key
  );
}
function boxInsert<T extends BoardShapeInsertProps>(plugin: PluginHandle) {
  return (target: Target, props: T, options: Destination) =>
    boardShapeInsert(target, plugin, props, options);
}
/** Inserts a geometric shape onto a board and returns its shape ID. */
export const boardGeoInsert =
  /*#__PURE__*/
  boxInsert<BoardGeoInsertInput>(BoardGeoPlugin);
/** Inserts a sticky-note shape onto a board and returns its shape ID. */
export const boardNoteInsert =
  /*#__PURE__*/
  boxInsert<BoardNoteInsertInput>(BoardNotePlugin);
/** Inserts a free-text shape onto a board and returns its shape ID. */
export const boardTextInsert =
  /*#__PURE__*/
  boxInsert<BoardTextInsertInput>(BoardTextPlugin);
/** Inserts an image shape onto a board and returns its shape ID. */
export const boardImageInsert = (
  target: Target,
  { children, ...input }: BoardImageInsertInput,
  { board }: Destination
) =>
  writeBoard(
    target,
    (editor, tx, type) => {
      if (!hasPlugin(editor, 'image') && !hasPlugin(editor, 'upload')) {
        throw new RangeError(
          'Board image shapes hold an image, so install the "image" plugin, the "upload" plugin or both.'
        );
      }
      return insertBox(
        editor,
        tx,
        type,
        board,
        { width: 320, height: 240 },
        {},
        { ...input, children: children?.length ? children : [{ text: '' }] }
      );
    },
    undefined,
    BOARD_IMAGE_TYPE
  );
const toFraction = (value: number, from: number, length: number) =>
  length > 0 ? Math.round(((value - from) / length) * 10_000) / 10_000 : 0.5;

/** Inserts a freehand stroke shape onto a board and returns its shape ID. */
export const boardStrokeInsert = (
  target: Editor | Transaction,
  { points, ...styles }: BoardStrokeInsertInput,
  options: Destination
) =>
  writeBoard(
    target,
    (editor, tx, type) => {
      if (!points.length) return undefined;
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const p of points) {
        if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) {
          return undefined;
        }
        left = Math.min(left, p[0]);
        top = Math.min(top, p[1]);
        right = Math.max(right, p[0]);
        bottom = Math.max(bottom, p[1]);
      }
      const reach = boardStrokeReach(
        styles.strokeWidth ?? BOARD_STROKE_STYLES.strokeWidth
      );
      const size = {
        width: right - left + 2 * reach,
        height: bottom - top + 2 * reach,
      };
      return insertBox(
        editor,
        tx,
        type,
        options.board,
        size,
        BOARD_STROKE_STYLES,
        {
          ...styles,
          x: left - reach,
          y: top - reach,
          points: points.flatMap(([x, y, p]) => [
            toFraction(x, left, right - left),
            toFraction(y, top, bottom - top),
            Math.round(Math.max(0, Math.min(1, p)) * 100) / 100,
          ]),
        }
      );
    },
    undefined,
    BOARD_STROKE_TYPE
  );

/** Insert a frame and keep the enclosed members at their board coordinates. */
export const boardFrameInsert = (
  target: Target,
  {
    height = BOARD_FRAME_SIZE.height,
    name,
    width = BOARD_FRAME_SIZE.width,
    x = 0,
    y = 0,
  }: BoardFrameInsertInput,
  { board }: Destination
) =>
  writeBoard(
    target,
    (_, tx, type) => {
      const root = boardShapesRootOf(tx, board);
      if (!root || ![x, y, width, height].every(Number.isFinite)) {
        return undefined;
      }
      const entries = boardRootEntries(tx, root);
      const shapes = entries.map((e) => e[2]);
      const frames = boardFramesIn(shapes, type);
      const origin = { x, y };
      const box = { place: origin, size: { height, width } };
      const taken = new Map<NodeKey, BoardPlace>();
      for (const [key, , node] of entries) {
        if (!isFrameable(node, type)) continue;
        const { frame, point } = boardPointOf(node.place, (id) =>
          frames.get(id)
        );
        if (
          !frameTakes(box, {
            content: !node.authoredDeleted,
            frame,
            place: point,
            size: node.size,
          })
        ) {
          continue;
        }
        if (!Number.isFinite(point.x - x) || !Number.isFinite(point.y - y)) {
          return undefined;
        }
        taken.set(key, point);
      }
      const id = append(tx, root, type, {
        ...definedProps({ name }),
        place: { origin, x, y },
        size: box.size,
        zIndex: stackingKeyAboveLayer(shapes, 0, type),
      });
      for (const [key, point] of taken) {
        setProps(tx, key, { place: framedPlace({ id, origin }, point) });
      }
      return id;
    },
    undefined,
    BOARD_FRAME_TYPE
  );
function storedOf(input: BoardArrowEndInput): BoardArrowEnd {
  const end = typeof input === 'string' ? { shape: input } : input;
  return 'shape' in end
    ? { anchor: end.anchor ?? [0.5, 0.5], shape: end.shape, x: 0, y: 0 }
    : { x: end.x, y: end.y };
}
function writeEnds(
  editor: Editor,
  tx: Transaction,
  arrow: string,
  root: string,
  ends: Record<BoardArrowSide, BoardArrowEnd>,
  sides: readonly BoardArrowSide[]
) {
  const frame = readInstalledBoardNodeType(editor, BOARD_FRAME_TYPE);
  const target = boardTargetsOn(
    boardMembersOf(tx, { arrow, frame }).member,
    root
  );
  const drawn = resolveBoardArrow(ends, target);
  const written: Partial<typeof ends> = {};
  for (const side of sides) {
    const end = ends[side];
    const bound = isBoundArrowEnd(end);
    const point = bound ? { ...end, ...drawn[side] } : end;
    if (!isBoardArrowEnd(point) || (bound && !target(end.shape))) {
      return undefined;
    }
    written[side] = point;
  }
  return written;
}
/** Insert an arrow, inferring its board from a bound end when omitted. */
export const boardArrowInsert = (
  target: Target,
  { children, start, end, ...styles }: BoardArrowInsertInput,
  { board }: Partial<Destination> = {}
) =>
  writeBoard(
    target,
    (editor, tx, type) => {
      const ends = { start: storedOf(start), end: storedOf(end) };
      const bound = [ends.start, ends.end].find(isBoundArrowEnd);
      const root =
        board === undefined
          ? bound && findUniqueShapeHolder(tx, bound.shape)?.[0].root
          : boardShapesRootOf(tx, board);
      if (!root) return undefined;
      const written = writeEnds(editor, tx, type, root, ends, ARROW_SIDES);
      if (!written) return undefined;
      const frame = readInstalledBoardNodeType(editor, BOARD_FRAME_TYPE);
      return append(
        tx,
        root,
        type,
        {
          ...BOARD_ARROW_STYLES,
          ...definedProps(styles),
          ...written,
          zIndex: stackingKeyAboveLayer(boardRootChildren(tx, root), 1, frame),
        },
        children
      );
    },
    undefined,
    BOARD_ARROW_TYPE
  );
/** Rebind or reposition one end of an arrow. */
export const boardArrowSetEnd = (
  target: Target,
  id: string,
  side: BoardArrowSide,
  input: BoardArrowEndInput
): boolean =>
  writeBoard(
    target,
    (editor, tx, type) => {
      const found = findUniqueShapeHolder(tx, id);
      if (!found) return false;
      const ends = arrowEndsOf(found[1], type);
      if (!ends) return false;
      const { key, root } = found[0];
      const written = writeEnds(
        editor,
        tx,
        type,
        root,
        { ...ends, [side]: storedOf(input) },
        [side]
      );
      if (!written) return false;
      setProps(tx, key, written);
      return true;
    },
    false,
    BOARD_ARROW_TYPE
  );
