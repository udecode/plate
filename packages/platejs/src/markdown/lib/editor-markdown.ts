import {
  type Descendant,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  valueGet,
} from '../../core';
import type { MarkdownApi } from './MarkdownPlugin';
import type {
  MarkdownAstDecodePolicy,
  MarkdownAstEditorEncodeOptions,
  MarkdownAstEncodeResult,
  MarkdownDocumentParseResult,
  MarkdownEditorSerializeOptions,
  MarkdownParsePolicy,
  MarkdownPlaceholderParseOptions,
  MarkdownPlaceholderParseResult,
  MarkdownSerializeResult,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MdRoot,
} from './types';

const requireMarkdownPort = (editor: Editor): MarkdownApi => {
  const entry = editor.kit?.pluginsByKey?.get('markdown');
  if (entry) {
    const resolved = editor._resolvePlugin('markdown', entry.handle).api as
      | MarkdownApi
      | undefined;
    if (resolved) return resolved;
  }
  const port = editor.getPort(EditorMarkdownApiPort) as MarkdownApi | undefined;
  if (!port) {
    throw new Error(
      'MarkdownPlugin is not installed on this editor. Add MarkdownPlugin to plugins/extensions first.'
    );
  }
  return port;
};

/** Parses Markdown into a document result using `editor`'s installed `MarkdownPlugin`. */
export const markdownParse = <
  V extends readonly Descendant[] = ReadonlyArray<
    ElementNode & { readonly children: readonly any[] }
  >,
>(
  editor: Editor,
  source: string,
  options?: MarkdownParsePolicy
): MarkdownDocumentParseResult<V> =>
  requireMarkdownPort(editor).parse(
    source,
    options
  ) as MarkdownDocumentParseResult<V>;

/** Serializes `editor`'s document (or override) to Markdown via `MarkdownPlugin`. */
export const markdownSerialize = (
  editor: Editor,
  options?: MarkdownEditorSerializeOptions
): MarkdownSerializeResult =>
  requireMarkdownPort(editor).serialize(
    options?.document !== undefined
      ? options
      : { ...options, document: valueGet(editor) }
  );

/** Deserializes Markdown into block descendants using `editor`'s installed `MarkdownPlugin`. */
export const markdownDeserialize = (
  editor: Editor,
  source: string
): readonly Descendant[] => requireMarkdownPort(editor).deserialize(source);

/** Creates an incremental Markdown stream bound to `editor`. */
export const markdownStream = (
  editor: Editor,
  options?: MarkdownStreamOptions
): MarkdownStream => requireMarkdownPort(editor).stream(options);

/** Parses Markdown into a `ContentSlice` using `editor`'s installed `MarkdownPlugin`. */
export const markdownParseSlice = (
  editor: Editor,
  source: string,
  options?: MarkdownParsePolicy
): MarkdownSliceParseResult =>
  requireMarkdownPort(editor).parseSlice(source, options);

/** Parses inline Markdown using `editor`'s installed `MarkdownPlugin`. */
export const markdownParseInline = (
  editor: Editor,
  source: string,
  options?: MarkdownParsePolicy
): MarkdownSliceParseResult =>
  requireMarkdownPort(editor).parseInline(source, options);

/** Parses Markdown placeholders using `editor`'s installed `MarkdownPlugin`. */
export const markdownParsePlaceholders = (
  editor: Editor,
  source: string,
  options: MarkdownPlaceholderParseOptions
): MarkdownPlaceholderParseResult =>
  requireMarkdownPort(editor).parsePlaceholders(source, options);

/** Encodes `editor`'s document to MDAST using `MarkdownPlugin`. */
export const markdownEncodeMdast = (
  editor: Editor,
  options?: MarkdownAstEditorEncodeOptions
): MarkdownAstEncodeResult =>
  requireMarkdownPort(editor).encodeMdast(
    options?.document !== undefined
      ? options
      : { ...options, document: valueGet(editor) }
  );

/** Decodes an MDAST root into a Plate document using `editor`'s `MarkdownPlugin`. */
export const markdownDecodeMdast = (
  editor: Editor,
  ast: MdRoot,
  options?: MarkdownAstDecodePolicy
): MarkdownDocumentParseResult =>
  requireMarkdownPort(editor).decodeMdast(ast, options);
