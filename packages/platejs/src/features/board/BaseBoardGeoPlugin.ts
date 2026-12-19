import type { ElementNode } from '../../core';
import type { BoardShapePlace } from './boardFrame.internal';
import type { BoardSize } from './boardGeometry.internal';
import {
  BOARD_GEO_DEFAULT,
  BOARD_GEO_SIZE,
  BOARD_GEO_TYPE,
  BOARD_GEOS,
  defineBoardShape,
} from './boardShape.internal';
import {
  BOARD_GEO_STYLES,
  type BoardDash,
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

/** A geometric shape on a board, with a text label. */
export const BaseBoardGeoPlugin = defineBoardShape<
  typeof BOARD_GEO_TYPE,
  BoardGeoElement
>(BOARD_GEO_TYPE, {
  properties: {
    geo: { default: BOARD_GEO_DEFAULT, kind: 'enum', values: BOARD_GEOS },
  },
  size: BOARD_GEO_SIZE,
  styles: BOARD_GEO_STYLES,
});
