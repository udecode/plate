import {
  dataTransferFormatFacet,
  definePlugin,
  editorOf,
  facet,
  formatFacet,
  type NodeJSON,
  provide,
  schemaFacet,
} from '../core';
import { readHtml, toHtml, toSlice } from './convert';
import { adjustHtmlSlice, hasHtmlContent } from './plugin-slice';
import type { HtmlTreeReader } from './tree';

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
          serialize: (g: unknown) =>
            toHtml((Array.isArray(g) ? g : [g]) as NodeJSON[]),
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
        encode: (slice, state) => {
          const editor = editorOf(state);
          return toHtml(slice.value, {
            compiledPlugins: editor.plugins,
            editor,
            schema: facet(editor, schemaFacet),
          });
        },
        type: 'text/html',
      }),
    ],
    key: 'html',
  });
