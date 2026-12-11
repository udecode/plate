import {
  type BlockIdSpanMap,
  type Descendant,
  type EditorApplicationSchema,
  type EditorDocumentValue,
  ElementApi,
} from '../../core';
import { deriveDocumentValue, type RuntimePluginReference } from '../../facade';
import { assertDetachedPlugins } from '../../internal/plugin/conversionLaws';
import { rebindDocumentIds } from '../../workspace/fs';
import {
  parseMarkdownWithSpans,
  serializeMarkdownPreservingSpans,
} from './internal/markdownSpans';
import type {
  MarkdownParseOptions,
  MarkdownSerializeOptions,
  MarkdownSpanSerializeResult,
} from './types';

/** Span-mapped Markdown base state shared across Rich <-> Source round-trips. */
export type MarkdownSpanBase = Readonly<{
  doc: EditorDocumentValue;
  spans: BlockIdSpanMap;
  text: string;
}>;

/** Configuration for a lossless span-preserving Markdown editing session. */
export type MarkdownSpanSessionOptions = Readonly<{
  /** Fallback document returned when source is blank or fails to parse. Defaults to a single empty paragraph. */
  emptyDocument?: EditorDocumentValue;
  /** Deterministic prefix for minted block and list IDs. @default 'md' */
  idPrefix?: string;
  /** Optional initial Markdown source parsed when the session is created. */
  initialSource?: string;
  /** Parse policy forwarded to `parseMarkdownWithSpans`. Defaults to `{ lossPolicy: 'allow' }`. */
  parseOptions?: Omit<MarkdownParseOptions, 'plugins' | 'schema'>;
  /** Plugins whose schema and `formats.markdown` mappings drive parsing and serialization. */
  plugins: readonly RuntimePluginReference[];
  /** Optional application schema override. */
  schema?: EditorApplicationSchema;
  /** Serialize policy forwarded to `serializeMarkdownPreservingSpans`. Defaults to `{ lossPolicy: 'allow' }`. */
  serializeOptions?: Omit<MarkdownSerializeOptions, 'plugins' | 'schema'>;
}>;

/** Disposable single-editor session managing span-preserving Markdown round-trips. */
export type MarkdownSpanSession = Readonly<{
  /** Current span-mapped base (`doc`, `spans`, `text`). */
  getBase: () => MarkdownSpanBase;
  /** Parse `source`, rebind block and list IDs onto the current base, store it, and return it. */
  parse: (source: string) => MarkdownSpanBase;
  /** Serialize `nextDoc` while preserving untouched source spans from the current base. */
  serialize: (nextDoc: EditorDocumentValue) => MarkdownSpanSerializeResult;
}>;

const createDefaultEmptyDocument = (): EditorDocumentValue => ({
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
});

const collectListIds = (
  nodes: readonly Descendant[],
  out: Set<string>
): void => {
  for (const node of nodes) {
    if (!ElementApi.isElement(node)) continue;
    const { listId } = node as Readonly<Record<string, unknown>>;

    if (typeof listId === 'string' && listId.length > 0) {
      out.add(listId);
    }
    collectListIds(node.children, out);
  }
};

const stabilizeListIds = (
  nodes: readonly Descendant[],
  idPrefix: string,
  previousListIds: ReadonlySet<string>
): EditorDocumentValue['children'] => {
  const occupied = new Set(previousListIds);
  const listIdMap = new Map<string, string>();
  let nextCounter = 0;

  const resolveListId = (raw: string): string => {
    if (previousListIds.has(raw)) return raw;
    const existing = listIdMap.get(raw);

    if (existing) return existing;

    let candidate = `${idPrefix}-list-${nextCounter}`;

    while (occupied.has(candidate)) {
      nextCounter += 1;
      candidate = `${idPrefix}-list-${nextCounter}`;
    }
    nextCounter += 1;
    occupied.add(candidate);
    listIdMap.set(raw, candidate);

    return candidate;
  };

  const walk = (list: readonly Descendant[]): Descendant[] => {
    let changed = false;
    const mapped = list.map((node) => {
      if (!ElementApi.isElement(node)) return node;
      const nextChildren = walk(node.children);
      const rawListId = (node as Readonly<Record<string, unknown>>).listId;
      const nextListId =
        typeof rawListId === 'string' && rawListId.length > 0
          ? resolveListId(rawListId)
          : undefined;
      const listIdChanged =
        nextListId !== undefined && nextListId !== rawListId;

      if (!listIdChanged && nextChildren === node.children) {
        return node;
      }
      changed = true;

      return {
        ...node,
        ...(listIdChanged ? { listId: nextListId } : {}),
        children: nextChildren,
      };
    });

    return changed ? mapped : (list as Descendant[]);
  };

  return walk(nodes) as EditorDocumentValue['children'];
};

type SpanBaseParseConfig = Readonly<{
  emptyDocument: EditorDocumentValue;
  idPrefix: string;
  parseOptions: MarkdownParseOptions;
}>;

const parseSourceToSpanBase = (
  source: string,
  config: SpanBaseParseConfig,
  previous?: MarkdownSpanBase | null
): MarkdownSpanBase => {
  if (!source.trim()) {
    return Object.freeze({
      doc: config.emptyDocument,
      spans: Object.freeze({}),
      text: source,
    });
  }

  const parsed = parseMarkdownWithSpans(source, config.parseOptions);

  if (!parsed.ok) {
    return Object.freeze({
      doc: config.emptyDocument,
      spans: Object.freeze({}),
      text: source,
    });
  }

  const rebound = rebindDocumentIds({
    baseDoc: previous?.doc ?? config.emptyDocument,
    ...(previous?.spans ? { baseSpans: previous.spans } : {}),
    mintId: (index, _block, occupied) => {
      let id = `${config.idPrefix}-${index}`;

      for (let n = 1; occupied.has(id); n += 1) {
        id = `${config.idPrefix}-${index}-${n}`;
      }

      return id;
    },
    nextDoc: parsed.document,
    nextSpans: parsed.blockSpans,
  });

  const previousListIds = new Set<string>();

  if (previous) {
    collectListIds(previous.doc.children, previousListIds);
  }

  const rawChildren =
    rebound.document.children.length > 0
      ? rebound.document.children
      : config.emptyDocument.children;
  const children = stabilizeListIds(
    rawChildren,
    config.idPrefix,
    previousListIds
  );

  return Object.freeze({
    doc: deriveDocumentValue(rebound.document, { children }),
    spans: rebound.blockIdSpanMap,
    text: source,
  });
};

/**
 * Create a disposable single-editor Markdown span session that parses source
 * Markdown with deterministic block and `listId` rebinding and serializes
 * editor edits while preserving untouched verbatim source bytes.
 */
export const createMarkdownSpanSession = (
  options: MarkdownSpanSessionOptions
): MarkdownSpanSession => {
  assertDetachedPlugins('createMarkdownSpanSession', options);

  const idPrefix = options.idPrefix ?? 'md';
  const emptyDocument = options.emptyDocument ?? createDefaultEmptyDocument();
  const parseConfig: SpanBaseParseConfig = {
    emptyDocument,
    idPrefix,
    parseOptions: {
      lossPolicy: 'allow',
      ...options.parseOptions,
      plugins: options.plugins,
      ...(options.schema ? { schema: options.schema } : {}),
    },
  };
  const serializeOptions: MarkdownSerializeOptions = {
    lossPolicy: 'allow',
    ...options.serializeOptions,
    plugins: options.plugins,
    ...(options.schema ? { schema: options.schema } : {}),
  };

  let currentBase = parseSourceToSpanBase(
    options.initialSource ?? '',
    parseConfig
  );

  return Object.freeze({
    getBase: () => currentBase,
    parse: (source: string) => {
      currentBase = parseSourceToSpanBase(source, parseConfig, currentBase);

      return currentBase;
    },
    serialize: (nextDoc: EditorDocumentValue) =>
      serializeMarkdownPreservingSpans({
        baseDoc: currentBase.doc,
        baseSpans: currentBase.spans,
        baseText: currentBase.text,
        nextDoc,
        options: serializeOptions,
        ...(options.parseOptions ? { parseOptions: options.parseOptions } : {}),
      }),
  });
};
