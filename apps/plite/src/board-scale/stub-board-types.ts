import type { Descendant, Editor } from 'platejs';
import type { AuthoredPage, AuthoredQuery } from 'platejs/authored';

export const SHAPE_TYPES = [
  'boardNote',
  'boardGeo',
  'boardArrow',
  'boardFrame',
  'boardStroke',
] as const;

export const isShapeType = (type: string | undefined) =>
  (SHAPE_TYPES as ReadonlyArray<string | undefined>).includes(type);

export type BoardLayer = 'plite' | 'plate' | 'composed';

export type TypedPosition = 'first' | 'middle' | 'last';

export type PendingPlacement = 'spread' | 'head';

export type BoardIntent = 'plain' | 'suggesting';

export type BoardWorkload = Readonly<{
  shapes: number;
  boards: number;
  arrowsToTyped: number;
  pending: number;
  frameMembers: number;
  position: TypedPosition;
  placement: PendingPlacement;
  intent: BoardIntent;
  dense: boolean;
}>;

export type BoardFault =
  | 'N'
  | 'A'
  | 'S'
  | 'F'
  | 'B'
  | 'position'
  | 'placement'
  | 'intent';

export type BoardPoint = Readonly<{ x: number; y: number }>;

export type BoardCamera = Readonly<{ x: number; y: number; zoom: number }>;

export const VIEWPORT = { height: 800, width: 1280 } as const;

export const PITCH = { x: 200, y: 150 } as const;
export const SIZE = { height: 120, width: 160 } as const;
export const LEAD_PARAGRAPHS = 10;

export const BASE62 =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export const boardRootName = (board: number) => `board:${board}`;

export type TypedTarget = Readonly<{
  board: number;
  root: string;
  shapeId: string;
  textPath: number[];
}>;

export type BoardValue = {
  children: Array<Record<string, unknown>>;
  roots?: Record<string, Array<Record<string, unknown>>>;
};

export type SeededCrossing = Readonly<{
  shapeId: string;
  view: 'typed' | 'origin';
}>;

export type BoardFixture = Readonly<{
  camera: BoardCamera;
  crossings: readonly SeededCrossing[];
  typed: TypedTarget;
  value: BoardValue;
}>;

type BoundEnd = Readonly<{
  anchor: readonly [number, number];
  shape: string;
  x: number;
  y: number;
}>;

export type StoredNode = Readonly<{
  childRoots?: Readonly<{ shapes?: string }>;
  children?: readonly StoredNode[];
  frame?: string;
  place?: BoardPoint &
    Readonly<{ frame?: string; frameOrigin?: BoardPoint; origin?: BoardPoint }>;
  shapeId?: string;
  size?: { height: number; width: number };
  start?: BoundEnd;
  end?: BoundEnd;
  text?: string;
  type?: string;
}>;

export type StoredValue = Readonly<{
  children: readonly StoredNode[];
  roots?: Readonly<Record<string, readonly StoredNode[]>>;
}>;

export type BoardReadback = Readonly<{
  arrowsToTyped: number;
  blockCount: number;
  boards: number;
  collaboration: boolean;
  roots: number;
  typedRoot: string | null;
  frameMembers: number;
  pending: number;
  placement: PendingPlacement | 'none' | 'other';
  shapesInView: number;
  shapesPerBoard: number[];
  typedIndex: number;
  typedPosition: TypedPosition | 'other' | 'missing';
}>;

export type TextTarget = Readonly<{ path: readonly number[]; root?: string }>;

export type BoardEditor = Editor;

export type BoardDriver = Readonly<{
  editor: BoardEditor;
  rootChildren: (root: string) => readonly Descendant[];
  pendingShapes: () => string[];
  select: (target: TextTarget, offset?: number) => void;
  stored: () => StoredValue;
  type: (text: string) => void;
}>;

export type AuthoredChanges = (query: AuthoredQuery) => AuthoredPage;

export const typedIndexOf = (
  count: number,
  workload: Pick<BoardWorkload, 'pending' | 'placement' | 'position'>
) => {
  if (workload.pending > 0 && workload.placement === 'head') {
    return workload.pending;
  }

  const { position } = workload;

  if (position === 'first') return 0;

  return position === 'last' ? count - 1 : Math.floor(count / 2);
};
