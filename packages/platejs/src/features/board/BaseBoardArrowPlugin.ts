import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeKey,
  type Transaction,
  nodesSet,
} from '../../core';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import {
  BOARD_ARROW_TYPE,
  type BoardArrowAnchor,
  type BoardArrowEnd,
  type BoardArrowSide,
  boardTargetsOn,
  isBoardArrowEnd,
  isBoundArrowEnd,
  resolveBoardArrow,
} from './boardArrow.internal';
import { boardLayerOf } from './boardFrame.internal';
import {
  appendBoardMember,
  type BoardPlace,
  boardShapesRootOf,
  definedProps,
  stackingKeyAboveLayer,
} from './boardGeometry.internal';
import { createBoardArrowHtmlCodec } from './boardHtml.internal';
import { boardNodeMembersOf } from './boardMember.internal';
import {
  BOARD_ARROW_STYLES,
  type BoardDash,
  type BoardStyles,
  type BoardStyleSize,
  boardStyleProperties,
} from './boardStyle.internal';
import {
  boardNanoid as nanoid,
  createBoardNode,
  findUniqueShapeHolder,
  readInstalledBoardNodeType,
  readTxRootChildren,
  resolveBoardTarget,
} from './vnextBoardCore.internal';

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
  children?: readonly Descendant[];
  end: BoardArrowEndInput;
  start: BoardArrowEndInput;
}> &
  Partial<Pick<BoardStyles, keyof typeof BOARD_ARROW_STYLES>>;

const storedOf = (input: BoardArrowEndInput): BoardArrowEnd =>
  typeof input === 'string'
    ? { anchor: [0.5, 0.5], shape: input, x: 0, y: 0 }
    : 'shape' in input
      ? {
          anchor: input.anchor ?? [0.5, 0.5],
          shape: input.shape,
          x: 0,
          y: 0,
        }
      : { x: input.x, y: input.y };

const makeArrowTxOps = (editor: Editor, tx: Transaction, type: string) => {
  const frameType = () =>
    readInstalledBoardNodeType(editor, BaseBoardFramePlugin.key);

  const endsToWrite = (
    ends: Readonly<Record<BoardArrowSide, BoardArrowEnd>>,
    root: string,
    sides: readonly BoardArrowSide[]
  ) => {
    const targetOnBoard = boardTargetsOn(
      boardNodeMembersOf(tx, frameType()).member,
      root
    );
    const drawn = resolveBoardArrow(ends, targetOnBoard);
    const written: Partial<Record<BoardArrowSide, BoardArrowEnd>> = {};

    for (const side of sides) {
      const end = ends[side];
      const point = isBoundArrowEnd(end) ? { ...end, ...drawn[side] } : end;

      if (
        !isBoardArrowEnd(point) ||
        (isBoundArrowEnd(end) && !targetOnBoard(end.shape))
      ) {
        return null;
      }
      written[side] = point;
    }

    return written;
  };

  return {
    insert: (
      { children, end, start, ...styles }: BoardArrowInsertInput,
      { board }: Readonly<{ board?: NodeKey | string }> = {}
    ): string | undefined => {
      const ends = { end: storedOf(end), start: storedOf(start) };
      const named =
        board === undefined ? undefined : boardShapesRootOf(tx, board);
      const bound = [ends.start, ends.end].find(isBoundArrowEnd);
      const root =
        named ?? (bound && findUniqueShapeHolder(tx, bound.shape)?.[0].root);
      const written = root ? endsToWrite(ends, root, ['start', 'end']) : null;

      if (!root || !written || (board !== undefined && !named)) {
        return undefined;
      }

      const resolvedFrameType = frameType();
      const shapeId = nanoid();
      const arrow = createBoardNode(
        tx.schema,
        type,
        {
          ...BOARD_ARROW_STYLES,
          ...definedProps(styles),
          ...written,
          shapeId,
          zIndex: stackingKeyAboveLayer(
            readTxRootChildren(tx, root),
            boardLayerOf(type, resolvedFrameType),
            resolvedFrameType
          ),
        },
        children
      );

      appendBoardMember(tx, root, arrow);

      return shapeId;
    },
    setEnd: (
      id: string,
      side: BoardArrowSide,
      input: BoardArrowEndInput
    ): boolean => {
      const found = findUniqueShapeHolder(tx, id);
      const holder = found?.[0];
      const arrow = found?.[1];

      if (
        !holder ||
        !arrow ||
        !isElementNode(arrow) ||
        arrow.type !== type ||
        !isBoardArrowEnd(arrow.start) ||
        !isBoardArrowEnd(arrow.end)
      ) {
        return false;
      }

      const written = endsToWrite(
        { end: arrow.end, start: arrow.start, [side]: storedOf(input) },
        holder.root,
        [side]
      );

      if (!written) return false;
      nodesSet(tx, written, { at: holder.path, root: holder.root });

      return true;
    },
  };
};

/**
 * An arrow on a board, holding a text label. Each end is stored on the arrow,
 * bound to a shape of the same board or free at a board point.
 */
export const BaseBoardArrowPlugin = definePlugin<
  typeof BOARD_ARROW_TYPE,
  { readonly component?: unknown; readonly [key: string]: unknown },
  BoardArrowElement,
  Readonly<{
    insert: (
      input: BoardArrowInsertInput,
      opts?: Readonly<{ board?: NodeKey | string }>
    ) => string | undefined;
    setEnd: (
      id: string,
      side: BoardArrowSide,
      input: BoardArrowEndInput
    ) => boolean;
  }>
>({
  commands: ({ editor }) => ({
    insert: (input, opts) => {
      let id: string | undefined;
      editor.tx((tx) => {
        id = makeArrowTxOps(editor, tx, BOARD_ARROW_TYPE).insert(input, opts);
      });

      return id;
    },
    setEnd: (id, side, input) => {
      let ok = false;
      editor.tx((tx) => {
        ok = makeArrowTxOps(editor, tx, BOARD_ARROW_TYPE).setEnd(
          id,
          side,
          input
        );
      });

      return ok;
    },
  }),
  formats: {
    html: createBoardArrowHtmlCodec(),
  },
  key: BOARD_ARROW_TYPE,
  node: {
    content: 'paragraph heading',
    defaultChild: 'paragraph',
    object: true,
    properties: {
      end: { kind: 'json', required: true, validate: isBoardArrowEnd },
      start: { kind: 'json', required: true, validate: isBoardArrowEnd },
      ...boardStyleProperties(BOARD_ARROW_STYLES),
    },
    type: BOARD_ARROW_TYPE,
  },
  options: {},
  update: ({ editor, schema, tx }) => {
    const type =
      typeof (schema as { readonly type?: unknown } | undefined)?.type ===
      'string'
        ? (schema as { readonly type: string }).type
        : BOARD_ARROW_TYPE;

    return makeArrowTxOps(editor as Editor, tx as Transaction, type);
  },
});

/** Inserts a connector arrow onto a board in `target` and returns its `shapeId`. */
export const boardArrowInsert = (
  target: Editor | Transaction,
  input: BoardArrowInsertInput,
  opts?: Readonly<{ board?: NodeKey | string }>
): string | undefined => {
  const { editor, tx } = resolveBoardTarget(target);
  const type =
    readInstalledBoardNodeType(editor, BOARD_ARROW_TYPE) ?? BOARD_ARROW_TYPE;
  if (tx) return makeArrowTxOps(editor, tx, type).insert(input, opts);
  let id: string | undefined;
  editor.tx((innerTx) => {
    id = makeArrowTxOps(editor, innerTx, type).insert(input, opts);
  });
  return id;
};

/** Rebinds or repositions one endpoint (`start` or `end`) of board arrow `id` in `target`. */
export const boardArrowSetEnd = (
  target: Editor | Transaction,
  id: string,
  side: BoardArrowSide,
  input: BoardArrowEndInput
): boolean => {
  const { editor, tx } = resolveBoardTarget(target);
  const type =
    readInstalledBoardNodeType(editor, BOARD_ARROW_TYPE) ?? BOARD_ARROW_TYPE;
  if (tx) return makeArrowTxOps(editor, tx, type).setEnd(id, side, input);
  let ok = false;
  editor.tx((innerTx) => {
    ok = makeArrowTxOps(editor, innerTx, type).setEnd(id, side, input);
  });
  return ok;
};
