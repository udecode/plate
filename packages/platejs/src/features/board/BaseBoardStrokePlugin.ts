import {
  definePlugin,
  type Editor,
  EditorSchemaValidationError,
  type ElementNode,
  type NodeKey,
  type Transaction,
} from '../../core';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import {
  boardFramesIn,
  boardLayerOf,
  type BoardShapePlace,
  placeAmong,
} from './boardFrame.internal';
import {
  appendBoardMember,
  boardShapesRootOf,
  type BoardSize,
  definedProps,
  stackingKeyAboveLayer,
} from './boardGeometry.internal';
import { createBoardStrokeHtmlCodec } from './boardHtml.internal';
import {
  BOARD_STROKE_TYPE,
  type BoardInkPoint,
  type BoardStrokePoints,
  boardStrokeReach,
  isBoardStrokePoints,
} from './boardStroke.internal';
import {
  BOARD_STROKE_STYLES,
  type BoardStyles,
  type BoardStyleSize,
  boardStyleProperties,
} from './boardStyle.internal';
import {
  boardNanoid as nanoid,
  createBoardNode,
  readInstalledBoardNodeType,
  readTxRootChildren,
  resolveBoardTarget,
} from './vnextBoardCore.internal';

const toFraction = (value: number, from: number, length: number) =>
  length > 0 ? Math.round(((value - from) / length) * 10_000) / 10_000 : 0.5;

/** Element node representing a freehand stroke on a board. */
export interface BoardStrokeElement extends ElementNode {
  readonly opacity: number;
  readonly place?: BoardShapePlace;
  readonly points?: BoardStrokePoints;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly strokeColor: string;
  readonly strokeWidth: BoardStyleSize;
  readonly type: 'boardStroke' | 'board_stroke';
  readonly zIndex?: string;
}

/** Input options for inserting a freehand stroke onto a board. */
export type BoardStrokeInsertInput = Readonly<{
  points: readonly BoardInkPoint[];
}> &
  Partial<Pick<BoardStyles, keyof typeof BOARD_STROKE_STYLES>>;

const insertStrokeInTx = (
  editor: Editor,
  tx: Transaction,
  type: string,
  { points, ...styles }: BoardStrokeInsertInput,
  { board }: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const root = boardShapesRootOf(tx, board);

  if (
    !root ||
    points.length === 0 ||
    !points.every(
      (point) =>
        Array.isArray(point) &&
        point.length === 3 &&
        Number.isFinite(point[0]) &&
        Number.isFinite(point[1]) &&
        Number.isFinite(point[2])
    )
  ) {
    return undefined;
  }

  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const from = { x: Math.min(...xs), y: Math.min(...ys) };
  const extent = {
    height: Math.max(...ys) - from.y,
    width: Math.max(...xs) - from.x,
  };
  const reach = boardStrokeReach(
    styles.strokeWidth ?? BOARD_STROKE_STYLES.strokeWidth
  );
  const place = { x: from.x - reach, y: from.y - reach };
  const size = {
    height: extent.height + 2 * reach,
    width: extent.width + 2 * reach,
  };
  const frameType = readInstalledBoardNodeType(
    editor,
    BaseBoardFramePlugin.key
  );
  const shapes = readTxRootChildren(tx, root);
  const shapeId = nanoid();

  appendBoardMember(
    tx,
    root,
    createBoardNode(tx.schema, type, {
      ...BOARD_STROKE_STYLES,
      ...definedProps(styles),
      place: placeAmong(boardFramesIn(shapes, frameType).values(), {
        place,
        size,
      }),
      points: points.flatMap(([x, y, pressure]) => [
        toFraction(x, from.x, extent.width),
        toFraction(y, from.y, extent.height),
        Math.round(Math.min(1, Math.max(0, pressure)) * 100) / 100,
      ]),
      shapeId,
      size,
      zIndex: stackingKeyAboveLayer(
        shapes,
        boardLayerOf(type, frameType),
        frameType
      ),
    })
  );

  return shapeId;
};

/**
 * A pen line on a board: a void that stores its points as one value, measured
 * in its box, so a move writes only its place and a resize scales the line
 * while the box keeps its padding.
 */
export const BaseBoardStrokePlugin = definePlugin<
  typeof BOARD_STROKE_TYPE,
  { readonly component?: unknown; readonly [key: string]: unknown },
  BoardStrokeElement,
  Readonly<{
    insert: (
      input: BoardStrokeInsertInput,
      opts: Readonly<{ board: NodeKey | string }>
    ) => string | undefined;
  }>
>({
  commands: ({ editor }) => ({
    insert: (input, opts) => {
      let id: string | undefined;
      editor.tx((tx) => {
        id = insertStrokeInTx(editor, tx, BOARD_STROKE_TYPE, input, opts);
      });

      return id;
    },
  }),
  formats: {
    html: createBoardStrokeHtmlCodec(),
  },
  key: BOARD_STROKE_TYPE,
  node: {
    properties: {
      points: {
        kind: 'json',
        required: true,
        validate: (value: unknown) => {
          if (
            Array.isArray(value) &&
            value.some(
              (point) => typeof point === 'number' && !Number.isFinite(point)
            )
          ) {
            throw new EditorSchemaValidationError(
              'Board stroke points must be JSON-compatible finite numbers.'
            );
          }
          return isBoardStrokePoints(value);
        },
      },
      ...boardStyleProperties(BOARD_STROKE_STYLES),
    },
    type: BOARD_STROKE_TYPE,
    void: true,
  },
  options: {},
  update: ({ editor, schema, tx }) => {
    const type =
      typeof (schema as { readonly type?: unknown } | undefined)?.type ===
      'string'
        ? (schema as { readonly type: string }).type
        : BOARD_STROKE_TYPE;

    return {
      insert: (
        input: BoardStrokeInsertInput,
        opts: Readonly<{ board: NodeKey | string }>
      ) =>
        insertStrokeInTx(
          editor as Editor,
          tx as Transaction,
          type,
          input,
          opts
        ),
    };
  },
});

/** Inserts a freehand stroke shape onto `opts.board` in `target` and returns its `shapeId`. */
export const boardStrokeInsert = (
  target: Editor | Transaction,
  input: BoardStrokeInsertInput,
  opts: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const { editor, tx } = resolveBoardTarget(target);
  const type =
    readInstalledBoardNodeType(editor, BOARD_STROKE_TYPE) ?? BOARD_STROKE_TYPE;
  if (tx) return insertStrokeInTx(editor, tx, type, input, opts);
  let id: string | undefined;
  editor.tx((innerTx) => {
    id = insertStrokeInTx(editor, innerTx, type, input, opts);
  });
  return id;
};
