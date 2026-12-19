import type { Options as RemarkStringifyOptions } from 'remark-stringify';

import {
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../../core';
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
  type Value,
} from './internal/coreCompat';
import {
  assertMdastRootShape,
  resolveMdastDecodeLimits,
} from './internal/markdownAst';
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
  'read' in value &&
  typeof (value as { readonly read?: { readonly value?: unknown } }).read
    ?.value === 'function' &&
  'kit' in value;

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

const looksLikePlainMarkdownFallback = (text: string): boolean =>
  (/\n\s*\n/.test(text) && !/(?:^|\n)(?: {4}|\t)\S/.test(text)) ||
  /\*\*[^*\n]+\*\*/.test(text) ||
  /__[^_\n]+__/.test(text) ||
  /~~[^~\n]+~~/.test(text) ||
  /`[^`\n]+`/.test(text) ||
  /!?\[[^\]]+\]\([^)\s]+\)/.test(text) ||
  /(?:^|\n)#{1,6}\s+\S/.test(text) ||
  /(?:^|\n)```/.test(text) ||
  /(?:^|\n)(?:>\s+\S|[-*+]\s+\S|\d+\.\s+\S)/.test(text);

const extractTransferSliceNodes = (slice: unknown): readonly Descendant[] => {
  if (Array.isArray(slice)) return slice as readonly Descendant[];
  if (slice && typeof slice === 'object') {
    const rec = slice as {
      readonly content?: unknown;
      readonly fragment?: unknown;
    };
    if (Array.isArray(rec.content)) return rec.content as readonly Descendant[];
    if (Array.isArray(rec.fragment)) {
      return rec.fragment as readonly Descendant[];
    }
  }
  return [];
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
  const readHost =
    editor &&
    typeof editor === 'object' &&
    'read' in editor &&
    (editor as { readonly read?: unknown }).read &&
    typeof (editor as { readonly read?: unknown }).read === 'object'
      ? (editor as { readonly read: Record<string, unknown> }).read
      : state && typeof state === 'object'
        ? (state as Record<string, unknown>)
        : null;
  if (!readHost) return false;

  const rawSel =
    typeof readHost.selection === 'function'
      ? (readHost.selection as () => unknown)()
      : readHost.selection &&
          typeof readHost.selection === 'object' &&
          typeof (readHost.selection as { readonly value?: unknown }).value ===
            'function'
        ? (readHost.selection as { readonly value: () => unknown }).value()
        : null;
  if (!rawSel || typeof rawSel !== 'object') return false;

  const schema =
    readHost.schema && typeof readHost.schema === 'object'
      ? (readHost.schema as {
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
    if (typeof readHost.node === 'function') {
      return (readHost.node as (p: readonly number[], r?: string) => unknown)(
        path,
        root
      );
    }
    const nodesHelper = readHost.nodes as
      | { readonly get?: (p: readonly number[], r?: string) => unknown }
      | undefined;
    const entry = nodesHelper?.get?.(path, root);
    return Array.isArray(entry) ? entry[0] : entry;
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
    const rawDoc = isLiveEditorLike(source)
      ? (source.read.value() as EditorDocumentValue)
      : normalizeStandaloneDocumentForSerialize(source);
    const runtime = isLiveEditorLike(source)
      ? buildEditorRuntime(source)
      : getStandaloneMarkdownRuntime();
    const res = serializeMarkdownWithRuntime(
      runtime,
      rawDoc,
      { lossPolicy: 'allow' },
      [],
      { skipAssertDocument: true }
    );
    return res.ok ? res.data : '';
  }

  assertOptionsObject('Markdown serialize', options);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const projection = resolveFormatProjection(options.projection);

  if (isLiveEditorLike(source)) {
    const runtime = buildEditorRuntime(source);
    const rawDoc =
      (options as MarkdownEditorSerializeOptions).document ??
      source.read.value();
    const projected = projectDocumentForMarkdown(rawDoc, projection);
    return serializeMarkdownWithRuntime(
      runtime,
      projected.document,
      { lossPolicy },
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
    { lossPolicy },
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

const defaultMarkdownPluginOptions: MarkdownPluginOptions = {};

const markdownDataTransferFormats = Object.freeze([
  {
    decode: (ctx: { readonly data?: unknown; readonly editor?: unknown }) => {
      if (typeof ctx.data !== 'string' || ctx.data.trim().length === 0) {
        return null;
      }
      const runtime = isLiveEditorLike(ctx.editor)
        ? buildEditorRuntime(ctx.editor)
        : getStandaloneMarkdownRuntime();
      const parsed = parseMarkdownSliceWithRuntime(runtime, ctx.data, {
        lossPolicy: 'allow',
      });
      return parsed.ok ? parsed.slice : null;
    },
    encode: (ctx: { readonly editor?: unknown; readonly slice?: unknown }) => {
      const nodes = extractTransferSliceNodes(ctx.slice);
      if (nodes.length === 0) return '';
      const runtime = isLiveEditorLike(ctx.editor)
        ? buildEditorRuntime(ctx.editor)
        : getStandaloneMarkdownRuntime();
      const res = serializeMarkdownSliceWithRuntime(
        runtime,
        nodes as ElementNode[]
      );
      if (!res.ok || !res.data) return '';
      return res.data.endsWith('\n') ? res.data : `${res.data}\n`;
    },
    mimeType: 'text/markdown',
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
      ctx.data.trim().length > 0 &&
      shouldParseMarkdown(
        ctx.data,
        ctx.snapshot as {
          files?: { length: number };
          getData?: (f: string) => string;
        }
      ) &&
      !hasRichClipboardHtml(ctx.snapshot) &&
      !isSelectionInsidePlainTextElement(ctx.editor, ctx.state) &&
      looksLikePlainMarkdownFallback(ctx.data),
    decode: (ctx: { readonly data?: unknown; readonly editor?: unknown }) => {
      if (typeof ctx.data !== 'string' || ctx.data.trim().length === 0) {
        return null;
      }
      const runtime = isLiveEditorLike(ctx.editor)
        ? buildEditorRuntime(ctx.editor)
        : getStandaloneMarkdownRuntime();
      const parsed = parseMarkdownSliceWithRuntime(runtime, ctx.data, {
        lossPolicy: 'allow',
      });
      return parsed.ok ? parsed.slice : null;
    },
    mimeType: 'text/plain',
    priority: -10,
  },
]);

/** Editor plugin providing Markdown parse, serialize, clipboard, streaming, and mdast APIs. */
export const MarkdownPlugin = definePlugin({
  ...({
    dataTransferFormats: markdownDataTransferFormats,
  } as unknown as Record<string, never>),
  api: ({ editor, state }): MarkdownApi => {
    const getRuntime = (): MarkdownRuntime =>
      buildEditorRuntime(editor, () => state.get());

    return {
      decodeMdast: (ast: MdRoot, options?: MarkdownAstDecodePolicy) => {
        assertOptionsObject('Markdown AST decode', options, true);
        resolveLossPolicy(options?.lossPolicy);
        resolveMdastDecodeLimits(options?.limits);
        assertMdastRootShape(ast);
        return decodeMdastWithRuntime(getRuntime(), ast, options);
      },
      deserialize: (source: string) => {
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
      },
      encodeMdast: (options?: MarkdownAstEditorEncodeOptions) => {
        assertOptionsObject('Markdown AST encode', options, true);
        resolveLossPolicy(options?.lossPolicy);
        const projection = resolveFormatProjection(options?.projection);
        const rawDoc = options?.document ?? editor.read.value();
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
        return parseMarkdownDocumentWithRuntime(getRuntime(), source, options);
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
        const rawDoc = options?.document ?? editor.read.value();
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
              readPluginRuntimeState(editor, editor.kit, k)
            ),
          options
        );
      },
    };
  },
  formats: {
    markdown: {
      deserialize: (input) =>
        typeof input === 'string' ? deserializeMarkdown(input) : [],
      serialize: (node) =>
        serializeMarkdown(
          Array.isArray(node) ? (node as Descendant[]) : [node as Descendant]
        ),
    },
  },
  key: 'markdown',
  options: defaultMarkdownPluginOptions,
  stateFields: (options?: MarkdownPluginOptions): MarkdownPluginState => {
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
  },
});
