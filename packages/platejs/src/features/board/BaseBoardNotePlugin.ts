import type { ElementNode } from '../../core';
import type { BoardShapePlace } from './boardFrame.internal';
import type { BoardSize } from './boardGeometry.internal';
import { BOARD_NOTE_SIZE, defineBoardShape } from './boardShape.internal';
import { BOARD_NOTE_STYLES, type BoardStyleSize } from './boardStyle.internal';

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

/** A sticky note on a board, holding rich text. */
export const BaseBoardNotePlugin = defineBoardShape<
  'boardNote',
  BoardNoteElement
>('boardNote', {
  properties: {},
  size: BOARD_NOTE_SIZE,
  styles: BOARD_NOTE_STYLES,
});
