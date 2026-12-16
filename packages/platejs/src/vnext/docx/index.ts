import { definePlugin, type Descendant, type DocumentValue } from '../core';
import { exportDocxXml, importDocxHtml } from './runtime';

export { exportDocxXml, importDocxHtml };

export const DocxPlugin = definePlugin({
  api: () => ({
    exportXml: (source: DocumentValue | readonly Descendant[]) =>
      exportDocxXml(source),
    importHtml: (html: string) => importDocxHtml(html),
  }),
  key: 'docx',
});
