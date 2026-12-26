import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  valueGet,
} from '../../core';
import {
  assertDetachedPlugins,
  assertOptionsObject,
  isLiveEditor,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../interchange/conversion-laws';
import {
  assertMdastRootShape,
  resolveMdastDecodeLimits,
} from './internal/markdownAst';
import {
  buildMarkdownHostFromPlugins,
  projectDocumentForMarkdown,
} from './internal/markdownHost';
import {
  decodeMdastWithRuntime,
  parseMarkdownDocumentWithRuntime,
} from './internal/markdownParse';
import {
  buildEditorRuntime,
  createMarkdownRuntimeFromHost,
  type MarkdownRuntime,
} from './internal/markdownRuntime';
import {
  encodeMdastWithRuntime,
  serializeMarkdownWithRuntime,
} from './internal/markdownSerialize';
import { MarkdownPlugin } from './MarkdownPlugin';
import type {
  EditorDocumentValue,
  MarkdownAstDecodeOptions,
  MarkdownAstEncodeOptions,
  MarkdownAstEncodeResult,
  MarkdownDocumentParseResult,
  MarkdownEditorSerializeOptions,
  MarkdownParseOptions,
  MarkdownSerializeOptions,
  MarkdownSerializeResult,
  MdRoot,
  Value,
} from './types';

const buildDetachedRuntime = (
  options: Pick<MarkdownParseOptions, 'plugins' | 'schema'>
): MarkdownRuntime =>
  createMarkdownRuntimeFromHost(
    buildMarkdownHostFromPlugins(
      [MarkdownPlugin, ...options.plugins],
      options.schema
    )
  );

const toDocumentValue = (
  source: EditorDocumentValue | DocumentValue | readonly Descendant[]
): EditorDocumentValue =>
  Array.isArray(source)
    ? { children: source as readonly ElementNode[] }
    : (source as EditorDocumentValue);

/** Parses a Markdown string into a structured document result with diagnostics. */
export const parseMarkdown = <V extends Value = Value>(
  source: string,
  options: MarkdownParseOptions
): MarkdownDocumentParseResult<V> => {
  assertDetachedPlugins('Markdown parse', options);
  resolveLossPolicy(options.lossPolicy);
  resolveTextParseLimits('Markdown', options.limits);
  const { plugins: _p, schema: _s, ...policy } = options;
  return parseMarkdownDocumentWithRuntime<V>(
    buildDetachedRuntime(options),
    source,
    policy
  );
};

/** Decodes an `mdast` root directly into a Plate document without invoking `remark-parse`. */
export const decodeMdast = <V extends Value = Value>(
  ast: MdRoot | MarkdownAstEncodeResult,
  options: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult<V> => {
  assertDetachedPlugins('Markdown AST decode', options);
  resolveLossPolicy(options.lossPolicy);
  resolveMdastDecodeLimits(options.limits);

  if (ast && typeof ast === 'object' && 'ok' in ast && !ast.ok) {
    return Object.freeze({ diagnostics: ast.diagnostics, ok: false });
  }
  const root: MdRoot =
    ast &&
    typeof ast === 'object' &&
    'ast' in ast &&
    (ast as { readonly ast?: unknown }).ast &&
    typeof (ast as { readonly ast?: unknown }).ast === 'object'
      ? (ast as { readonly ast: MdRoot }).ast
      : (ast as MdRoot);

  assertMdastRootShape(root);
  const { plugins: _p, schema: _s, ...policy } = options;
  return decodeMdastWithRuntime<V>(buildDetachedRuntime(options), root, policy);
};

/** Encodes a Plate document into an `mdast` root without invoking `remark-stringify`. */
export const encodeMdast = (
  source: EditorDocumentValue | DocumentValue | readonly Descendant[],
  options: MarkdownAstEncodeOptions
): MarkdownAstEncodeResult => {
  assertDetachedPlugins('Markdown AST encode', options);
  resolveLossPolicy(options.lossPolicy);
  const projection = resolveFormatProjection(options.projection);
  const projected = projectDocumentForMarkdown(
    toDocumentValue(source),
    projection
  );
  const { plugins: _p, projection: _proj, schema: _s, ...policy } = options;
  return encodeMdastWithRuntime(
    buildDetachedRuntime(options),
    projected.document,
    policy,
    projected.diagnostics
  );
};

/** Serializes a live `Editor` to Markdown with structured diagnostics. */
export function serializeMarkdown<V extends Value = Value>(
  source: Editor,
  options?: MarkdownEditorSerializeOptions<V>
): MarkdownSerializeResult;
/** Serializes a detached document value or node list to Markdown with structured diagnostics. */
export function serializeMarkdown(
  source: EditorDocumentValue | DocumentValue | readonly Descendant[],
  options: MarkdownSerializeOptions
): MarkdownSerializeResult;
export function serializeMarkdown(
  source: Editor | EditorDocumentValue | DocumentValue | readonly Descendant[],
  options?: MarkdownEditorSerializeOptions | MarkdownSerializeOptions
): MarkdownSerializeResult {
  if (isLiveEditor(source)) {
    assertOptionsObject('Markdown serialize', options, true);
    const editorOptions = (options ?? {}) as MarkdownEditorSerializeOptions;
    const lossPolicy = resolveLossPolicy(editorOptions.lossPolicy);
    const projection = resolveFormatProjection(editorOptions.projection);
    const {
      document: rawDocOpt,
      projection: _projection,
      ...policy
    } = editorOptions;
    const projected = projectDocumentForMarkdown(
      rawDocOpt ?? valueGet(source),
      projection
    );
    return serializeMarkdownWithRuntime(
      buildEditorRuntime(source),
      projected.document,
      { ...policy, lossPolicy },
      projected.diagnostics
    );
  }

  assertDetachedPlugins('Markdown serialize', options);
  const detachedOptions = options as MarkdownSerializeOptions;
  const lossPolicy = resolveLossPolicy(detachedOptions.lossPolicy);
  const projection = resolveFormatProjection(detachedOptions.projection);
  const {
    plugins: _plugins,
    projection: _projection,
    schema: _schema,
    ...policy
  } = detachedOptions;
  const projected = projectDocumentForMarkdown(
    toDocumentValue(source),
    projection
  );
  return serializeMarkdownWithRuntime(
    buildDetachedRuntime(detachedOptions),
    projected.document,
    { ...policy, lossPolicy },
    projected.diagnostics
  );
}
