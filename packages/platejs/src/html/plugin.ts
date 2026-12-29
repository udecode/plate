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
import { compileHtmlToNodes } from './html-parse';
import { getHtmlByteLength } from './htmlLimits.internal';
import type { HtmlTreeReader } from './tree';
import type {
  HtmlApi,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
} from './types';

/** Shared semantic block table driving DOMParser decode and HTML serialization. */
export const SEMANTIC_BLOCK_RULES: ReadonlyArray<
  Readonly<{ tag: string; type: string; void?: true }>
> = [
  { tag: 'p', type: 'paragraph' },
  { tag: 'blockquote', type: 'blockquote' },
  { tag: 'pre', type: 'codeBlock' },
  { tag: 'hr', type: 'horizontalRule', void: true },
  { tag: 'details', type: 'details' },
  { tag: 'summary', type: 'summary' },
  { tag: 'table', type: 'table' },
  { tag: 'tr', type: 'tableRow' },
  { tag: 'td', type: 'tableCell' },
  { tag: 'th', type: 'tableCell' },
  { tag: 'img', type: 'image', void: true },
];

/** Whether content has more than empty lines. */
const hasContent = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) =>
    isTextNode(node)
      ? node.text.length > 0
      : node.type !== 'paragraph' || hasContent(node.children)
  );

const ownOptions = (editor: Editor) => ({
  compiledPlugins: editor.state.plugins,
  editor,
  schema: editor.state.schema,
});

const createHtmlApi = (editor: Editor, read: HtmlTreeReader): HtmlApi => {
  const parse = (source: string, options?: HtmlEditorParseOptions) => {
    assertOptionsObject('HTML parse', options, true);
    const result = parseHtmlDocument(source, {
      ...options,
      ...ownOptions(editor),
      read,
    });
    return result.ok ? withParsedIds(editor, result) : result;
  };
  return {
    deserialize: (html) => {
      const result = readHtml(html, 'document', {
        ...ownOptions(editor),
        lossPolicy: 'allow',
        read,
      });
      return result.ok
        ? [...(result.content?.nodes ?? [])]
        : compileHtmlToNodes(html);
    },
    parse,
    parseDocument: parse,
    parseSlice: (source, options) => {
      assertOptionsObject('HTML parse', options, true);
      return parseHtmlSlice(source, {
        ...options,
        ...ownOptions(editor),
        read,
      });
    },
    serialize: (given) => {
      const isContent =
        Array.isArray(given) || (isObj(given) && 'children' in given);
      const options = isContent
        ? undefined
        : (given as HtmlEditorSerializeOptions | undefined);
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

/** Gives an editor its HTML helpers and its HTML on the clipboard. */
const mountHtml = (editor: Editor, read: HtmlTreeReader) => {
  const api = Object.freeze(createHtmlApi(editor, read));
  const write = (nodes: readonly Descendant[]) =>
    toHtml(nodes, ownOptions(editor));
  editorHtmlTransfers.set(editor, {
    decode: (html, clipboard) => {
      const raw = clipboard.getData('text/html');
      const result = readHtml(html, 'slice', {
        ...ownOptions(editor),
        clipboard,
        lossPolicy: 'allow',
        read,
        // The limit is for what came in, and not for what a cleaner made of it.
        skipMaxBytes:
          Boolean(raw) &&
          raw !== html &&
          getHtmlByteLength(raw) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes,
      });
      if (!result.ok || !result.content) return null;
      return clipboard.getData('text/plain') &&
        !hasContent(result.content.nodes) &&
        !/<br\b/i.test(html)
        ? null
        : toSlice(result.content);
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

/** Makes the HTML plugin for one parser: the browser's own, or the one of a server. */
export const createHtmlPlugin = (read: HtmlTreeReader) =>
  definePlugin({
    build: () => [
      provide(formatFacet, {
        codec: {
          deserialize: (html: unknown) =>
            typeof html === 'string' ? compileHtmlToNodes(html) : [],
          serialize: (given: unknown) =>
            toHtml((Array.isArray(given) ? given : [given]) as Descendant[]),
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
        mount: ({ editor }) => mountHtml(editor, read),
      }),
    ],
    key: 'html',
  });
