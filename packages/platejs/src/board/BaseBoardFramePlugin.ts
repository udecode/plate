import {
  definePlugin,
  type Editor,
  type ElementNode,
  type NodeKey,
  nodeSchema,
  setProps,
  type Transaction,
} from '../core';
import { nanoid } from '../core/nanoid';
import {
  BOARD_FRAME_SIZE,
  BOARD_FRAME_TYPE,
  type BoardFramePlace,
  boardFramesIn,
  boardLayerOf,
  boardPointOf,
  framedPlace,
  frameTakes,
  isBoardFramePlace,
  isFrameable,
} from './boardFrame.internal';
import {
  appendBoardMember,
  boardRootEntries,
  boardShapesRootOf,
  type BoardSize,
  createBoardNode,
  stackingKeyAboveLayer,
  writeBoard,
} from './boardGeometry.internal';
import { createBoardFrameHtmlCodec } from './boardHtml.internal';
import {
  type BoardMemberOptions,
  boardMemberPlugins,
} from './boardMember.internal';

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
export type BoardFrameInsertInput = Readonly<{
  height?: number;
  name?: string;
  width?: number;
  x?: number;
  y?: number;
}>;

const insertFrameInTx = (
  tx: Transaction,
  type: string,
  {
    height = BOARD_FRAME_SIZE.height,
    name,
    width = BOARD_FRAME_SIZE.width,
    x = 0,
    y = 0,
  }: BoardFrameInsertInput,
  { board }: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const root = boardShapesRootOf(tx, board);

  if (!root) return undefined;

  const entries = boardRootEntries(tx, root);
  const shapes = entries.map((entry) => entry[2]);
  const frames = boardFramesIn(shapes, type);
  const shapeId = nanoid();
  const origin = { x, y };
  const box = { place: origin, size: { height, width } };
  const taken = entries.flatMap(([key, , node]) => {
    if (!isFrameable(node, type)) return [];

    const { frame, point } = boardPointOf(node.place, (id) => frames.get(id));

    return frameTakes(box, {
      content: !(node as { readonly authoredDeleted?: boolean })
        .authoredDeleted,
      frame,
      place: point,
      size: node.size,
    })
      ? [
          {
            key,
            place: framedPlace({ id: shapeId, origin }, point),
          },
        ]
      : [];
  });

  if (
    ![
      x,
      y,
      height,
      width,
      ...taken.flatMap(({ place }) => [place.x, place.y]),
    ].every(Number.isFinite)
  ) {
    return undefined;
  }

  appendBoardMember(
    tx,
    root,
    createBoardNode(tx.state, type, {
      ...(name === undefined ? {} : { name }),
      place: { origin, x, y },
      shapeId,
      size: { height, width },
      zIndex: stackingKeyAboveLayer(shapes, boardLayerOf(type, type), type),
    })
  );
  for (const { key, place } of taken) {
    setProps(tx, key, { place });
  }

  return shapeId;
};

/**
 * A frame on a board: a void that holds the shapes whose places name it.
 * Frames paint behind every other shape and hold no frame.
 */
export const BoardFramePlugin = definePlugin<BoardMemberOptions>({
  key: BOARD_FRAME_TYPE,
  options: {},
  build: ({ options }) =>
    boardMemberPlugins(
      BOARD_FRAME_TYPE,
      nodeSchema(
        {
          properties: {
            name: { kind: 'string' },
            place: {
              kind: 'json',
              required: true,
              validate: isBoardFramePlace,
            },
          },
          type: BOARD_FRAME_TYPE,
          void: true,
        },
        BOARD_FRAME_TYPE
      ),
      createBoardFrameHtmlCodec(),
      options
    ),
});

/** Inserts a grouping frame onto `opts.board` in `target` and returns its `shapeId`. */
export const boardFrameInsert = (
  target: Editor | Transaction,
  input: BoardFrameInsertInput,
  opts: Readonly<{ board: NodeKey | string }>
): string | undefined =>
  writeBoard(
    target,
    (_editor, tx, type) => insertFrameInTx(tx, type, input, opts),
    undefined,
    BOARD_FRAME_TYPE
  );
