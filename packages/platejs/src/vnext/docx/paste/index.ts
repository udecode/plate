import { definePlugin } from '../../core';
import { importDocxHtml } from '../runtime';

export const WordPastePlugin = definePlugin({
  api: () => ({
    parseWordHtml: (html: string) => importDocxHtml(html),
  }),
  key: 'word_paste',
});
