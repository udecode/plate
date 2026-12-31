import type { Editor } from '../core';
import { readInstalledBoardNodeType } from './boardGeometry.internal';

export const boardTypesOf = (editor: Editor) => {
  const read = (key: string) => () => readInstalledBoardNodeType(editor, key);
  const arrow = read('boardArrow');
  const frame = read('boardFrame');
  return {
    arrow,
    frame,
    links: () => ({ arrow: arrow(), frame: frame() }),
    geo: read('boardGeo'),
    image: read('boardImage'),
    note: read('boardNote'),
    stroke: read('boardStroke'),
    text: read('boardText'),
  };
};

export type BoardTypes = ReturnType<typeof boardTypesOf>;
