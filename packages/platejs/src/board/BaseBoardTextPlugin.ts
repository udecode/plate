import type { Editor, ElementNode, NodeKey, Transaction } from '../core';
import type { BoardShapePlace } from './boardFrame.internal';
import type { BoardSize } from './boardGeometry.internal';
import { BOARD_TEXT_SIZE, BOARD_TEXT_TYPE } from './boardGeometry.internal';
import {
  type BoardShapeInsertProps,
  defineBoardShape,
  runBoardShapeInsert,
} from './boardShape.internal';
import {
  BOARD_TEXT_STYLES,
  type BoardStyles,
  type BoardStyleSize,
} from './boardStyle.internal';

/** Element node representing a free text box on a board. */
export interface BoardTextElement extends ElementNode {
  readonly autoSize?: boolean;
  readonly opacity: number;
  readonly place?: BoardShapePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly strokeColor?: string;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardText' | 'board_text';
  readonly zIndex?: string;
}

/** Input options for inserting a free text box onto a board. */
export type BoardTextInsertInput = BoardShapeInsertProps<
  Partial<Pick<BoardStyles, keyof typeof BOARD_TEXT_STYLES>> &
    Record<string, unknown>
>;

/** Free text on a board, growing with its content while `autoSize` is true until resized. */
export const BoardTextPlugin = defineBoardShape<
  typeof BOARD_TEXT_TYPE,
  BoardTextElement
>(BOARD_TEXT_TYPE, {
  properties: {
    autoSize: { default: true, kind: 'boolean' },
  },
  size: BOARD_TEXT_SIZE,
  styles: BOARD_TEXT_STYLES,
});

const BOARD_TEXT_DEFAULTS = { ...BOARD_TEXT_STYLES, autoSize: true };

/** Inserts a free text box onto `options.board` in `target` and returns its `shapeId`. */
export const boardTextInsert = (
  target: Editor | Transaction,
  props: BoardTextInsertInput,
  options: Readonly<{ board: NodeKey | string }>
): string | undefined =>
  runBoardShapeInsert(
    target,
    BOARD_TEXT_TYPE,
    BOARD_TEXT_SIZE,
    BOARD_TEXT_DEFAULTS,
    props,
    options
  );
