import { definePlugin } from '../../core';
import { importDocxHtml } from '../runtime';

/** Plugin exposing Microsoft Word HTML paste parsing via `parseWordHtml`. */
export const WordPastePlugin = definePlugin({
  api: () => ({
    parseWordHtml: (html: string) => importDocxHtml(html),
  }),
  key: 'word_paste',
});
