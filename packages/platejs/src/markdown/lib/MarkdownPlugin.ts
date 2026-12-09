import type { Options as RemarkStringifyOptions } from 'remark-stringify';

import {
  ContentSlice,
  definePlugin,
  ElementApi,
  PLUGINS,
  TextApi,
  type Descendant,
  type Editor,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  type Element,
  type Value,
  isUrl,
} from '../../core';
import type { RuntimePluginReference } from '../../facade';
import { getPlateNodeMappingContributions } from '../../internal/plugin/collectPlateNodeMappings';
import { getCompiledPlateModel } from '../../internal/plugin/compilePlateModel';
import {
  assertDetachedPlugins,
  assertOptionsObject,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../internal/plugin/conversionLaws';
import { getMarkdownParagraphType } from '../../internal/plugin/markdownParagraph';
import { getPlateRuntimeOwner } from '../../internal/plugin/plateRuntime';
import { getPluginStore } from '../../internal/plugin/pluginStore';
import { readVSCodeLanguage } from '../../internal/utils/vscodeClipboard';
import {
  withPlateFormatCompilation,
  withProjectedFormatEditor,
} from '../../lib/editor/withPlite';
import {
  assertMdastRootShape,
  resolveMdastDecodeLimits,
} from './internal/markdownAst';
import { groupMarkdownInlineRuns } from './internal/markdownDocument';
import { markdownMappingsRegistryKey } from './internal/markdownMappings';
import {
  decodeMdastWithRuntime,
  parseMarkdownDocumentWithRuntime,
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
} from './internal/markdownParse';
import { parseMarkdownPlaceholdersWithRuntime } from './internal/markdownPlaceholders';
import {
  createMarkdownOperationRuntime,
  createMarkdownRuntime,
  type MarkdownRuntime,
  prepareMarkdownRuntime,
  withMarkdownRuntime,
} from './internal/markdownRuntime';
import {
  encodeMdastWithRuntime,
  serializeMarkdownSliceWithRuntime,
  serializeMarkdownWithRuntime,
} from './internal/markdownSerialize';
import { createMarkdownStream } from './internal/markdownStream';
import type { MdRootContent } from './mdast';
import type {
  MarkdownAstDecodeOptions,
  MarkdownAstDecodePolicy,
  MarkdownAstEditorEncodeOptions,
  MarkdownAstEncodeOptions,
  MarkdownAstEncodeResult,
  MarkdownDocumentParseResult,
  MarkdownEditorSerializeOptions,
  MarkdownParseOptions,
  MarkdownParsePolicy,
  MarkdownPlaceholderParseOptions,
  MarkdownPlaceholderParseResult,
  MarkdownSerializeOptions,
  MarkdownSerializeResult,
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamOptions,
  MarkdownSyncPluggable,
  MdRoot,
} from './types';

export type MarkdownPluginState = {
  /** Mark keys serialized as plain text. */
  plainMarks: readonly string[] | null;
  /** Remark plugins used for parsing and serialization. */
  remarkPlugins: readonly MarkdownSyncPluggable[];
  /** Options passed to `remark-stringify`. */
  remarkStringifyOptions: RemarkStringifyOptions | null;
};

export type MarkdownApi<V extends Value = Value> = Readonly<{
  /**
   * Decode a validated `mdast` root directly into an editor document through
   * installed Plate Markdown mappings without invoking `remark-parse`.
   */
  decodeMdast: (
    ast: MdRoot,
    options?: MarkdownAstDecodePolicy
  ) => MarkdownDocumentParseResult<V>;
  /**
   * Encode the editor document (or an explicit `document` override) directly
   * into an `mdast` root without invoking `remark-stringify`.
   */
  encodeMdast: (
    options?: MarkdownAstEditorEncodeOptions<V>
  ) => MarkdownAstEncodeResult;
  parse: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownDocumentParseResult<V>;
  parseInline: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  /**
   * Parse Markdown containing self-closing block placeholder tags (`<Tag ref="..." />`)
   * at the Markdown AST stage, returning flat validated node runs and placeholder
   * references without registering a schema element.
   */
  parsePlaceholders: (
    source: string,
    options: MarkdownPlaceholderParseOptions
  ) => MarkdownPlaceholderParseResult<V>;
  parseSlice: (
    source: string,
    options?: MarkdownParsePolicy
  ) => MarkdownSliceParseResult<V>;
  serialize: (
    options?: MarkdownEditorSerializeOptions<V>
  ) => MarkdownSerializeResult;
  /**
   * Create a stateful incremental streaming Markdown session for block or
   * inline content, returning frozen preview snapshots and a validated final slice.
   */
  stream: (options?: MarkdownStreamOptions) => MarkdownStream<V>;
}>;

const shouldParseMarkdown = (
  data: string,
  source: { files: { length: number }; getData: (format: string) => string }
) => {
  // VS Code's HTML only colors the Markdown source it copied.
  if (
    source.getData('text/html') &&
    readVSCodeLanguage(source) !== 'markdown'
  ) {
    return false;
  }
  if (source.files.length === 0 && isUrl(data)) return false;

  return true;
};

const markdownStateOwners = new WeakMap<object, readonly string[]>();

// A mapping callback sees only its owner's state, and parsing reads Markdown's
// own remark plugins; no other plugin's state can change a conversion.
const getMarkdownOwnerStates = (editor: Editor): readonly unknown[] => {
  const owner = getPlateRuntimeOwner(editor);
  const { revision } = getCompiledPlateModel(owner);
  let owners = markdownStateOwners.get(revision);

  if (!owners) {
    owners = Object.freeze([
      ...new Set([
        PLUGINS.markdown,
        ...getPlateNodeMappingContributions(owner, 'markdown').map(
          ({ owner: mappingOwner }) => mappingOwner
        ),
      ]),
    ]);
    markdownStateOwners.set(revision, owners);
  }

  return owners.map(
    (name) => getPluginStore(owner, name)?.public.get() ?? null
  );
};

const toMarkdownBlocks = (
  runtime: MarkdownRuntime,
  children: readonly Descendant[]
): Element[] =>
  groupMarkdownInlineRuns(children, {
    isBlock: (node) => !runtime.state.schema.isInline(node),
    paragraphType: runtime.registry.type(PLUGINS.paragraph) ?? 'paragraph',
  });

const unwrapSingleOpenBlock = (
  runtime: MarkdownRuntime,
  nodes: readonly Descendant[],
  openStart: number,
  openEnd: number
): readonly Descendant[] | null => {
  if (nodes.length !== 1 || (openStart === 0 && openEnd === 0)) {
    return null;
  }

  let current: Descendant = nodes[0];
  let remainingStart = openStart;
  let remainingEnd = openEnd;

  while (
    (remainingStart > 0 || remainingEnd > 0) &&
    ElementApi.isElement(current) &&
    !runtime.state.schema.isVoid(current)
  ) {
    if (
      current.children.every(
        (child) =>
          !ElementApi.isElement(child) || runtime.state.schema.isInline(child)
      )
    ) {
      return [
        {
          children: current.children,
          type: runtime.registry.type(PLUGINS.paragraph) ?? 'paragraph',
        },
      ];
    }
    if (current.children.length !== 1) return null;
    current = current.children[0];
    remainingStart = Math.max(0, remainingStart - 1);
    remainingEnd = Math.max(0, remainingEnd - 1);
  }

  return [current];
};

const serializeMarkdownDataTransferSlice = (
  runtime: MarkdownRuntime,
  slice: ContentSlice
): string | null => {
  if (slice.content.length === 0) return '';

  const unwrapTypes = runtime.formats.getClipboardUnwrapTypes();
  const nodes =
    unwrapSingleOpenBlock(
      runtime,
      slice.content,
      slice.openStart,
      slice.openEnd
    ) ?? slice.content;
  const result = serializeMarkdownSliceWithRuntime(
    runtime,
    toMarkdownBlocks(runtime, nodes),
    slice.roots,
    unwrapTypes
  );

  return result.ok ? result.data : null;
};

const NEWLINE_RE = /[\r\n]/;
const LINE_SPLIT_RE = /\r\n|\r|\n/;
const EDGE_HORIZONTAL_SPACE_RE = /^[ \t]+|[ \t]+$/g;
const LEADING_PARAGRAPH_SPACE_RE = /^([ \t]+)(?=[^\r\n \t])/;
const TRAILING_PARAGRAPH_SPACE_RE = /[^\r\n \t]([ \t]+)$/;

const isPlainTextLeaf = (
  node: Descendant | undefined
): node is { text: string } =>
  !!node && TextApi.isText(node) && Object.keys(node).length === 1;

const isPlainParagraph = (
  node: Descendant | undefined,
  paragraphType: string
): node is Element =>
  !!node &&
  ElementApi.isElement(node) &&
  node.type === paragraphType &&
  Object.keys(node).length === 2;

const isUnchangedPlainText = (
  content: readonly Descendant[],
  paragraphType: string,
  data: string
) => {
  if (NEWLINE_RE.test(data) || content.length !== 1) return false;
  const [block] = content;

  if (!isPlainParagraph(block, paragraphType) || block.children.length !== 1) {
    return false;
  }
  const [leaf] = block.children;

  return (
    isPlainTextLeaf(leaf) &&
    leaf.text === data.replace(EDGE_HORIZONTAL_SPACE_RE, '')
  );
};

const isNonEmptyMdastParagraph = (node: MdRootContent | undefined) =>
  node?.type === 'paragraph' &&
  !(
    node.children.length === 1 &&
    node.children[0]?.type === 'text' &&
    node.children[0].value === ''
  );

const withEdgeParagraphSpaces = (
  block: Element,
  leading: string,
  trailing: string
): Element => {
  const children = [...block.children];

  if (leading) {
    const first = children[0];

    if (isPlainTextLeaf(first)) {
      children[0] = { text: `${leading}${first.text}` };
    } else {
      children.unshift({ text: leading });
    }
  }
  if (trailing) {
    const lastIndex = children.length - 1;
    const last = children[lastIndex];

    if (isPlainTextLeaf(last)) {
      children[lastIndex] = { text: `${last.text}${trailing}` };
    } else {
      children.push({ text: trailing });
    }
  }

  return { ...block, children };
};

/**
 * Paste inserts what Markdown can represent and reports the rest, as HTML
 * paste does.
 */
const parseMarkdownDataTransferSlice = (
  runtime: MarkdownRuntime,
  data: string,
  report: (
    diagnostic: Readonly<{ impact: 'lossless' | 'lossy'; message: string }>
  ) => void,
  preservePlainTextSpaces = false
): ContentSlice | null => {
  let rootChildren: readonly MdRootContent[] = [];
  const result = parseMarkdownSliceWithRuntime(
    runtime,
    data,
    { lossPolicy: 'allow' },
    preservePlainTextSpaces
      ? {
          onRootChildren: (children) => {
            rootChildren = children;
          },
        }
      : undefined
  );
  const paragraphType = getMarkdownParagraphType(runtime.registry);

  if (
    preservePlainTextSpaces &&
    result.ok &&
    result.diagnostics.length === 0 &&
    isUnchangedPlainText(result.slice.content, paragraphType, data)
  ) {
    return null;
  }

  for (const diagnostic of result.diagnostics) {
    report({
      impact: 'impact' in diagnostic ? diagnostic.impact : 'lossy',
      message: diagnostic.message,
    });
  }

  if (!result.ok || result.slice.content.length === 0) return null;
  if (!preservePlainTextSpaces) return result.slice;

  const { content } = result.slice;
  const lines = data.split(LINE_SPLIT_RE);
  const firstMdast = rootChildren[0];
  const lastMdast = rootChildren.at(-1);
  const firstBlock = content[0];
  const lastBlock = content.at(-1);
  const firstLine = firstMdast?.position?.start.line;
  const lastLine = lastMdast?.position?.end.line;
  const firstRawLine =
    firstLine !== undefined ? (lines[firstLine - 1] ?? '') : '';
  const firstLineText =
    firstLine === 1 && firstRawLine.startsWith('\uFEFF')
      ? firstRawLine.slice(1)
      : firstRawLine;
  const leading =
    firstLine !== undefined &&
    firstLine >= 1 &&
    lines.slice(0, firstLine - 1).every((line) => line.trim() === '')
      ? (LEADING_PARAGRAPH_SPACE_RE.exec(firstLineText)?.[1] ?? '')
      : '';
  const trailing =
    lastLine !== undefined &&
    lastLine >= 1 &&
    lines.slice(lastLine).every((line) => line.trim() === '')
      ? (TRAILING_PARAGRAPH_SPACE_RE.exec(lines[lastLine - 1] ?? '')?.[1] ?? '')
      : '';
  const leadingBlock =
    leading.length > 0 &&
    isNonEmptyMdastParagraph(firstMdast) &&
    isPlainParagraph(firstBlock, paragraphType)
      ? firstBlock
      : null;
  const trailingBlock =
    trailing.length > 0 &&
    isNonEmptyMdastParagraph(lastMdast) &&
    isPlainParagraph(lastBlock, paragraphType)
      ? lastBlock
      : null;

  if (!leadingBlock && !trailingBlock) return result.slice;

  const nextContent = [...content];

  const singleBlock =
    nextContent.length === 1 ? (leadingBlock ?? trailingBlock) : null;

  if (singleBlock) {
    nextContent[0] = withEdgeParagraphSpaces(
      singleBlock,
      leadingBlock ? leading : '',
      trailingBlock ? trailing : ''
    );
  } else {
    if (leadingBlock) {
      nextContent[0] = withEdgeParagraphSpaces(leadingBlock, leading, '');
    }
    if (trailingBlock) {
      nextContent[nextContent.length - 1] = withEdgeParagraphSpaces(
        trailingBlock,
        '',
        trailing
      );
    }
  }

  return ContentSlice.closed(nextContent);
};

export const MarkdownPlugin = definePlugin(PLUGINS.markdown, {
  dataTransferFormats: [
    {
      mimeType: 'text/markdown',
      scope: 'document',
      decode: ({ data, pluginState, registry, report, state }) =>
        parseMarkdownDataTransferSlice(
          createMarkdownOperationRuntime({
            pluginState,
            registry,
            state,
          }),
          data,
          report
        ),
      encode: ({ pluginState, registry, slice, state }) =>
        serializeMarkdownDataTransferSlice(
          createMarkdownOperationRuntime({
            pluginState,
            registry,
            state,
          }),
          slice
        ),
      accept: ({ data, snapshot }) => shouldParseMarkdown(data, snapshot),
    },
    {
      mimeType: 'text/plain',
      scope: 'document',
      decode: ({ data, pluginState, registry, report, state }) =>
        parseMarkdownDataTransferSlice(
          createMarkdownOperationRuntime({
            pluginState,
            registry,
            state,
          }),
          data,
          report,
          true
        ),
      accept: ({ data, snapshot }) => shouldParseMarkdown(data, snapshot),
    },
  ],
  initialState: (): MarkdownPluginState =>
    ({
      [markdownMappingsRegistryKey]: {},
      plainMarks: null,
      remarkPlugins: [],
      remarkStringifyOptions: null,
    }) as MarkdownPluginState,
  validate: ({ editor }) => {
    prepareMarkdownRuntime(editor, editor.plugin(MarkdownPlugin).store.get());
  },
}).extend(({ editor, store }) => ({
  api: ({ editor: context }): MarkdownApi => ({
    decodeMdast: (ast, options) => {
      assertOptionsObject('Markdown AST decode', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveMdastDecodeLimits(options?.limits);
      assertMdastRootShape(ast);

      return withMarkdownRuntime(editor, store.get(), (runtime) =>
        decodeMdastWithRuntime(runtime, ast, options)
      );
    },
    encodeMdast: (options = {}) => {
      assertOptionsObject('Markdown AST encode', options, true);
      resolveLossPolicy(options.lossPolicy);
      const projection = resolveFormatProjection(options.projection);

      return withProjectedFormatEditor(
        editor,
        options.document ?? context.read.value(),
        projection,
        (view, state, projectedDocument, projectionDiagnostics) =>
          encodeMdastWithRuntime(
            createMarkdownRuntime(view, store.get(), state),
            projectedDocument,
            options,
            projectionDiagnostics,
            { skipAssertDocument: true }
          )
      );
    },
    parse: (source, options) =>
      withMarkdownRuntime(editor, store.get(), (runtime) =>
        parseMarkdownDocumentWithRuntime(runtime, source, options)
      ),
    parseInline: (source, options) =>
      withMarkdownRuntime(editor, store.get(), (runtime) =>
        parseMarkdownInlineWithRuntime(runtime, source, options)
      ),
    parsePlaceholders: (source, options) =>
      withMarkdownRuntime(editor, store.get(), (runtime) =>
        parseMarkdownPlaceholdersWithRuntime(runtime, source, options)
      ),
    parseSlice: (source, options) =>
      withMarkdownRuntime(editor, store.get(), (runtime) =>
        parseMarkdownSliceWithRuntime(runtime, source, options)
      ),
    serialize: (options = {}) => {
      assertOptionsObject('Markdown serialization', options, true);
      resolveLossPolicy(options.lossPolicy);
      const projection = resolveFormatProjection(options.projection);

      return withProjectedFormatEditor(
        editor,
        options.document ?? context.read.value(),
        projection,
        (view, state, projectedDocument, projectionDiagnostics) =>
          serializeMarkdownWithRuntime(
            createMarkdownRuntime(view, store.get(), state),
            projectedDocument,
            options,
            projectionDiagnostics,
            { skipAssertDocument: true }
          )
      );
    },
    stream: (options) =>
      createMarkdownStream(
        editor,
        () => store.get(),
        () => getMarkdownOwnerStates(editor),
        options
      ),
  }),
}));

const withDetachedMarkdownRuntime = <T>(
  options: Readonly<{
    plugins: readonly RuntimePluginReference[];
    schema?: EditorApplicationSchema;
  }>,
  run: (runtime: ReturnType<typeof createMarkdownRuntime>) => T
) =>
  withPlateFormatCompilation(
    {
      plugins: [MarkdownPlugin, ...options.plugins],
      ...(options.schema ? { schema: options.schema } : {}),
    },
    ({ editor, readState }) =>
      readState((state) =>
        run(
          createMarkdownRuntime(
            editor,
            editor.plugin(MarkdownPlugin).store.get(),
            state
          )
        )
      )
  );

export const parseMarkdown = (
  source: string,
  options: MarkdownParseOptions
): MarkdownDocumentParseResult => {
  assertDetachedPlugins('Markdown parse', options);
  const { plugins, schema, ...policy } = options;

  resolveLossPolicy(policy.lossPolicy);
  resolveTextParseLimits('Markdown', policy.limits);

  return withDetachedMarkdownRuntime({ plugins, schema }, (runtime) =>
    parseMarkdownDocumentWithRuntime(runtime, source, policy)
  );
};

export const serializeMarkdown = (
  document: EditorDocumentValue,
  options: MarkdownSerializeOptions
): MarkdownSerializeResult => {
  assertDetachedPlugins('Markdown serialization', options);
  const { plugins, schema, ...policy } = options;

  resolveLossPolicy(policy.lossPolicy);
  const projection = resolveFormatProjection(policy.projection);

  return withPlateFormatCompilation(
    { plugins: [MarkdownPlugin, ...plugins], ...(schema ? { schema } : {}) },
    ({ editor, readDocument }) =>
      readDocument(document, projection, (state, ownedDocument, diagnostics) =>
        serializeMarkdownWithRuntime(
          createMarkdownRuntime(
            editor,
            editor.plugin(MarkdownPlugin).store.get(),
            state
          ),
          ownedDocument,
          policy,
          diagnostics,
          { skipAssertDocument: true }
        )
      )
  );
};

/**
 * Decode an `mdast` root directly into a Plate document without requiring
 * `remark-parse` or `unified` at runtime.
 */
export const decodeMdast = (
  ast: MdRoot,
  options: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult => {
  assertDetachedPlugins('Markdown AST decode', options);
  const { plugins, schema, ...policy } = options;

  resolveLossPolicy(policy.lossPolicy);
  resolveMdastDecodeLimits(policy.limits);
  assertMdastRootShape(ast);

  return withDetachedMarkdownRuntime({ plugins, schema }, (runtime) =>
    decodeMdastWithRuntime(runtime, ast, policy)
  );
};

/**
 * Encode a Plate document directly into an `mdast` root without requiring
 * `remark-stringify` or `unified` at runtime.
 */
export const encodeMdast = (
  document: EditorDocumentValue,
  options: MarkdownAstEncodeOptions
): MarkdownAstEncodeResult => {
  assertDetachedPlugins('Markdown AST encode', options);
  const { plugins, schema, ...policy } = options;

  resolveLossPolicy(policy.lossPolicy);
  const projection = resolveFormatProjection(policy.projection);

  return withPlateFormatCompilation(
    { plugins: [MarkdownPlugin, ...plugins], ...(schema ? { schema } : {}) },
    ({ editor, readDocument }) =>
      readDocument(document, projection, (state, ownedDocument, diagnostics) =>
        encodeMdastWithRuntime(
          createMarkdownRuntime(
            editor,
            editor.plugin(MarkdownPlugin).store.get(),
            state
          ),
          ownedDocument,
          policy,
          diagnostics,
          { skipAssertDocument: true }
        )
      )
  );
};
