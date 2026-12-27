import type { Editor, ElementNode, NodeKey, Transaction } from '../core';
import type { BoardShapePlace } from './boardFrame.internal';
import type { BoardSize } from './boardGeometry.internal';
import { BOARD_NOTE_SIZE } from './boardGeometry.internal';
import {
  type BoardShapeInsertProps,
  defineBoardShape,
  runBoardShapeInsert,
} from './boardShape.internal';
import {
  BOARD_NOTE_STYLES,
  type BoardStyles,
  type BoardStyleSize,
} from './boardStyle.internal';

/** Element node representing a sticky note on a board. */
export interface BoardNoteElement extends ElementNode {
  readonly fill: string;
  readonly opacity: number;
  readonly place?: BoardShapePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardNote' | 'board_note';
  readonly zIndex?: string;
}

/** Input options for inserting a sticky note onto a board. */
export type BoardNoteInsertInput = BoardShapeInsertProps<
  Partial<Pick<BoardStyles, keyof typeof BOARD_NOTE_STYLES>> &
    Record<string, unknown>
>;

/** A sticky note on a board, holding rich text. */
export const BoardNotePlugin = defineBoardShape<'boardNote', BoardNoteElement>(
  'boardNote',
  {
    properties: {},
    size: BOARD_NOTE_SIZE,
    styles: BOARD_NOTE_STYLES,
  }
);

/** Inserts a sticky note shape onto `options.board` in `target` and returns its `shapeId`. */
export const boardNoteInsert = (
  target: Editor | Transaction,
  props: BoardNoteInsertInput,
  options: Readonly<{ board: NodeKey | string }>
): string | undefined =>
  runBoardShapeInsert(
    target,
    'boardNote',
    BOARD_NOTE_SIZE,
    BOARD_NOTE_STYLES,
    props,
    options
  );
