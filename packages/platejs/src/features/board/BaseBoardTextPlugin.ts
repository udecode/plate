import type { ElementNode } from '../../core';
import type { BoardShapePlace } from './boardFrame.internal';
import type { BoardSize } from './boardGeometry.internal';
import {
  BOARD_TEXT_SIZE,
  BOARD_TEXT_TYPE,
  defineBoardShape,
} from './boardShape.internal';
import { BOARD_TEXT_STYLES, type BoardStyleSize } from './boardStyle.internal';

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

/** Free text on a board, growing with its content while `autoSize` is true until resized. */
export const BaseBoardTextPlugin = defineBoardShape<
  typeof BOARD_TEXT_TYPE,
  BoardTextElement
>(BOARD_TEXT_TYPE, {
  properties: {
    autoSize: { default: true, kind: 'boolean' },
  },
  size: BOARD_TEXT_SIZE,
  styles: BOARD_TEXT_STYLES,
});
