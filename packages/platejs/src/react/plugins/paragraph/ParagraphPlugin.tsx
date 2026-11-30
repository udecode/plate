import { BaseParagraphPlugin } from '../../../lib';
import { toReactPlugin } from '../../core';

export const ParagraphPlugin = toReactPlugin(BaseParagraphPlugin, {
  shortcuts: {
    toggle: {
      handler: ({ editor }) => {
        editor.update((tx) => {
          tx.blocks.reset({ unset: 'level' });
          tx.blocks.set({
            type: editor.plugin(BaseParagraphPlugin).schema.type,
          });
        });
      },
      keys: ['mod+alt+digit0', 'mod+shift+digit0'],
    },
  },
});
