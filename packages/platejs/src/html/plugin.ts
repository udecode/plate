import { htmlInputSlots } from '#html-platform-source';

import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  formatFacet,
  HtmlCodecPort,
  type InternalSession,
  isTextNode,
  lifecycleFacet,
  provide,
  slotFacet,
  valueGet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { withParsedIds } from '../core/element-ids';
import { isObj } from '../core/plugin-utils';
import { editorHtmlTransfers } from '../core/transfer-formats';
import {
  assertOptionsObject,
  DEFAULT_TEXT_PARSE_LIMITS,
} from '../interchange/conversion-laws';
import {
  parseHtmlDocument,
  parseHtmlSlice,
  readHtml,
  serializeDocument,
  toHtml,
  toSlice,
} from './convert';
import { getHtmlByteLength } from './engine/dom';
import { parseLightHtml } from './engine/read';
import type { HtmlTreeReader } from './tree';
import type { HtmlApi, HtmlParseOptions, HtmlSerializeOptions } from './types';

const hasContent = (nodes: readonly Descendant[]): boolean =>
  nodes.some((n) =>
    isTextNode(n)
      ? n.text.length > 0
      : n.type !== 'paragraph' || hasContent(n.children)
  );
const ownOptions = (editor: Editor) => ({
  compiledPlugins: editor.state.plugins,
  editor,
  schema: editor.state.schema,
});

const createHtmlApi = (
  editor: Editor,
  read: HtmlTreeReader,
  recovery: boolean
): HtmlApi => {
  const parse = (source: string, options?: HtmlParseOptions) => {
    assertOptionsObject('HTML parse', options, true);
    const r = parseHtmlDocument(source, {
      ...options,
      ...ownOptions(editor),
      read,
      recovery,
    });
    return r.ok ? withParsedIds(editor, r) : r;
  };
  return {
    deserialize: (html) => {
      const r = readHtml(html, 'document', {
        ...ownOptions(editor),
        lossPolicy: 'allow',
        read,
        recovery,
      });
      return r.ok ? [...(r.content?.nodes ?? [])] : parseLightHtml(html);
    },
    parse,
    parseDocument: parse,
    parseSlice: (source, options) => {
      assertOptionsObject('HTML parse', options, true);
      return parseHtmlSlice(source, {
        ...options,
        ...ownOptions(editor),
        read,
        recovery,
      });
    },
    serialize: (given) => {
      const isContent =
        Array.isArray(given) || (isObj(given) && 'children' in given);
      const options = isContent
        ? undefined
        : (given as HtmlSerializeOptions | undefined);
      assertOptionsObject('HTML serialize', options, true);
      return serializeDocument(
        isContent
          ? (given as DocumentValue | readonly Descendant[])
          : (options?.document ?? valueGet(editor)),
        { ...options, ...ownOptions(editor) }
      );
    },
  };
};

const mountHtml = (editor: Editor, read: HtmlTreeReader, recovery: boolean) => {
  const api = Object.freeze(createHtmlApi(editor, read, recovery));
  const write = (nodes: readonly Descendant[]) =>
    toHtml(nodes, ownOptions(editor));
  editorHtmlTransfers.set(editor, {
    decode: (html, clipboard) => {
      const raw = clipboard.getData('text/html');
      const r = readHtml(html, 'slice', {
        ...ownOptions(editor),
        clipboard,
        lossPolicy: 'allow',
        read,
        recovery,
        skipMaxBytes:
          Boolean(raw) &&
          raw !== html &&
          getHtmlByteLength(raw) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes,
      });
      if (!r.ok || !r.content) return null;
      return clipboard.getData('text/plain') &&
        !hasContent(r.content.nodes) &&
        !/<br\b/i.test(html)
        ? null
        : toSlice(r.content);
    },
    encode: write,
    parse: api.deserialize,
    serialize: write,
  });
  const session = getRawSession(editor) as InternalSession | undefined;
  session?.replacePort(EditorHtmlApiPort, api as unknown as EditorHtmlPortApi);
  session?.replacePort(HtmlCodecPort, {
    parse: api.deserialize,
    serialize: write,
  });
  return () => {
    editorHtmlTransfers.delete(editor);
  };
};

export const createHtmlPlugin = (read: HtmlTreeReader, recovery = false) =>
  definePlugin({
    build: () => [
      provide(formatFacet, {
        codec: {
          deserialize: (h: unknown) =>
            typeof h === 'string' ? parseLightHtml(h) : [],
          serialize: (g: unknown) =>
            toHtml((Array.isArray(g) ? g : [g]) as Descendant[]),
        },
        format: 'html',
        key: 'html',
      }),
      ...('inputStages' in htmlInputSlots &&
      Array.isArray(htmlInputSlots.inputStages)
        ? [
            provide(slotFacet, {
              component: htmlInputSlots.inputStages,
              name: 'inputStages',
              pluginKey: 'html',
            }),
          ]
        : []),
      provide(lifecycleFacet, {
        key: 'html',
        mount: ({ editor }) => mountHtml(editor, read, recovery),
      }),
    ],
    key: 'html',
  });
