import {
  compileHtmlToNodes,
  definePlugin,
  type Descendant,
  type DocumentValue,
  renderNodeToHtml,
} from '../core';
import type {
  HtmlApi,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
} from './types';

export { compileHtmlToNodes };

export function serializeNodesToHtml(
  source: DocumentValue | readonly Descendant[]
): string {
  const nodes = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    out += renderNodeToHtml(nodes[i], [i], { includeEditorAttrs: false });
  }
  return out;
}

/** Parse semantic HTML into a Plate document result. */
export function parseHtml(
  source: string,
  _options?: HtmlParseOptions
): HtmlDocumentParseResult {
  return Object.freeze({
    diagnostics: Object.freeze([]),
    document: { children: compileHtmlToNodes(source) },
    ok: true,
  });
}

/** Serialize a Plate document or node list into semantic HTML. */
export function serializeHtml(
  source: DocumentValue | readonly Descendant[],
  _options?: HtmlSerializeOptions
): HtmlSerializeResult {
  return Object.freeze({
    data: serializeNodesToHtml(source),
    diagnostics: Object.freeze([]),
    ok: true,
  });
}

export const HtmlPlugin = definePlugin({
  api: ({ editor }): HtmlApi => ({
    deserialize: (html: string) => compileHtmlToNodes(html),
    parse: (
      source: string,
      options?: HtmlEditorParseOptions
    ): HtmlDocumentParseResult => parseHtml(source, options),
    parseSlice: (
      source: string,
      _options?: HtmlEditorParseOptions
    ): HtmlSliceParseResult =>
      Object.freeze({
        diagnostics: Object.freeze([]),
        ok: true,
        slice: {
          content: compileHtmlToNodes(source),
          openEnd: 0,
          openStart: 0,
        },
      }),
    serialize: (
      sourceOrOptions?:
        | DocumentValue
        | HtmlEditorSerializeOptions
        | readonly Descendant[]
    ): HtmlSerializeResult => {
      const target =
        sourceOrOptions &&
        (Array.isArray(sourceOrOptions) ||
          (typeof sourceOrOptions === 'object' &&
            'children' in sourceOrOptions))
          ? (sourceOrOptions as DocumentValue | readonly Descendant[])
          : ((sourceOrOptions as HtmlEditorSerializeOptions | undefined)
              ?.document ?? editor.read.value());
      return serializeHtml(target);
    },
  }),
  formats: {
    html: {
      deserialize: (input) =>
        typeof input === 'string' ? compileHtmlToNodes(input) : [],
      serialize: (node) =>
        serializeNodesToHtml(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'html',
});
