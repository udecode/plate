import { isServerParser, readTree } from '#html-parser-source';

import {
  type DocumentJSON,
  type Editor,
  facet,
  type NodeJSON,
  schemaFacet,
  valueOf,
} from '../core';
import {
  assertOptionsObject,
  isLiveEditor,
} from '../interchange/conversion-laws';
import {
  parseHtmlDocument,
  parseHtmlSlice,
  serializeDocument,
} from './convert';
import { createHtmlPlugin } from './plugin';
import { resolveCompiledPlugins } from './registry';
import type {
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
} from './types';

export type {
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
};

/** HTML parsing, serialization, and clipboard plugin for Plate editors. */
export const HtmlPlugin =
  /*#__PURE__*/
  createHtmlPlugin(readTree, isServerParser);

/** Parses HTML into a Plate document or slice using an editor or standalone options. */
export function parseHtml(
  source: string,
  editor: Editor,
  options: HtmlParseOptions & { readonly slice: true }
): HtmlSliceParseResult;
export function parseHtml(
  source: string,
  editor: Editor,
  options?: HtmlParseOptions & { readonly slice?: false }
): HtmlDocumentParseResult;
export function parseHtml(
  source: string,
  options: HtmlParseOptions & { readonly slice: true }
): HtmlSliceParseResult;
export function parseHtml(
  source: string,
  options?: HtmlParseOptions & { readonly slice?: false }
): HtmlDocumentParseResult;
export function parseHtml(
  source: string,
  editorOrOptions?: Editor | HtmlParseOptions,
  maybeOptions?: HtmlParseOptions
): HtmlDocumentParseResult | HtmlSliceParseResult {
  const editor = isLiveEditor(editorOrOptions) ? editorOrOptions : undefined;
  const options = editor
    ? maybeOptions
    : (editorOrOptions as HtmlParseOptions | undefined);
  assertOptionsObject('HTML parse', options, true);
  const readOpts = {
    ...options,
    ...(editor
      ? {
          compiledPlugins: editor.plugins,
          editor,
          schema: facet(editor, schemaFacet),
        }
      : { compiledPlugins: resolveCompiledPlugins(options?.plugins) }),
    read: readTree,
    recovery: isServerParser,
  };
  if (options?.slice) return parseHtmlSlice(source, readOpts);
  return parseHtmlDocument(source, readOpts);
}

/** Serializes an editor, Plate document, or node list into semantic HTML. */
export function serializeHtml(
  source: Editor | DocumentJSON | readonly NodeJSON[],
  options?: HtmlSerializeOptions
): HtmlSerializeResult {
  assertOptionsObject('HTML serialize', options, true);
  if (isLiveEditor(source)) {
    const hasExplicitDocument = options?.document !== undefined;
    return serializeDocument(options?.document ?? valueOf(source), {
      ...options,
      compiledPlugins: source.plugins,
      editor: source,
      schema: facet(source, schemaFacet),
      ...(hasExplicitDocument ? {} : { liveSource: source }),
    });
  }
  return serializeDocument(source, {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
  });
}
