import {
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
} from '../../authored/projection';
import {
  compilePlugins,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  facet,
  formatFacet,
  getPlainText,
  getPluginStore,
  isElementNode,
  isPlugin,
  isTextNode,
  type Path,
  type Plugin,
  pluginStoreFacet,
  valueGet,
} from '../../core';
import type {
  PlainTextDocumentOptions,
  PlainTextSerializeResult,
} from '../../core/public-types';
import {
  assertOptionsObject,
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  isLiveEditor,
  resolveFormatProjection,
} from '../../interchange/conversion-laws';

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

function resolvePlainTextEncoders(
  editorSource: Editor | undefined,
  extraPlugins: readonly unknown[] | undefined
): Map<string, ResolvedPlainTextEncoder> {
  const encoders = new Map<string, ResolvedPlainTextEncoder>();

  const registerFromMap = (
    codecMap: ReadonlyMap<string, unknown> | undefined,
    ed?: Editor,
    storeSpecs?: ReadonlyMap<
      string,
      {
        readonly initialState?:
          | Readonly<Record<string, unknown>>
          | (() => Readonly<Record<string, unknown>>);
      }
    >
  ) => {
    if (!codecMap) return;
    for (const [nodeType, rawCodec] of codecMap) {
      const codec = rawCodec as
        | { readonly __key?: string; readonly encode?: unknown }
        | undefined;
      if (typeof codec?.encode !== 'function') continue;
      const storeKey = codec.__key ?? nodeType;
      const rawInit = !ed ? storeSpecs?.get(storeKey)?.initialState : undefined;
      const pluginState = ed
        ? getPluginStore(ed, storeKey).snapshot()
        : typeof rawInit === 'function'
          ? rawInit()
          : rawInit;
      encoders.set(nodeType, {
        encode: codec.encode as ResolvedPlainTextEncoder['encode'],
        pluginState,
      });
    }
  };

  if (editorSource) {
    registerFromMap(
      facet(editorSource, formatFacet).get('plainText'),
      editorSource
    );
  }
  if (Array.isArray(extraPlugins) && extraPlugins.length > 0) {
    const valid = extraPlugins.filter((p): p is Plugin => isPlugin(p));
    if (valid.length > 0) {
      const compiled = compilePlugins(valid);
      registerFromMap(
        compiled.getFacet(formatFacet).get('plainText'),
        undefined,
        compiled.getFacet(pluginStoreFacet)
      );
    }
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
  assertOptionsObject('Plain text serialize', options, true);
  const projection =
    options?.projection === 'raw'
      ? 'raw'
      : resolveFormatProjection(options?.projection);
  const editorSource = isLiveEditor(source) ? source : undefined;
  const doc: DocumentValue | readonly Descendant[] = editorSource
    ? valueGet(editorSource)
    : (source as DocumentValue | readonly Descendant[]);
  const rawDocValue: DocumentValue = Array.isArray(doc)
    ? { children: doc }
    : (doc as DocumentValue);
  if (!projection && hasPendingAuthoredDocument(rawDocValue)) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const docValue: DocumentValue =
    projection === 'accepted' || projection === 'proposed'
      ? projectAuthoredDocument(rawDocValue, {
          projection,
        }).document
      : rawDocValue;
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
