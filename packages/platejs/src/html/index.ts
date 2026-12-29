import { isServerParser, readTree } from '#html-parser-source';

import {
  type Descendant,
  type DocumentValue,
  type Editor,
  valueGet,
} from '../core';
import { withParsedIds } from '../core/element-ids';
import { assertOptionsObject } from '../interchange/conversion-laws';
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

const isEditor = (value: unknown): value is Editor =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    '~state' in value &&
    'state' in value
  );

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
  const editor = isEditor(editorOrOptions) ? editorOrOptions : undefined;
  const options = editor
    ? maybeOptions
    : (editorOrOptions as HtmlParseOptions | undefined);
  assertOptionsObject('HTML parse', options, true);
  const readOpts = {
    ...options,
    ...(editor
      ? {
          compiledPlugins: editor.state.plugins,
          editor,
          schema: editor.state.schema,
        }
      : { compiledPlugins: resolveCompiledPlugins(options?.plugins) }),
    read: readTree,
    recovery: isServerParser,
  };
  if (options?.slice) return parseHtmlSlice(source, readOpts);
  const result = parseHtmlDocument(source, readOpts);
  return editor && result.ok ? withParsedIds(editor, result) : result;
}

/** Serializes an editor, Plate document, or node list into semantic HTML. */
export function serializeHtml(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: HtmlSerializeOptions
): HtmlSerializeResult {
  assertOptionsObject('HTML serialize', options, true);
  if (isEditor(source)) {
    return serializeDocument(options?.document ?? valueGet(source), {
      ...options,
      compiledPlugins: source.state.plugins,
      editor: source,
      schema: source.state.schema,
    });
  }
  return serializeDocument(source, {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
  });
}
