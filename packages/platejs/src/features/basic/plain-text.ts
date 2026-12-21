import { projectAuthoredDocument } from '../../authored/projection';
import {
  type DocumentValue,
  type Editor,
  type ElementNode,
  type Path,
  type Descendant,
  isTextNode,
  isElementNode,
  getPlainText,
} from '../../core';
import { evaluateSchema } from '../../core/plugin-points';
import { isObj, nonEmptyString } from '../../core/plugin-utils';
import type {
  PlainTextDocumentOptions,
  PlainTextSerializeResult,
} from '../../core/public-types';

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

function record(value: unknown) {
  return isObj(value) && !Array.isArray(value) ? value : undefined;
}

function evaluate(raw: unknown, context: object): unknown {
  if (typeof raw !== 'function') return raw;
  try {
    return raw(context);
  } catch {
    return undefined;
  }
}

function resolvePlainTextEncoders(
  editorSource: Editor | undefined,
  extraPlugins: readonly unknown[] | undefined
): Map<string, ResolvedPlainTextEncoder> {
  const encoders = new Map<string, ResolvedPlainTextEncoder>();
  const seen = new Set<unknown>();
  const defineFormats = <T>(formats: T): T => formats;

  const visit = (item: unknown, livePluginState?: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const child of item) visit(child);
      return;
    }
    if (!isObj(item) || seen.has(item)) return;
    seen.add(item);
    const handle = record(item.handle) ?? item;
    const spec = record(handle.spec) ?? handle;
    const options = record(item.options) ?? {};
    if (Array.isArray(spec.dependencies)) visit(spec.dependencies);

    const name =
      nonEmptyString(spec.key) ??
      nonEmptyString(handle.key) ??
      nonEmptyString(spec.name);
    if (!name) return;
    const schema = record(evaluateSchema(options.schema ?? spec.schema));
    const nodeType =
      nonEmptyString(record(spec.node)?.type) ??
      nonEmptyString(record(schema?.element)?.type) ??
      name;

    const base = evaluate(spec.initialState ?? spec.state, { options });
    const override = evaluate(options.initialState ?? options.state, {
      options,
    });
    const baseState = record(base);
    const optState = record(override);
    const pluginState =
      livePluginState !== undefined
        ? livePluginState
        : baseState && optState
          ? { ...baseState, ...optState }
          : (override ?? base);

    const formats = (raw: unknown) =>
      record(
        evaluate(raw, {
          defineFormats,
          ...(editorSource ? { editor: editorSource } : {}),
          name,
          options,
          schema: { key: name, type: nodeType },
        })
      );
    const codecs =
      formats(options.formats ?? spec.formats) ??
      formats(options.codecs ?? spec.codecs);
    const encode = record(codecs?.plainText)?.encode;
    if (typeof encode === 'function') {
      encoders.set(nodeType, {
        encode: encode as ResolvedPlainTextEncoder['encode'],
        pluginState,
      });
    }
  };

  if (editorSource) {
    const pluginLookup = editorSource.plugin;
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
  const seen = new WeakSet<object>();
  function serialize(
    node: Descendant,
    parent: ElementNode | null,
    path: Path
  ): string {
    if (isTextNode(node)) return node.text;
    if (!isElementNode(node) || seen.has(node)) return '';
    const encoder = encoders.get(node.type);
    if (encoder) {
      try {
        const encoded = encoder.encode({
          document: docValue,
          ...(editorSource ? { editor: editorSource } : {}),
          node,
          parent,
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
    const inline = node.children.some(isTextNode);
    let text = '';
    for (const [index, child] of node.children.entries()) {
      if (isTextNode(child)) {
        text += child.text;
        continue;
      }
      if (!isElementNode(child) || seen.has(child)) continue;
      if (
        !inline &&
        !PLAIN_TEXT_INLINE_TYPES.has(child.type) &&
        text &&
        !text.endsWith('\n')
      ) {
        text += '\n';
      }
      text += serialize(child, node, [...path, index]);
    }
    seen.delete(node);
    return text;
  }
  const parts = list.map((node, index) =>
    encoders.size ? serialize(node, null, [index]) : getPlainText([node])
  );
  return Object.freeze({
    data: parts.join(sep),
    diagnostics: Object.freeze([]),
  });
}
