import type { Options as RemarkStringifyOptions } from 'remark-stringify';

import {
  type ContentSlice,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorMarkdownApiPort,
  type EditorMarkdownPortApi,
  type ElementNode,
  formatFacet,
  getPluginStore,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  nodeGet,
  type PluginDataTransferFormatDeclaration,
  pluginStoreFacet,
  provide,
  valueGet,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import { withParsedIds } from '../../core/element-ids';
import {
  assertDetachedPlugins,
  assertOptionsObject,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from './internal/conversionLaws';
import {
  type EditorDocumentValue,
  isUrl,
  PLUGINS,
  type Value,
} from './internal/coreCompat';
import {
  assertMdastRootShape,
  resolveMdastDecodeLimits,
} from './internal/markdownAst';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from './internal/markdownParagraph';
import {
  decodeMdastWithRuntime,
  parseMarkdownDocumentWithRuntime,
  parseMarkdownInlineWithRuntime,
  parseMarkdownSliceWithRuntime,
} from './internal/markdownParse';
import { parseMarkdownPlaceholdersWithRuntime } from './internal/markdownPlaceholders';
import {
  createMarkdownRuntimeFromHost,
  type MarkdownRuntime,
  type MarkdownRuntimeState,
} from './internal/markdownRuntime';
import {
  encodeMdastWithRuntime,
  serializeMarkdownSliceWithRuntime,
  serializeMarkdownWithRuntime,
} from './internal/markdownSerialize';
import { createMarkdownStream as createMarkdownStreamInternal } from './internal/markdownStream';
import {
  getStandaloneMarkdownHost,
  getStandaloneMarkdownRuntime,
  normalizeStandaloneDocumentForSerialize,
} from './internal/standaloneRuntime';
import {
  buildMarkdownHostFromEditor,
  buildMarkdownHostFromPlugins,
  projectDocumentForMarkdown,
  readPluginRuntimeState,
} from './internal/vnextRuntimeAdapter';
import { readVSCodeLanguage } from './internal/vscodeClipboard';
import type { RootContent } from './mdast';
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

/** Runtime state stored by `MarkdownPlugin` for parsing and serialization. */
export type MarkdownPluginState = {
  /** Mark keys serialized as plain text. */
  plainMarks: readonly string[] | null;
  /** Remark plugins used for parsing and serialization. */
  remarkPlugins: readonly MarkdownSyncPluggable[];
  /** Options passed to `remark-stringify`. */
  remarkStringifyOptions: RemarkStringifyOptions | null;
};

/** Configuration accepted by `MarkdownPlugin.configure(...)`. */
export interface MarkdownPluginOptions {
  readonly initialState?: Partial<MarkdownPluginState>;
  readonly plainMarks?: readonly string[] | null;
  readonly remarkPlugins?: readonly MarkdownSyncPluggable[];
  readonly remarkStringifyOptions?: RemarkStringifyOptions | null;
}

/** Editor-bound Markdown parse, serialize, streaming, and MDAST conversion API. */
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
   * Convenience helper returning parsed block descendants for an editor.
   */
  deserialize: (source: string) => readonly Descendant[];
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

const isLiveEditorLike = (value: unknown): value is Editor =>
  typeof value === 'object' &&
  value !== null &&
  'state' in value &&
  typeof (value as { readonly update?: unknown }).update === 'function' &&
  typeof (value as { readonly subscribe?: unknown }).subscribe === 'function';

const shouldParseMarkdown = (
  data: string,
  source?: {
    files?: { length: number };
    getData?: (format: string) => string;
  }
) => {
  if (
    source?.getData &&
    source.getData('text/html') &&
    readVSCodeLanguage({ getData: source.getData }) !== 'markdown'
  ) {
    return false;
  }
  if ((source?.files?.length ?? 0) === 0 && isUrl(data)) return false;

  return true;
};

const hasRichClipboardHtml = (snapshot: unknown): boolean => {
  const getData = (
    snapshot as { readonly getData?: (mime: string) => string } | undefined
  )?.getData;
  if (typeof getData !== 'function') return false;
  if (readVSCodeLanguage({ getData }) === 'markdown') return false;
  const html = getData.call(snapshot, 'text/html');
  if (!html) return false;
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<meta\b[^>]*>/gi, '')
    .replace(/<\/?(?:html|head|body)\s*>/gi, '');
  return /<[a-z!/]/i.test(stripped);
};

const toMarkdownBlocks = (
  runtime: MarkdownRuntime,
  children: readonly Descendant[]
): ElementNode[] =>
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
    isElementNode(current) &&
    !runtime.state.schema.isVoid(current)
  ) {
    if (
      current.children.every(
        (child) => !isElementNode(child) || runtime.state.schema.isInline(child)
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
  rawSlice: unknown
): string | null => {
  const sliceRec =
    rawSlice && typeof rawSlice === 'object' && !Array.isArray(rawSlice)
      ? (rawSlice as {
          readonly content?: readonly Descendant[];
          readonly fragment?: readonly Descendant[];
          readonly openEnd?: number;
          readonly openStart?: number;
          readonly roots?: ContentSlice['roots'];
        })
      : null;
  const content: readonly Descendant[] = Array.isArray(rawSlice)
    ? (rawSlice as readonly Descendant[])
    : Array.isArray(sliceRec?.content)
      ? sliceRec.content
      : Array.isArray(sliceRec?.fragment)
        ? sliceRec.fragment
        : [];
  if (content.length === 0) return '';

  const openStart =
    typeof sliceRec?.openStart === 'number' ? sliceRec.openStart : 0;
  const openEnd = typeof sliceRec?.openEnd === 'number' ? sliceRec.openEnd : 0;
  const unwrapTypes = runtime.formats.getClipboardUnwrapTypes();
  const nodes =
    unwrapSingleOpenBlock(runtime, content, openStart, openEnd) ?? content;
  const result = serializeMarkdownSliceWithRuntime(
    runtime,
    toMarkdownBlocks(runtime, nodes),
    sliceRec?.roots,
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
  !!node && isTextNode(node) && Object.keys(node).length === 1;

const isPlainParagraph = (
  node: Descendant | undefined,
  paragraphType: string
): node is ElementNode =>
  !!node &&
  isElementNode(node) &&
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

const isNonEmptyMdastParagraph = (node: RootContent | undefined) =>
  node?.type === 'paragraph' &&
  !(
    node.children.length === 1 &&
    node.children[0]?.type === 'text' &&
    node.children[0].value === ''
  );

const withEdgeParagraphSpaces = (
  block: ElementNode,
  leading: string,
  trailing: string
): ElementNode => {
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

const parseMarkdownDataTransferSlice = (
  runtime: MarkdownRuntime,
  data: string,
  report?: (
    diagnostic: Readonly<{ impact: 'lossless' | 'lossy'; message: string }>
  ) => void,
  preservePlainTextSpaces = false
): ContentSlice | null => {
  let rootChildren: readonly RootContent[] = [];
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

  if (report) {
    for (const diagnostic of result.diagnostics) {
      report({
        impact: 'impact' in diagnostic ? diagnostic.impact : 'lossy',
        message: diagnostic.message,
      });
    }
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

  return { content: nextContent, openEnd: 0, openStart: 0 };
};

const PLAIN_TEXT_CODE_BLOCK_TYPES = new Set([
  'code-block',
  'code-line',
  'codeBlock',
  'codeLine',
  'code_block',
  'code_line',
]);

const isSelectionInsidePlainTextElement = (
  editor: unknown,
  state: unknown
): boolean => {
  const liveEditor = isLiveEditorLike(editor) ? editor : null;
  const stateObj =
    state && typeof state === 'object'
      ? (state as Record<string, unknown>)
      : null;

  const rawSel = liveEditor
    ? liveEditor.state.selection
    : stateObj
      ? typeof stateObj.selection === 'function'
        ? (stateObj.selection as () => unknown)()
        : stateObj.selection
      : null;
  if (!rawSel || typeof rawSel !== 'object') return false;

  const rawSchema = liveEditor ? liveEditor.state.schema : stateObj?.schema;
  const schema =
    rawSchema && typeof rawSchema === 'object'
      ? (rawSchema as {
          readonly element?: (type: string) => unknown;
          readonly getElementSlicePolicy?: (
            input: ElementNode | string
          ) => { readonly plainText?: boolean } | undefined;
        })
      : null;

  const readNodeAt = (
    path: readonly number[],
    root: string | undefined
  ): unknown => {
    if (liveEditor) return nodeGet(liveEditor, path, root);
    if (stateObj && typeof stateObj.node === 'function') {
      return (stateObj.node as (p: readonly number[], r?: string) => unknown)(
        path,
        root
      );
    }
    return undefined;
  };

  const isPlainTextPath = (
    path: readonly number[],
    root: string | undefined
  ): boolean => {
    for (let depth = path.length; depth >= 1; depth -= 1) {
      const node = readNodeAt(path.slice(0, depth), root);
      if (!isElementNode(node)) continue;
      if (PLAIN_TEXT_CODE_BLOCK_TYPES.has(node.type)) return true;
      if (schema?.getElementSlicePolicy?.(node)?.plainText === true) {
        return true;
      }
      const elDef = schema?.element?.(node.type) as
        | { readonly slice?: { readonly plainText?: boolean } }
        | undefined;
      if (elDef?.slice?.plainText === true) return true;
    }
    return false;
  };

  const sel = rawSel as Record<string, unknown>;
  const root = typeof sel.root === 'string' ? sel.root : undefined;

  if (
    'anchor' in sel &&
    'focus' in sel &&
    sel.anchor &&
    sel.focus &&
    typeof sel.anchor === 'object' &&
    typeof sel.focus === 'object'
  ) {
    const anchor = sel.anchor as {
      readonly path?: unknown;
      readonly root?: unknown;
    };
    const focus = sel.focus as {
      readonly path?: unknown;
      readonly root?: unknown;
    };
    if (!Array.isArray(anchor.path) || !Array.isArray(focus.path)) {
      return false;
    }
    const selRoot = typeof anchor.root === 'string' ? anchor.root : root;
    return (
      isPlainTextPath(anchor.path as readonly number[], selRoot) &&
      isPlainTextPath(focus.path as readonly number[], selRoot)
    );
  }
  return false;
};

const getRuntimeForDetachedOptions = (
  options?: Pick<MarkdownParseOptions, 'plugins' | 'schema'>
): MarkdownRuntime => {
  if (options && Array.isArray(options.plugins)) {
    const host = buildMarkdownHostFromPlugins(
      [MarkdownPlugin, ...options.plugins],
      options.schema
    );
    return createMarkdownRuntimeFromHost(host);
  }
  return getStandaloneMarkdownRuntime();
};

const readEditorMarkdownState = (
  editor: Editor,
  storeGet?: () => MarkdownPluginState
): MarkdownRuntimeState => {
  if (storeGet) return storeGet();
  const host = buildMarkdownHostFromEditor(editor);
  return host.markdownState as MarkdownRuntimeState;
};

const buildEditorRuntime = (
  editor: Editor,
  storeGet?: () => MarkdownPluginState,
  options?: Readonly<{ fallbackMath?: boolean }>
): MarkdownRuntime => {
  const host = buildMarkdownHostFromEditor(editor, options);
  return createMarkdownRuntimeFromHost(
    host,
    readEditorMarkdownState(editor, storeGet)
  );
};

/** Parses a Markdown string into a structured document result with diagnostics. */
export const parseMarkdown = <V extends Value = Value>(
  source: string,
  options?: MarkdownParseOptions
): MarkdownDocumentParseResult<V> => {
  if (options !== undefined) {
    assertOptionsObject('Markdown parse', options);
    if (options.plugins !== undefined) {
      assertDetachedPlugins('Markdown parse', options);
    }
    resolveLossPolicy(options.lossPolicy);
    resolveTextParseLimits('Markdown', options.limits);
  }
  const runtime = getRuntimeForDetachedOptions(options);
  const { plugins: _p, schema: _s, ...policy } = options ?? {};
  return parseMarkdownDocumentWithRuntime<V>(runtime, source, policy);
};

/**
 * Decodes an `mdast` root directly into a Plate document without invoking `remark-parse`.
 */
export const decodeMdast = <V extends Value = Value>(
  ast: MdRoot | MarkdownAstEncodeResult,
  options?: MarkdownAstDecodeOptions
): MarkdownDocumentParseResult<V> => {
  if (options !== undefined) {
    assertOptionsObject('Markdown AST decode', options);
    if (options.plugins !== undefined) {
      assertDetachedPlugins('Markdown AST decode', options);
    }
    resolveLossPolicy(options.lossPolicy);
    resolveMdastDecodeLimits(options.limits);
  }

  if (ast && typeof ast === 'object' && 'ok' in ast && !ast.ok) {
    return Object.freeze({
      diagnostics: ast.diagnostics,
      ok: false,
    });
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
  const runtime = getRuntimeForDetachedOptions(options);
  const { plugins: _p, schema: _s, ...policy } = options ?? {};
  return decodeMdastWithRuntime<V>(runtime, root, policy);
};

/**
 * Encodes a Plate document into an `mdast` root without invoking `remark-stringify`.
 */
export const encodeMdast = (
  source: EditorDocumentValue | DocumentValue | readonly Descendant[],
  options?: MarkdownAstEncodeOptions
): MarkdownAstEncodeResult => {
  if (options !== undefined) {
    assertOptionsObject('Markdown AST encode', options);
    if (options.plugins !== undefined) {
      assertDetachedPlugins('Markdown AST encode', options);
    }
    resolveLossPolicy(options.lossPolicy);
    resolveFormatProjection(options.projection);
  }
  const projection = resolveFormatProjection(options?.projection);
  const hasPlugins = Boolean(options && Array.isArray(options.plugins));
  const rawDoc: EditorDocumentValue = hasPlugins
    ? Array.isArray(source)
      ? { children: source as ElementNode[] }
      : (source as EditorDocumentValue)
    : normalizeStandaloneDocumentForSerialize(source);
  const projected = projectDocumentForMarkdown(rawDoc, projection);
  const runtime = getRuntimeForDetachedOptions(options);
  const {
    plugins: _p,
    projection: _proj,
    schema: _s,
    ...policy
  } = options ?? {};
  return encodeMdastWithRuntime(
    runtime,
    projected.document,
    policy,
    projected.diagnostics,
    { skipAssertDocument: !hasPlugins }
  );
};

/** Serializes a document value or node list into a Markdown string. */
export function serializeMarkdown(
  source: EditorDocumentValue | DocumentValue | readonly Descendant[]
): string;
/** Serializes a document value, node list, or live Editor to Markdown with structured diagnostics. */
export function serializeMarkdown(
  source: Editor | EditorDocumentValue | DocumentValue | readonly Descendant[],
  options: MarkdownSerializeOptions
): MarkdownSerializeResult;
export function serializeMarkdown(
  source: Editor | EditorDocumentValue | DocumentValue | readonly Descendant[],
  options?: MarkdownSerializeOptions
): string | MarkdownSerializeResult {
  if (options === undefined) {
    const result = serializeMarkdown(source, { lossPolicy: 'allow' });
    return result.ok ? result.data : '';
  }

  assertOptionsObject('Markdown serialize', options);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const projection = resolveFormatProjection(options.projection);
  const {
    plugins: _plugins,
    projection: _projection,
    schema: _schema,
    ...policy
  } = options;

  if (isLiveEditorLike(source)) {
    const runtime = buildEditorRuntime(source);
    const { document: rawDocOpt, ...editorPolicy } =
      policy as MarkdownEditorSerializeOptions;
    const rawDoc = rawDocOpt ?? valueGet(source);
    const projected = projectDocumentForMarkdown(rawDoc, projection);
    return serializeMarkdownWithRuntime(
      runtime,
      projected.document,
      { ...editorPolicy, lossPolicy },
      projected.diagnostics,
      { skipAssertDocument: false }
    );
  }

  const hasPlugins = Array.isArray(options.plugins);
  if (options.plugins !== undefined) {
    assertDetachedPlugins('Markdown serialize', options);
  }
  const runtime = getRuntimeForDetachedOptions(options);
  const rawDoc: EditorDocumentValue = hasPlugins
    ? Array.isArray(source)
      ? { children: source as ElementNode[] }
      : (source as EditorDocumentValue)
    : normalizeStandaloneDocumentForSerialize(source);
  const projected = projectDocumentForMarkdown(rawDoc, projection);
  return serializeMarkdownWithRuntime(
    runtime,
    projected.document,
    { ...policy, lossPolicy },
    projected.diagnostics,
    { skipAssertDocument: !hasPlugins }
  );
}

/**
 * Convenience standalone deserializer returning parsed block descendants.
 * Maps canonical `image` elements to `{ type: 'img' }` when an inline image
 * appears inside a paragraph so legacy standalone callers (AI, m3-probes) stay
 * compatible while running on the full remark/GFM/safety engine.
 */
export function deserializeMarkdown(source: string): ElementNode[] {
  const runtime = getStandaloneMarkdownRuntime();
  const parsed = parseMarkdownDocumentWithRuntime(runtime, source, {
    lossPolicy: 'allow',
  });
  if (!parsed.ok) {
    return [{ children: [{ text: '' }], type: 'paragraph' }];
  }

  // Collapse standalone image-only paragraphs or inline images back to `img`
  // when needed by standalone vNext callers that check `type === 'img'`.
  const convertStandalone = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        out.push(node);
        continue;
      }
      if (!isElementNode(node)) continue;
      if (node.type === 'image') {
        out.push({
          ...node,
          type: 'img',
        });
        continue;
      }
      out.push({
        ...node,
        children: convertStandalone(node.children),
      });
    }
    return out;
  };

  // Merge adjacent paragraph + image + paragraph runs produced by block-image
  // lifting in standalone mode when an image appeared inline in a paragraph.
  const rawBlocks = parsed.document.children;
  const converted = convertStandalone(rawBlocks) as ElementNode[];
  const merged: ElementNode[] = [];
  for (let i = 0; i < converted.length; i += 1) {
    const cur = converted[i];
    const prev = merged.at(-1);
    if (
      cur.type === 'img' &&
      prev?.type === 'paragraph' &&
      !source.includes(`\n\n![`)
    ) {
      const next = converted[i + 1];
      if (next && next.type === 'paragraph') {
        merged[merged.length - 1] = {
          ...prev,
          children: [...prev.children, cur, ...next.children],
        };
        i += 1;
        continue;
      }
      merged[merged.length - 1] = {
        ...prev,
        children: [...prev.children, cur],
      };
      continue;
    }
    if (cur.type === 'img') {
      merged.push({
        children: [cur],
        type: 'paragraph',
      });
      continue;
    }
    merged.push(cur);
  }
  return merged;
}

/** Creates a standalone incremental Markdown stream parser. */
export function createMarkdownStream<V extends Value = Value>(
  options?: MarkdownStreamOptions
): MarkdownStream<V> {
  const host = getStandaloneMarkdownHost();
  const runtime = getStandaloneMarkdownRuntime();
  const standaloneEditor = {
    kit: host.kit,
    read: { schema: host.kit.schema, value: () => ({ children: [] }) },
  } as unknown as Editor;
  return createMarkdownStreamInternal<V>(
    standaloneEditor,
    () => runtime.options,
    () => [],
    options
  );
}

const defaultMarkdownPluginOptions: MarkdownPluginOptions = {
  plainMarks: undefined,
  remarkPlugins: undefined,
  remarkStringifyOptions: undefined,
};

const markdownDataTransferFormats = Object.freeze([
  {
    accept: (ctx: { readonly data?: unknown; readonly snapshot?: unknown }) =>
      typeof ctx.data === 'string' &&
      shouldParseMarkdown(
        ctx.data,
        ctx.snapshot as {
          files?: { length: number };
          getData?: (f: string) => string;
        }
      ),
    decode: (ctx: {
      readonly data?: unknown;
      readonly editor?: unknown;
      readonly report?: (
        diagnostic: Readonly<{ impact: 'lossless' | 'lossy'; message: string }>
      ) => void;
    }) => {
      if (typeof ctx.data !== 'string' || ctx.data.length === 0) {
        return null;
      }
      const runtime = isLiveEditorLike(ctx.editor)
        ? buildEditorRuntime(ctx.editor)
        : getStandaloneMarkdownRuntime();
      return parseMarkdownDataTransferSlice(
        runtime,
        ctx.data,
        ctx.report,
        false
      );
    },
    encode: (ctx: { readonly editor?: unknown; readonly slice?: unknown }) => {
      const runtime = isLiveEditorLike(ctx.editor)
        ? buildEditorRuntime(ctx.editor)
        : getStandaloneMarkdownRuntime();
      return serializeMarkdownDataTransferSlice(runtime, ctx.slice);
    },
    mimeType: 'text/markdown',
    scope: 'document',
    priority: 20,
  },
  {
    accept: (ctx: {
      readonly data?: unknown;
      readonly editor?: unknown;
      readonly snapshot?: unknown;
      readonly state?: unknown;
    }) =>
      typeof ctx.data === 'string' &&
      ctx.data.length > 0 &&
      shouldParseMarkdown(
        ctx.data,
        ctx.snapshot as {
          files?: { length: number };
          getData?: (f: string) => string;
        }
      ) &&
      !hasRichClipboardHtml(ctx.snapshot) &&
      !isSelectionInsidePlainTextElement(ctx.editor, ctx.state),
    decode: (ctx: {
      readonly data?: unknown;
      readonly editor?: unknown;
      readonly report?: (
        diagnostic: Readonly<{ impact: 'lossless' | 'lossy'; message: string }>
      ) => void;
    }) => {
      if (typeof ctx.data !== 'string' || ctx.data.length === 0) {
        return null;
      }
      const runtime = isLiveEditorLike(ctx.editor)
        ? buildEditorRuntime(ctx.editor)
        : getStandaloneMarkdownRuntime();
      return parseMarkdownDataTransferSlice(
        runtime,
        ctx.data,
        ctx.report,
        true
      );
    },
    mimeType: 'text/plain',
    scope: 'document',
    priority: -10,
  },
]);

const createMarkdownApi = (
  editor: Editor,
  state: { readonly get: () => MarkdownPluginState },
  api?: unknown
): MarkdownApi => {
  const getRuntime = (): MarkdownRuntime =>
    buildEditorRuntime(editor, () => state.get());

  const deserialize = (source: string) => {
    const res = parseMarkdownDocumentWithRuntime(
      buildEditorRuntime(editor, () => state.get(), {
        fallbackMath: true,
      }),
      source,
      {
        lossPolicy: 'allow',
      }
    );
    return res.ok ? res.document.children : [];
  };

  if (api && typeof api === 'object') {
    Object.setPrototypeOf(api, { deserialize });
  }

  const out = {
    decodeMdast: (ast: MdRoot, options?: MarkdownAstDecodePolicy) => {
      assertOptionsObject('Markdown AST decode', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveMdastDecodeLimits(options?.limits);
      assertMdastRootShape(ast);
      return decodeMdastWithRuntime(getRuntime(), ast, options);
    },
    encodeMdast: (options?: MarkdownAstEditorEncodeOptions) => {
      assertOptionsObject('Markdown AST encode', options, true);
      resolveLossPolicy(options?.lossPolicy);
      const projection = resolveFormatProjection(options?.projection);
      const rawDoc = options?.document ?? valueGet(editor);
      const projected = projectDocumentForMarkdown(rawDoc, projection);
      const { document: _d, projection: _p, ...policy } = options ?? {};
      return encodeMdastWithRuntime(
        getRuntime(),
        projected.document,
        policy,
        projected.diagnostics
      );
    },
    parse: (source: string, options?: MarkdownParsePolicy) => {
      assertOptionsObject('Markdown parse', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveTextParseLimits('Markdown', options?.limits);
      const parsed = parseMarkdownDocumentWithRuntime(
        getRuntime(),
        source,
        options
      );
      return parsed.ok ? withParsedIds(editor, parsed) : parsed;
    },
    parseInline: (source: string, options?: MarkdownParsePolicy) => {
      assertOptionsObject('Markdown inline parse', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveTextParseLimits('Markdown', options?.limits);
      return parseMarkdownInlineWithRuntime(getRuntime(), source, options);
    },
    parsePlaceholders: (
      source: string,
      options: MarkdownPlaceholderParseOptions
    ) => parseMarkdownPlaceholdersWithRuntime(getRuntime(), source, options),
    parseSlice: (source: string, options?: MarkdownParsePolicy) => {
      assertOptionsObject('Markdown slice parse', options, true);
      resolveLossPolicy(options?.lossPolicy);
      resolveTextParseLimits('Markdown', options?.limits);
      return parseMarkdownSliceWithRuntime(getRuntime(), source, options);
    },
    serialize: (options?: MarkdownEditorSerializeOptions) => {
      assertOptionsObject('Markdown serialize', options, true);
      resolveLossPolicy(options?.lossPolicy);
      const projection = resolveFormatProjection(options?.projection);
      const rawDoc = options?.document ?? valueGet(editor);
      const projected = projectDocumentForMarkdown(rawDoc, projection);
      const { document: _d, projection: _p, ...policy } = options ?? {};
      return serializeMarkdownWithRuntime(
        getRuntime(),
        projected.document,
        policy,
        projected.diagnostics
      );
    },
    stream: (options?: MarkdownStreamOptions) => {
      const ownerKeys = new Set<string>(['markdown']);
      const runtime = getRuntime();
      for (const decoders of runtime.formats.decodeByNode.values()) {
        for (const d of decoders) ownerKeys.add(d.owner);
      }
      for (const decoders of runtime.formats.decodeByTag.values()) {
        for (const d of decoders) ownerKeys.add(d.owner);
      }
      const sortedOwnerKeys = [...ownerKeys].sort();
      return createMarkdownStreamInternal(
        editor,
        () => state.get(),
        () =>
          sortedOwnerKeys.map((k) =>
            readPluginRuntimeState(editor, editor.state.plugins, k)
          ),
        options
      );
    },
  } as MarkdownApi;
  if (!api) {
    Object.setPrototypeOf(out, { deserialize });
  }
  return out;
};

const buildInitialMarkdownState = (
  options?: MarkdownPluginOptions
): MarkdownPluginState => {
  const rawPlugins =
    options?.initialState?.remarkPlugins ?? options?.remarkPlugins ?? [];
  const frozenPlugins = Object.freeze(
    rawPlugins.map((entry) =>
      Array.isArray(entry)
        ? Object.freeze([...entry])
        : entry && typeof entry === 'object'
          ? Object.freeze(Object.assign({}, entry))
          : entry
    )
  ) as readonly MarkdownSyncPluggable[];
  const rawPlainMarks =
    options?.initialState?.plainMarks ?? options?.plainMarks ?? null;
  const rawStringify =
    options?.initialState?.remarkStringifyOptions ??
    options?.remarkStringifyOptions ??
    null;
  return {
    plainMarks: rawPlainMarks ? Object.freeze([...rawPlainMarks]) : null,
    remarkPlugins: frozenPlugins,
    remarkStringifyOptions: rawStringify
      ? Object.freeze({ ...rawStringify })
      : null,
  };
};

/** Editor plugin providing Markdown parse, serialize, clipboard, streaming, and mdast APIs. */
export const MarkdownPlugin = definePlugin<MarkdownPluginOptions>({
  build: ({ options }) => [
    ...markdownDataTransferFormats.map((format) =>
      provide(
        dataTransferFormatFacet,
        format as PluginDataTransferFormatDeclaration
      )
    ),
    provide(formatFacet, {
      codec: {
        deserialize: (input: unknown) =>
          typeof input === 'string' ? deserializeMarkdown(input) : [],
        serialize: (node: unknown) =>
          serializeMarkdown(
            Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
          ),
      },
      format: 'markdown',
      key: 'markdown',
    }),
    provide(pluginStoreFacet, {
      initialState: () =>
        buildInitialMarkdownState(options) as unknown as Readonly<
          Record<string, unknown>
        >,
      key: 'markdown',
    }),
    provide(lifecycleFacet, {
      key: 'markdown',
      mount: ({ editor }) => {
        const state = getPluginStore<MarkdownPluginState>(editor, 'markdown');
        const cur = state.get();
        if (
          Array.isArray(cur.remarkPlugins) &&
          (!Object.isFrozen(cur.remarkPlugins) ||
            cur.remarkPlugins.some(
              (entry: MarkdownSyncPluggable) =>
                Array.isArray(entry) && !Object.isFrozen(entry)
            ))
        ) {
          state.set(
            'remarkPlugins',
            Object.freeze(
              cur.remarkPlugins.map((entry: MarkdownSyncPluggable) =>
                Array.isArray(entry)
                  ? Object.freeze([...entry])
                  : entry && typeof entry === 'object'
                    ? Object.freeze(Object.assign({}, entry))
                    : entry
              )
            ) as readonly MarkdownSyncPluggable[]
          );
        }
        buildEditorRuntime(editor, () => state.get());
        const mdApi = createMarkdownApi(editor, state) as unknown as
          | EditorMarkdownPortApi
          | undefined;
        const rawSession = getRawSession(editor) as
          | import('../../core').InternalSession
          | undefined;
        if (mdApi && rawSession) {
          rawSession.registerPort(EditorMarkdownApiPort, mdApi);
          return () => {
            rawSession.unregisterPort(EditorMarkdownApiPort, mdApi);
          };
        }
        return undefined;
      },
    }),
  ],
  key: 'markdown',
  options: defaultMarkdownPluginOptions,
});
