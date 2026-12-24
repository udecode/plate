import type { Editor } from '../../core';
import { BaseBoardArrowPlugin } from './BaseBoardArrowPlugin';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import { BaseBoardGeoPlugin } from './BaseBoardGeoPlugin';
import { BaseBoardImagePlugin } from './BaseBoardImagePlugin';
import { BaseBoardNotePlugin } from './BaseBoardNotePlugin';
import { BaseBoardStrokePlugin } from './BaseBoardStrokePlugin';
import { BaseBoardTextPlugin } from './BaseBoardTextPlugin';
import { readInstalledBoardNodeType } from './vnextBoardCore.internal';

export const boardTypesOf = (editor: Editor) => ({
  arrow: () => readInstalledBoardNodeType(editor, BaseBoardArrowPlugin.key),
  frame: () => readInstalledBoardNodeType(editor, BaseBoardFramePlugin.key),
  geo: () => readInstalledBoardNodeType(editor, BaseBoardGeoPlugin.key),
  image: () => readInstalledBoardNodeType(editor, BaseBoardImagePlugin.key),
  note: () => readInstalledBoardNodeType(editor, BaseBoardNotePlugin.key),
  stroke: () => readInstalledBoardNodeType(editor, BaseBoardStrokePlugin.key),
  text: () => readInstalledBoardNodeType(editor, BaseBoardTextPlugin.key),
});

export type BoardTypes = ReturnType<typeof boardTypesOf>;
