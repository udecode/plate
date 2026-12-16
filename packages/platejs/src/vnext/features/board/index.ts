import {
  definePlugin,
  type ElementNode,
  escapeHtmlAttr,
  type NodeKey,
} from '../../core';
import type { SpatialRect } from '../../spatial';

export interface BoardCard extends SpatialRect {
  readonly label: string;
}

export type BoardGeo = 'diamond' | 'ellipse' | 'rectangle' | 'triangle';
export type BoardRestackDirection = 'back' | 'backward' | 'forward' | 'front';
export type BoardStyleSize = 'l' | 'm' | 's' | 'xl';
export type BoardDash = 'dashed' | 'dotted' | 'solid';

export type BoardStyles = Readonly<{
  dash: BoardDash;
  fill: string;
  opacity: number;
  strokeColor: string;
  strokeWidth: BoardStyleSize;
  textSize: BoardStyleSize;
}>;

export type BoardSize = Readonly<{
  height: number;
  width: number;
}>;

export type BoardPlace = Readonly<{
  x: number;
  y: number;
}>;

export type BoardFramePlace = Readonly<{
  origin: BoardPlace;
  x: number;
  y: number;
}>;

export type BoardShapePlace =
  | BoardPlace
  | Readonly<{
      frame: string;
      frameOrigin: BoardPlace;
      x: number;
      y: number;
    }>;

export type BoardArrowAnchor = readonly [number, number];
export type BoardArrowSide = 'end' | 'start';

export type BoardArrowEnd =
  | BoardPlace
  | Readonly<{
      anchor: BoardArrowAnchor;
      shape: string;
      x: number;
      y: number;
    }>;

export type BoardArrowEndInput =
  | BoardPlace
  | string
  | Readonly<{
      anchor?: BoardArrowAnchor;
      shape: string;
    }>;

export type BoardArrowEnds = Readonly<{
  end: BoardPlace;
  start: BoardPlace;
}>;

export type BoardStrokePoints = readonly number[];

export type BoardStrokePath = Readonly<{
  height: number;
  path: string;
  width: number;
}>;

export type BoardInkPoint = readonly [x: number, y: number, pressure: number];

export type BoardUniqueHolder = Readonly<{
  key: NodeKey;
  root: string;
}>;

export type BoardShapeEntry = BoardUniqueHolder &
  Readonly<{
    frame?: string;
    id: string;
    kind: 'shape';
    node: ElementNode;
    place: BoardPlace;
    size: BoardSize;
    zIndex: string;
  }>;

export type BoardFrameEntry = BoardUniqueHolder &
  Readonly<{
    id: string;
    kind: 'frame';
    node: ElementNode;
    origin: BoardPlace;
    place: BoardPlace;
    size: BoardSize;
    zIndex: string;
  }>;

export type BoardArrowEntry = BoardUniqueHolder &
  Readonly<{
    end: BoardArrowEnd;
    id: string;
    kind: 'arrow';
    node: ElementNode;
    start: BoardArrowEnd;
    zIndex: string;
  }>;

export type BoardMemberEntry =
  | BoardArrowEntry
  | BoardFrameEntry
  | BoardShapeEntry;

export interface BoardElement extends ElementNode {
  readonly height?: number;
  readonly id?: string;
  readonly shapeId?: string;
  readonly type: string;
}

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

export interface BoardImageElement extends ElementNode {
  readonly opacity?: number;
  readonly place?: BoardShapePlace;
  readonly shapeId?: string;
  readonly size?: BoardSize;
  readonly type: 'boardImage' | 'board_image';
  readonly zIndex?: string;
}

export interface BoardPluginOptions {
  readonly component?: unknown;
  readonly [key: string]: unknown;
}

export type BoardPluginCommands = Readonly<{
  moveCard: (boardId: string, cardId: string, x: number, y: number) => void;
  upsertCard: (boardId: string, card: BoardCard) => void;
}>;

export type BoardPluginApi = Readonly<{
  arrowEnds: (id: string) => BoardArrowEnds | null;
  listCards: (boardId: string) => BoardCard[];
  shape: (id: string) => BoardMemberEntry | null;
  shapes: (board: NodeKey | string) => BoardMemberEntry[];
  strokePath: (id: string) => BoardStrokePath | null;
}>;

const defaultBoardOptions: BoardPluginOptions = {};

export const BoardPlugin = definePlugin<
  'board',
  BoardPluginOptions,
  BoardElement,
  BoardPluginCommands,
  BoardPluginApi
>({
  api: ({ editor }) => {
    const ed = editor;
    return {
      arrowEnds: (_id: string): BoardArrowEnds | null => null,
      listCards: (boardId: string): BoardCard[] => {
        const recs = ed.read.records();
        const key = `board:${boardId}`;
        const col = Object.hasOwn(recs, key) ? recs[key] : {};
        return Object.values(col) as BoardCard[];
      },
      shape: (_id: string): BoardMemberEntry | null => null,
      shapes: (_board: NodeKey | string): BoardMemberEntry[] => [],
      strokePath: (_id: string): BoardStrokePath | null => null,
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      moveCard: (boardId: string, cardId: string, x: number, y: number) => {
        const existing = ed.read.record(`board:${boardId}`, cardId) as
          | BoardCard
          | undefined;
        if (!existing) return;
        ed.tx((tx) => {
          tx.setRecord(`board:${boardId}`, cardId, { ...existing, x, y });
        });
      },
      upsertCard: (boardId: string, card: BoardCard) => {
        ed.tx((tx) => {
          tx.setRecord(`board:${boardId}`, card.id, card);
        });
      },
    };
  },
  dom: {
    element: () => ({
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  key: 'board',
  node: { type: 'board', void: true },
  options: defaultBoardOptions,
  renderStatic: (node) => {
    const { id } = node as Record<string, unknown>;
    return `<div data-board-id="${escapeHtmlAttr(typeof id === 'string' ? id : '')}"></div>`;
  },
});

export { BoardPlugin as BaseBoardPlugin };

export const BaseBoardArrowPlugin = definePlugin<
  'board_arrow',
  BoardPluginOptions,
  BoardArrowElement
>({
  key: 'board_arrow',
  node: { type: 'board_arrow', void: true },
  options: defaultBoardOptions,
});

export const BaseBoardFramePlugin = definePlugin<
  'board_frame',
  BoardPluginOptions,
  BoardFrameElement
>({
  key: 'board_frame',
  node: { type: 'board_frame', void: true },
  options: defaultBoardOptions,
});

export const BaseBoardGeoPlugin = definePlugin<
  'board_geo',
  BoardPluginOptions,
  BoardGeoElement
>({
  key: 'board_geo',
  node: { type: 'board_geo', void: true },
  options: defaultBoardOptions,
});

export const BaseBoardImagePlugin = definePlugin<
  'board_image',
  BoardPluginOptions,
  BoardImageElement
>({
  key: 'board_image',
  node: { type: 'board_image', void: true },
  options: defaultBoardOptions,
});

export const BaseBoardNotePlugin = definePlugin<
  'board_note',
  BoardPluginOptions,
  BoardNoteElement
>({
  key: 'board_note',
  node: { type: 'board_note', void: true },
  options: defaultBoardOptions,
});

export const BaseBoardStrokePlugin = definePlugin<
  'board_stroke',
  BoardPluginOptions,
  BoardStrokeElement
>({
  key: 'board_stroke',
  node: { type: 'board_stroke', void: true },
  options: defaultBoardOptions,
});

export const BaseBoardTextPlugin = definePlugin<
  'board_text',
  BoardPluginOptions,
  BoardTextElement
>({
  key: 'board_text',
  node: { type: 'board_text', void: true },
  options: defaultBoardOptions,
});
