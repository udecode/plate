import type { Editor } from '../../../core';
import { BaseBoardArrowPlugin } from './BaseBoardArrowPlugin';
import { BaseBoardFramePlugin } from './BaseBoardFramePlugin';
import { BaseBoardGeoPlugin } from './BaseBoardGeoPlugin';
import { BaseBoardImagePlugin } from './BaseBoardImagePlugin';
import { BaseBoardNotePlugin } from './BaseBoardNotePlugin';
import { BaseBoardStrokePlugin } from './BaseBoardStrokePlugin';
import { BaseBoardTextPlugin } from './BaseBoardTextPlugin';

export const boardTypesOf = (editor: Editor) => {
  const arrow = editor.plugin(BaseBoardArrowPlugin);
  const frame = editor.plugin(BaseBoardFramePlugin);
  const geo = editor.plugin(BaseBoardGeoPlugin);
  const image = editor.plugin(BaseBoardImagePlugin);
  const note = editor.plugin(BaseBoardNotePlugin);
  const stroke = editor.plugin(BaseBoardStrokePlugin);
  const text = editor.plugin(BaseBoardTextPlugin);

  return {
    arrow: () => (arrow.installed ? arrow.schema.type : undefined),
    frame: () => (frame.installed ? frame.schema.type : undefined),
    geo: () => (geo.installed ? geo.schema.type : undefined),
    image: () => (image.installed ? image.schema.type : undefined),
    note: () => (note.installed ? note.schema.type : undefined),
    stroke: () => (stroke.installed ? stroke.schema.type : undefined),
    text: () => (text.installed ? text.schema.type : undefined),
  };
};

export type BoardTypes = ReturnType<typeof boardTypesOf>;
