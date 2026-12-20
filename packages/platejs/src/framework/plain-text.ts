import { projectAuthoredDocument } from '../authored/projection';
import {
  type DocumentValue,
  type Editor,
  type ElementNode,
  type Path,
  type Descendant,
  isTextNode,
  isElementNode,
  getPlainText,
} from '../core';
import type {
  PlainTextDocumentOptions,
  PlainTextSerializeResult,
} from './editor-types';

interface ResolvedPlainTextEncoder {
  readonly encode: (ctx: {
    readonly document: DocumentValue;
    readonly editor?: Editor;
    readonly node: ElementNode;
    readonly parent: ElementNode | null;
    readonly path: Path;
    readonly pluginState: unknown;
    readonly root: string;
  }) => unknown;
  readonly pluginState: unknown;
}

const isPlainTextRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function resolvePlainTextEncoders(
  editorSource: Editor | undefined,
  extraPlugins: readonly unknown[] | undefined
): Map<string, ResolvedPlainTextEncoder> {
  const encoders = new Map<string, ResolvedPlainTextEncoder>();
  const seen = new Set<unknown>();
  const defineFormats = <T>(formats: T): T => formats;

  const resolveStateValue = (
    raw: unknown,
    opts: Record<string, unknown>
  ): unknown => {
    if (typeof raw === 'function') {
      try {
        return (raw as (ctx: Record<string, unknown>) => unknown)({
          options: opts,
        });
      } catch {
        return undefined;
      }
    }
    return raw;
  };

  const visit = (item: unknown, livePluginState?: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (!isPlainTextRecord(item) || seen.has(item)) return;
    seen.add(item);

    const handle = isPlainTextRecord(item.handle) ? item.handle : item;
    const spec = isPlainTextRecord(handle.spec) ? handle.spec : handle;
    const opts = isPlainTextRecord(item.options) ? item.options : {};
    if (Array.isArray(spec.dependencies)) {
      for (const dep of spec.dependencies) visit(dep);
    }

    const pluginKey =
      typeof spec.key === 'string' && spec.key.length > 0
        ? spec.key
        : typeof handle.key === 'string' && handle.key.length > 0
          ? handle.key
          : typeof spec.name === 'string' && spec.name.length > 0
            ? spec.name
            : '';
    if (!pluginKey) return;

    const schemaRaw = opts.schema ?? spec.schema;
    let schemaObj: Record<string, unknown> | null = null;
    if (isPlainTextRecord(schemaRaw)) {
      schemaObj = schemaRaw;
    } else if (typeof schemaRaw === 'function') {
      try {
        const evaluated = (
          schemaRaw as (ctx: Record<string, unknown>) => unknown
        )({
          plugins: {
            blockContent: () => ({}),
            inlineContent: () => ({}),
          },
          targetElementTypes: [],
        });
        if (isPlainTextRecord(evaluated)) schemaObj = evaluated;
      } catch {
        schemaObj = null;
      }
    }
    const schemaElement =
      schemaObj && isPlainTextRecord(schemaObj.element)
        ? schemaObj.element
        : null;
    const nodeSpec = isPlainTextRecord(spec.node) ? spec.node : null;
    const nodeType =
      typeof nodeSpec?.type === 'string' && nodeSpec.type.length > 0
        ? nodeSpec.type
        : typeof schemaElement?.type === 'string' &&
            schemaElement.type.length > 0
          ? schemaElement.type
          : pluginKey;

    const baseState = resolveStateValue(spec.initialState ?? spec.state, opts);
    const optState = resolveStateValue(opts.initialState ?? opts.state, opts);
    const pluginState =
      livePluginState !== undefined
        ? livePluginState
        : isPlainTextRecord(baseState) && isPlainTextRecord(optState)
          ? { ...baseState, ...optState }
          : (optState ?? baseState);

    const resolveFormatsObj = (
      raw: unknown
    ): Record<string, unknown> | null => {
      if (typeof raw === 'function') {
        try {
          const evaluated = (raw as (ctx: Record<string, unknown>) => unknown)({
            defineFormats,
            ...(editorSource ? { editor: editorSource } : {}),
            name: pluginKey,
            options: opts,
            schema: { key: pluginKey, type: nodeType },
          });
          return isPlainTextRecord(evaluated) ? evaluated : null;
        } catch {
          return null;
        }
      }
      return isPlainTextRecord(raw) ? raw : null;
    };

    const resolvedFormats =
      resolveFormatsObj(opts.formats ?? spec.formats) ??
      resolveFormatsObj(opts.codecs ?? spec.codecs);
    const plainTextCodec =
      resolvedFormats && isPlainTextRecord(resolvedFormats.plainText)
        ? resolvedFormats.plainText
        : null;
    const encode = plainTextCodec?.encode;
    if (typeof encode === 'function') {
      encoders.set(nodeType, {
        encode: encode as ResolvedPlainTextEncoder['encode'],
        pluginState,
      });
    }
  };

  if (editorSource) {
    const pluginLookup = (
      editorSource as {
        readonly plugin?: (handle: unknown) => {
          readonly store?: { readonly get?: () => unknown };
        };
      }
    ).plugin;
    for (const entry of editorSource.kit.pluginsOrdered) {
      let liveState: unknown;
      try {
        liveState = pluginLookup?.(entry.handle)?.store?.get?.();
      } catch {
        liveState = undefined;
      }
      visit({ handle: entry.handle, options: entry.options }, liveState);
    }
  }
  if (Array.isArray(extraPlugins)) {
    for (const plugin of extraPlugins) visit(plugin);
  }
  return encoders;
}

const PLAIN_TEXT_INLINE_TYPES = new Set([
  'a',
  'code',
  'comment',
  'date',
  'em',
  'footnoteReference',
  'inlineEquation',
  'inline_equation',
  'link',
  'mention',
  'smartChip',
  'span',
  'strong',
  'sub',
  'sup',
  'tag',
]);

function serializePlainTextNodes(
  nodes: readonly Descendant[],
  parent: ElementNode | null,
  parentPath: Path,
  docValue: DocumentValue,
  editorSource: Editor | undefined,
  encoders: ReadonlyMap<string, ResolvedPlainTextEncoder>,
  seen: WeakSet<object>,
  root = 'main'
): string {
  const hasInlineSibling = nodes.some(isTextNode);
  let out = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (isTextNode(node)) {
      out += node.text;
      continue;
    }
    if (!isElementNode(node) || seen.has(node)) continue;
    seen.add(node);
    const path = [...parentPath, i];
    const isInlineEl =
      hasInlineSibling || PLAIN_TEXT_INLINE_TYPES.has(node.type);
    if (
      !isInlineEl &&
      parent !== null &&
      i > 0 &&
      out.length > 0 &&
      !out.endsWith('\n')
    ) {
      out += '\n';
    }
    const encoder = encoders.get(node.type);
    let encoded: unknown;
    if (encoder) {
      try {
        encoded = encoder.encode({
          document: docValue,
          ...(editorSource ? { editor: editorSource } : {}),
          node,
          parent,
          path,
          pluginState: encoder.pluginState,
          root,
        });
      } catch {
        encoded = undefined;
      }
    }
    if (typeof encoded === 'string') {
      out += encoded;
    } else {
      out += serializePlainTextNodes(
        node.children,
        node,
        path,
        docValue,
        editorSource,
        encoders,
        seen,
        root
      );
    }
    seen.delete(node);
  }
  return out;
}

/** Serializes an editor, document value, or node array into plain text with diagnostics. */
export function serializePlainText(
  source: Editor | DocumentValue | readonly Descendant[],
  options?: PlainTextDocumentOptions
): PlainTextSerializeResult {
  const isEditorSource =
    typeof source === 'object' &&
    source !== null &&
    !Array.isArray(source) &&
    'read' in source &&
    typeof source.read?.value === 'function';
  const editorSource = isEditorSource ? source : undefined;
  let doc: DocumentValue | readonly Descendant[] = editorSource
    ? editorSource.read.value()
    : (source as DocumentValue | readonly Descendant[]);
  if (
    (options?.projection === 'accepted' ||
      options?.projection === 'proposed') &&
    !Array.isArray(doc)
  ) {
    doc = projectAuthoredDocument(doc as DocumentValue, {
      projection: options.projection,
    }).document;
  }
  const docValue: DocumentValue = Array.isArray(doc)
    ? { children: doc }
    : (doc as DocumentValue);
  const list = docValue.children;
  const sep = options?.blockSeparator ?? '\n';
  const encoders = resolvePlainTextEncoders(editorSource, options?.plugins);
  if (encoders.size === 0) {
    return Object.freeze({
      data: list.map((n) => getPlainText([n])).join(sep),
      diagnostics: Object.freeze([]),
    });
  }
  const seen = new WeakSet<object>();
  const parts = list.map((node, index) => {
    if (isTextNode(node)) return node.text;
    if (!isElementNode(node)) return '';
    const path: Path = [index];
    const encoder = encoders.get(node.type);
    if (encoder) {
      try {
        const encoded = encoder.encode({
          document: docValue,
          ...(editorSource ? { editor: editorSource } : {}),
          node,
          parent: null,
          path,
          pluginState: encoder.pluginState,
          root: 'main',
        });
        if (typeof encoded === 'string') return encoded;
      } catch {
        // Fall through to child traversal
      }
    }
    seen.add(node);
    const text = serializePlainTextNodes(
      node.children,
      node,
      path,
      docValue,
      editorSource,
      encoders,
      seen,
      'main'
    );
    seen.delete(node);
    return text;
  });
  return Object.freeze({
    data: parts.join(sep),
    diagnostics: Object.freeze([]),
  });
}
