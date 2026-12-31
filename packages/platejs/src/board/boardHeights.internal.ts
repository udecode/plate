import type { Editor, ElementNode, NodeKey } from '../core';
import type { BoardSize } from './boardGeometry.internal';
import type { BoardFrameEntry, BoardShapeEntry } from './boardMember.internal';

export type BoardNoteHeightStamp = Readonly<{
  autoSize: unknown;
  children: readonly unknown[];
  key: NodeKey;
  sizeHeight: number;
  sizeWidth: number;
  textSize: unknown;
  type: string;
}>;

export type BoardLentHeight = Readonly<{
  height: number;
  stamp: BoardNoteHeightStamp;
  width?: number;
}>;

export type BoardHeightLender = (id: string) => BoardLentHeight | undefined;

type LenderRegistry = WeakMap<Editor, Map<string, BoardHeightLender[]>>;

const MOUNTED_HEIGHTS: LenderRegistry = new WeakMap();

export const boardNoteStampMatches = (
  stamp: BoardNoteHeightStamp,
  entry: BoardFrameEntry | BoardShapeEntry,
  node: ElementNode = entry.node
) =>
  String(stamp.key) === String(entry.key) &&
  stamp.type === node.type &&
  (stamp.autoSize !== false) === (node.autoSize !== false) &&
  stamp.sizeWidth === entry.size.width &&
  stamp.sizeHeight === entry.size.height &&
  stamp.textSize === node.textSize &&
  stamp.children === node.children;

export const lendBoardHeights = (
  presentation: Editor,
  root: string,
  lender: BoardHeightLender
): (() => void) => {
  const roots =
    MOUNTED_HEIGHTS.get(presentation) ?? new Map<string, BoardHeightLender[]>();
  MOUNTED_HEIGHTS.set(presentation, roots);
  const lenders = roots.get(root) ?? [];
  roots.set(root, lenders);
  lenders.push(lender);

  return () => {
    const at = lenders.lastIndexOf(lender);
    if (at === -1) return;
    lenders.splice(at, 1);
    if (!lenders.length) roots.delete(root);
    if (!roots.size) MOUNTED_HEIGHTS.delete(presentation);
  };
};

export const isAutoSizeBoardText = (
  node: ElementNode,
  textType: string | undefined
) =>
  textType !== undefined && node.type === textType && node.autoSize !== false;

export const lentBoardSizeFor = (
  presentation: Editor,
  root: string,
  entry: BoardFrameEntry | BoardShapeEntry,
  textType: string | undefined
): BoardSize => {
  const lender = MOUNTED_HEIGHTS.get(presentation)?.get(root)?.at(-1);
  const lent = lender?.(entry.id);

  if (!lent || !boardNoteStampMatches(lent.stamp, entry)) return entry.size;

  return measuredBoardSize(entry, lent, textType);
};

export const measuredBoardSize = (
  entry: BoardFrameEntry | BoardShapeEntry,
  measured: { height: number; width?: number },
  textType: string | undefined
): BoardSize => ({
  height: Math.max(entry.size.height, measured.height),
  width: isAutoSizeBoardText(entry.node, textType)
    ? Math.max(entry.size.width, measured.width ?? 0)
    : entry.size.width,
});
