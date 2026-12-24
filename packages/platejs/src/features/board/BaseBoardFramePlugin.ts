import {
  componentFacet,
  type Editor,
  type ElementNode,
  htmlRule,
  type NodeKey,
  nodeSchema,
  nodesSet,
  type Plugin,
  provide,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import {
  BOARD_FRAME_SIZE,
  BOARD_FRAME_TYPE,
  type BoardFramePlace,
  boardFramesIn,
  boardLayerOf,
  boardPointOf,
  framedPlace,
  frameTakes,
  isFrameable,
} from './boardFrame.internal';
import {
  appendBoardMember,
  boardShapesRootOf,
  type BoardSize,
  stackingKeyAboveLayer,
} from './boardGeometry.internal';
import { createBoardFrameHtmlCodec } from './boardHtml.internal';
import {
  boardNanoid as nanoid,
  createBoardNode,
  readInstalledBoardNodeType,
  readTxRootChildren,
  resolveBoardTarget,
} from './vnextBoardCore.internal';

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

  const shapes = readTxRootChildren(tx, root);
  const frames = boardFramesIn(shapes, type);
  const shapeId = nanoid();
  const origin = { x, y };
  const box = { place: origin, size: { height, width } };
  const taken = shapes.flatMap((node, idx) => {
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
            path: [idx] as const,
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
    createBoardNode(tx.schema, type, {
      ...(name === undefined ? {} : { name }),
      place: { origin, x, y },
      shapeId,
      size: { height, width },
      zIndex: stackingKeyAboveLayer(shapes, boardLayerOf(type, type), type),
    })
  );
  for (const { path, place } of taken) {
    nodesSet(tx, { place }, { at: path, root });
  }

  return shapeId;
};

/**
 * A frame on a board: a void that holds the shapes whose places name it.
 * Frames paint behind every other shape and hold no frame.
 */
export const BaseBoardFramePlugin = defineBuiltinPlugin<{
  readonly component?: unknown;
  readonly [key: string]: unknown;
}>({
  build({ options }) {
    const items: Plugin[] = [
      nodeSchema(
        {
          properties: {
            name: { kind: 'string' },
          },
          type: BOARD_FRAME_TYPE,
          void: true,
        },
        BOARD_FRAME_TYPE
      ),
      htmlRule(BOARD_FRAME_TYPE, createBoardFrameHtmlCodec()),
    ];
    if (options.component != null) {
      items.push(
        provide(componentFacet, {
          component: options.component,
          pluginKey: BOARD_FRAME_TYPE,
          type: BOARD_FRAME_TYPE,
        })
      );
    }
    return items;
  },
  key: BOARD_FRAME_TYPE,
  options: {},
});

/** Inserts a grouping frame onto `opts.board` in `target` and returns its `shapeId`. */
export const boardFrameInsert = (
  target: Editor | Transaction,
  input: BoardFrameInsertInput,
  opts: Readonly<{ board: NodeKey | string }>
): string | undefined => {
  const { editor, tx } = resolveBoardTarget(target);
  const type =
    readInstalledBoardNodeType(editor, BOARD_FRAME_TYPE) ?? BOARD_FRAME_TYPE;
  if (tx) return insertFrameInTx(tx, type, input, opts);
  let id: string | undefined;
  editor.tx((innerTx) => {
    id = insertFrameInTx(innerTx, type, input, opts);
  });
  return id;
};
