import type { Editor, ElementNode, NodeKey, Transaction } from '../core';
import type { BoardShapePlace } from './boardFrame.internal';
import type { BoardSize } from './boardGeometry.internal';
import {
  BOARD_GEO_DEFAULT,
  BOARD_GEO_SIZE,
  BOARD_GEO_TYPE,
  BOARD_GEOS,
} from './boardGeometry.internal';
import {
  type BoardShapeInsertProps,
  defineBoardShape,
  runBoardShapeInsert,
} from './boardShape.internal';
import {
  BOARD_GEO_STYLES,
  type BoardDash,
  type BoardStyles,
  type BoardStyleSize,
} from './boardStyle.internal';

/** The outline a geo shape draws. */
export type BoardGeo = (typeof BOARD_GEOS)[number];

/** Element node representing a geometric shape on a board. */
export interface BoardGeoElement extends ElementNode {
  readonly dash: BoardDash;
  readonly fill: string;
  readonly geo: BoardGeo;
  readonly opacity: number;
  readonly place?: BoardShapePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly strokeColor: string;
  readonly strokeWidth: BoardStyleSize;
  readonly textSize: BoardStyleSize;
  readonly type: 'boardGeo' | 'board_geo';
  readonly zIndex?: string;
}

/** Input options for inserting a geometric shape onto a board. */
export type BoardGeoInsertInput = BoardShapeInsertProps<
  Partial<Pick<BoardStyles, keyof typeof BOARD_GEO_STYLES>> &
    Record<string, unknown>
>;

/** A geometric shape on a board, with a text label. */
export const BoardGeoPlugin = defineBoardShape<
  typeof BOARD_GEO_TYPE,
  BoardGeoElement
>(BOARD_GEO_TYPE, {
  properties: {
    geo: { default: BOARD_GEO_DEFAULT, kind: 'enum', values: BOARD_GEOS },
  },
  size: BOARD_GEO_SIZE,
  styles: BOARD_GEO_STYLES,
});

const BOARD_GEO_DEFAULTS = { ...BOARD_GEO_STYLES, geo: BOARD_GEO_DEFAULT };

/** Inserts a geometric shape onto `options.board` in `target` and returns its `shapeId`. */
export const boardGeoInsert = (
  target: Editor | Transaction,
  props: BoardGeoInsertInput,
  options: Readonly<{ board: NodeKey | string }>
): string | undefined =>
  runBoardShapeInsert(
    target,
    BOARD_GEO_TYPE,
    BOARD_GEO_SIZE,
    BOARD_GEO_DEFAULTS,
    props,
    options
  );
