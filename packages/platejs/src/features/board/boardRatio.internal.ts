import type { Editor, ElementNode } from '../../core';
import { BaseBoardImagePlugin } from './BaseBoardImagePlugin';
import type { BoardSize } from './boardGeometry.internal';
import { readInstalledBoardNodeType } from './vnextBoardCore.internal';

export const MIN_SHAPE_SIZE = 8;

export const keepsBoardRatio = (editor: Editor) => {
  const imageType = readInstalledBoardNodeType(
    editor,
    BaseBoardImagePlugin.key
  );

  return ({ type }: ElementNode) =>
    imageType !== undefined && type === imageType;
};

export const flooredSizeKeepingRatio = (
  size: BoardSize,
  side: keyof BoardSize,
  length: number
): BoardSize => {
  const floor = Math.min(1, MIN_SHAPE_SIZE / Math.min(size.height, size.width));

  if (length < size[side] * floor) {
    return { height: size.height * floor, width: size.width * floor };
  }

  return side === 'width'
    ? { height: (length / size.width) * size.height, width: length }
    : { height: length, width: (length / size.height) * size.width };
};
