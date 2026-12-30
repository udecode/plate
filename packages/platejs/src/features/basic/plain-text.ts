import {
  compilePlugins,
  createEditor,
  type DocumentJSON,
  type Editor,
  facet,
  isElementNode,
  isTextNode,
  type NodeJSON,
  plainTextFacet,
  type PlainTextEntry,
  type Plugin,
  valueOf,
} from '../../core';
import {
  hasLivePendingAuthored,
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
  projectLiveAuthoredDocument,
} from '../../interchange/authored-projection.internal';
import {
  assertOptionsObject,
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  resolveFormatProjection,
} from '../../interchange/conversion-laws';

/** Options for serializing a document or editor to plain text. */
export interface PlainTextDocumentOptions {
  readonly blockSeparator?: string;
  readonly plugins?: readonly Plugin[];
  readonly projection?: 'accepted' | 'proposed' | 'raw';
}

/** Result of serializing a document or editor to plain text. */
export interface PlainTextSerializeResult {
  readonly data: string;
  readonly diagnostics: readonly never[];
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

const isEditorSource = (source: unknown): source is Editor =>
  typeof source === 'object' &&
  source !== null &&
  !Array.isArray(source) &&
  'doc' in source &&
  'update' in source &&
  'state' in source;

function resolvePlainTextRules(
  editorSource: Editor | undefined,
  extraPlugins: readonly Plugin[] | undefined
): ReadonlyMap<string, PlainTextEntry> {
  const rules = new Map<string, PlainTextEntry>();
  if (editorSource) {
    for (const [type, entry] of facet(editorSource, plainTextFacet)) {
      rules.set(type, entry);
    }
  }
  if (extraPlugins && extraPlugins.length > 0) {
    const compiled = compilePlugins(extraPlugins);
    for (const [type, entry] of compiled.getFacet(plainTextFacet)) {
      rules.set(type, entry);
    }
  }
  return rules;
}

/** Serializes an editor, document JSON, or node array into plain text without legacy authored bridges. */
export function serializePlainText(
  source: Editor | DocumentJSON | readonly NodeJSON[],
  options?: PlainTextDocumentOptions
): PlainTextSerializeResult {
  assertOptionsObject('Plain text serialize', options, true);
  const rawProjection = options?.projection;
  const projection =
    rawProjection === 'raw' ? 'raw' : resolveFormatProjection(rawProjection);
  const editorSource = isEditorSource(source) ? source : undefined;
  const rawDoc: DocumentJSON = editorSource
    ? valueOf(editorSource)
    : Array.isArray(source)
      ? { children: source }
      : (source as DocumentJSON);
  const hasLivePending = editorSource
    ? hasLivePendingAuthored(editorSource)
    : false;
  if (!projection && (hasLivePending || hasPendingAuthoredDocument(rawDoc))) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  let docValue = rawDoc;
  if (projection === 'accepted' || projection === 'proposed') {
    const base =
      editorSource && hasLivePending
        ? projectLiveAuthoredDocument(editorSource, projection)
        : rawDoc;
    docValue = projectAuthoredDocument(base, { projection }).document;
  }
  const sep = options?.blockSeparator ?? '\n';
  const rules = resolvePlainTextRules(editorSource, options?.plugins);
  let fallbackState: Editor['state'] | undefined;
  const resolveState = (): Editor['state'] => {
    if (editorSource) return editorSource.state;
    if (!fallbackState) {
      fallbackState = createEditor({
        initialValue: docValue,
        plugins: options?.plugins,
      }).state;
    }
    return fallbackState;
  };
  const seen = new WeakSet<object>();

  const serialize = (node: NodeJSON): string => {
    if (isTextNode(node)) return node.text;
    if (!isElementNode(node) || seen.has(node)) return '';
    const rule = rules.get(node.type);
    if (rule) {
      try {
        const encoded = rule.encode({
          node,
          state: resolveState(),
        });
        if (typeof encoded === 'string') return encoded;
      } catch {
        // Fall through to structural text traversal.
      }
    }
    seen.add(node);
    const inline = node.children.some(isTextNode);
    let text = '';
    for (const child of node.children) {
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
      text += serialize(child);
    }
    seen.delete(node);
    return text;
  };

  return Object.freeze({
    data: docValue.children.map(serialize).join(sep),
    diagnostics: Object.freeze([]),
  });
}
