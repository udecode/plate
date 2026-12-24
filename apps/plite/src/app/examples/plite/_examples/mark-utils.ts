import type { Editor, Reader } from 'platejs';
import { marksGet, ToggleMark } from 'platejs';

import type { CustomTextKey } from './custom-types.d';

type MarkReadableEditor = Reader;

type MarkToggleableEditor = Pick<Editor, 'update'>;

export const toggleMark = (
  editor: MarkToggleableEditor,
  format: CustomTextKey
) => {
  editor.update((tx) => {
    tx.run(ToggleMark, { key: format });
  });
};

export const isMarkActive = (
  editor: MarkReadableEditor,
  format: CustomTextKey
) => marksGet(editor)?.[format] === true;
