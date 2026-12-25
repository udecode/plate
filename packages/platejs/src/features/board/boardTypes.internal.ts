import type { Editor } from '../../core';
import { BoardArrowPlugin } from './BaseBoardArrowPlugin';
import { BoardFramePlugin } from './BaseBoardFramePlugin';
import { BoardGeoPlugin } from './BaseBoardGeoPlugin';
import { BoardImagePlugin } from './BaseBoardImagePlugin';
import { BoardNotePlugin } from './BaseBoardNotePlugin';
import { BoardStrokePlugin } from './BaseBoardStrokePlugin';
import { BoardTextPlugin } from './BaseBoardTextPlugin';
import { readInstalledBoardNodeType } from './vnextBoardCore.internal';

export const boardTypesOf = (editor: Editor) => ({
  arrow: () => readInstalledBoardNodeType(editor, BoardArrowPlugin.key),
  frame: () => readInstalledBoardNodeType(editor, BoardFramePlugin.key),
  geo: () => readInstalledBoardNodeType(editor, BoardGeoPlugin.key),
  image: () => readInstalledBoardNodeType(editor, BoardImagePlugin.key),
  note: () => readInstalledBoardNodeType(editor, BoardNotePlugin.key),
  stroke: () => readInstalledBoardNodeType(editor, BoardStrokePlugin.key),
  text: () => readInstalledBoardNodeType(editor, BoardTextPlugin.key),
});

export type BoardTypes = ReturnType<typeof boardTypesOf>;
