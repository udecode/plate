import {
  dataTransferFormatFacet,
  definePlugin,
  editorOf,
  facet,
  formatFacet,
  provide,
  schemaFacet,
} from '../core';
import { readHtml, toSlice } from './convert';
import { adjustHtmlSlice, hasHtmlContent } from './plugin-slice';
import { resolveCodecs } from './registry';
import type { HtmlTreeReader } from './tree';
import { writeHtml } from './write';

export const createHtmlPlugin = (read: HtmlTreeReader, recovery = false) =>
  definePlugin({
    build: () => [
      provide(formatFacet, {
        format: 'html',
        key: 'html',
        rule: {
          deserialize: (h: unknown) => {
            if (typeof h !== 'string') return [];
            const r = readHtml(h, 'document', {
              lossPolicy: 'allow',
              read,
              recovery,
            });
            return r.ok && r.content ? [...r.content.nodes] : [];
          },
        },
      }),
      provide(dataTransferFormatFacet, {
        decode: (html, state) => {
          const editor = editorOf(state);
          const r = readHtml(html, 'slice', {
            compiledPlugins: editor.plugins,
            editor,
            lossPolicy: 'allow',
            read,
            recovery,
            schema: facet(editor, schemaFacet),
          });
          if (!r.ok || !r.content) return null;
          if (!hasHtmlContent(r.content.nodes) && !/<br\b/i.test(html)) {
            return null;
          }
          return adjustHtmlSlice(
            toSlice(r.content),
            r.content.nodes,
            r.content.inlineOnly,
            state
          );
        },
        encode: ({ value }, state) => {
          const editor = editorOf(state);
          return writeHtml(value, {
            codecs: resolveCodecs({
              compiledPlugins: editor.plugins,
              schema: facet(editor, schemaFacet),
            }),
            editor,
            lossPolicy: 'allow',
            report() {},
          });
        },
        type: 'text/html',
      }),
    ],
    key: 'html',
  });
