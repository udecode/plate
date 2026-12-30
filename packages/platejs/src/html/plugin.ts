import {
  blockOf,
  dataTransferFormatFacet,
  definePlugin,
  editorOf,
  facet,
  formatFacet,
  isElementNode,
  isTextblock,
  isTextNode,
  type NodeJSON,
  provide,
  schemaFacet,
} from '../core';
import { readHtml, toHtml, toSlice } from './convert';
import { parseLightHtml } from './engine/read';
import type { HtmlTreeReader } from './tree';

const hasContent = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some((n) =>
    isTextNode(n)
      ? n.text.length > 0
      : n.type !== 'paragraph' || hasContent(n.children)
  );

export const createHtmlPlugin = (read: HtmlTreeReader, recovery = false) =>
  definePlugin({
    build: () => [
      provide(formatFacet, {
        format: 'html',
        key: 'html',
        rule: {
          deserialize: (h: unknown) =>
            typeof h === 'string' ? parseLightHtml(h) : [],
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
          if (!hasContent(r.content.nodes) && !/<br\b/i.test(html)) {
            return null;
          }
          const slice = toSlice(r.content);
          const first =
            !r.content.inlineOnly && r.content.nodes.length === 1
              ? r.content.nodes[0]
              : undefined;
          const nodeSpec =
            first && isElementNode(first)
              ? state.schema.nodes[first.type]
              : undefined;
          const target = blockOf(state);
          if (
            first &&
            isElementNode(first) &&
            isTextblock(state, first.type) &&
            !nodeSpec?.isolating &&
            !nodeSpec?.void &&
            nodeSpec?.allowMarks?.length !== 0 &&
            !('listType' in first) &&
            target &&
            target.start < target.end
          ) {
            return { ...slice, openEnd: 1, openStart: 1 };
          }
          return slice;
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
