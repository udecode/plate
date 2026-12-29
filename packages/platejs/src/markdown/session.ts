import {
  type Descendant,
  isElementNode,
  type SchemaIdentityConfig,
} from '../core';
import { assertDetachedPlugins } from '../interchange/conversion-laws';
import { contentOf } from './source';
import { allowLoss, createSpanCodec } from './spans';
import type {
  BlockIdSpanMap,
  BlockSpanEntry,
  EditorDocumentValue,
  MarkdownBridgeCodecOptions,
  MarkdownParseOptions,
  MarkdownPluginReference,
  MarkdownSerializeOptions,
  MarkdownSpanParseResult,
  MarkdownSpanSerializeResult,
  ParsedBlockSpan,
  SerializeMarkdownPreservingSpansInput,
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
  plugins: readonly MarkdownPluginReference[];
  /** Optional application schema override. */
  schema?: SchemaIdentityConfig;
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

const EMPTY_DOCUMENT: EditorDocumentValue = {
  children: [{ children: [{ text: '' }], type: 'paragraph' }],
};

/** An id that an element has, unless it is empty. */
const idIn = (node: Descendant, key: 'id' | 'listId'): string | undefined => {
  const value: unknown = isElementNode(node)
    ? Reflect.get(node, key)
    : undefined;

  return typeof value === 'string' && value ? value : undefined;
};

/** Gives every list in a tree the id that `rename` returns for it. */
const renameLists = (
  node: Descendant,
  rename: (id: string) => string
): Descendant => {
  if (!isElementNode(node)) return node;
  const id = idIn(node, 'listId');
  const children = node.children.map((child) => renameLists(child, rename));

  return id === undefined &&
    children.every((child, at) => child === node.children[at])
    ? node
    : {
        ...node,
        ...(id === undefined ? {} : { listId: rename(id) }),
        children,
      };
};

/** Takes over the ids of equal blocks and of their lists, and mints the others. */
const bindIds = (
  { blockSpans, document }: Extract<MarkdownSpanParseResult, { ok: true }>,
  previous: readonly Descendant[],
  idPrefix: string
): Pick<MarkdownSpanBase, 'doc' | 'spans'> => {
  const taken = new Set<string>();
  /** The blocks of the previous document by content, the first one at the end. */
  const olds = new Map<string, Descendant[]>();
  /** The list ids of the previous document, and those of them that are free. */
  const oldLists = new Set<string>();
  const lists = new Map<string, string>();

  for (const block of previous.toReversed()) {
    renameLists(block, (id) => {
      oldLists.add(id);

      return id;
    });
    if (!idIn(block, 'id')) continue;
    const { plain } = contentOf(block);
    const equal = olds.get(plain) ?? [];

    equal.push(block);
    olds.set(plain, equal);
  }
  const freeLists = new Set(oldLists);
  const claim = (id: string | undefined): string | undefined => {
    if (id === undefined || taken.has(id)) return undefined;
    taken.add(id);

    return id;
  };
  const claimEqual = (block: Descendant): string | undefined => {
    const equal = olds.get(contentOf(block).plain) ?? [];

    for (let old = equal.pop(); old; old = equal.pop()) {
      const id = claim(idIn(old, 'id'));

      if (id === undefined) continue;
      const list = idIn(block, 'listId');
      const oldList = idIn(old, 'listId');

      if (list && oldList && !lists.has(list) && freeLists.delete(oldList)) {
        lists.set(list, oldList);
      }

      return id;
    }

    return undefined;
  };
  const claimed = document.children.map(
    (block, at) =>
      claim(blockSpans[at]?.explicitBlockId) ??
      claim(idIn(block, 'id')) ??
      claimEqual(block)
  );
  let listCount = 0;
  const nameList = (id: string): string => {
    let name = lists.get(id) ?? (oldLists.has(id) ? id : '');

    while (!name) {
      const next = `${idPrefix}-list-${listCount}`;

      listCount += 1;
      if (!oldLists.has(next)) name = next;
    }
    lists.set(id, name);

    return name;
  };
  const spans: Record<string, BlockSpanEntry> = {};
  const children = document.children.map((block, at) => {
    let id = claimed[at];

    for (let n = 0; id === undefined; n += 1) {
      id = claim(`${idPrefix}-${at}${n > 0 ? `-${n}` : ''}`);
    }
    if (blockSpans[at]) {
      spans[id] = Object.freeze({ ...blockSpans[at], blockId: id });
    }
    const named = renameLists(block, nameList);

    return isElementNode(named) ? { ...named, id } : named;
  });

  return { doc: { ...document, children }, spans: Object.freeze(spans) };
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
  const {
    emptyDocument = EMPTY_DOCUMENT,
    idPrefix = 'md',
    initialSource = '',
    parseOptions,
    plugins,
    schema,
    serializeOptions,
  } = options;
  const codec = createSpanCodec({
    parsePolicy: allowLoss(parseOptions),
    plugins,
    schema,
    serializePolicy: allowLoss(serializeOptions),
  });
  let blockSpans: readonly ParsedBlockSpan[] = [];
  let base: MarkdownSpanBase = { doc: emptyDocument, spans: {}, text: '' };
  const parse = (text: string): MarkdownSpanBase => {
    const parsed = text.trim() ? codec.parse(text) : null;
    let next: Pick<MarkdownSpanBase, 'doc' | 'spans'> = {
      doc: emptyDocument,
      spans: Object.freeze({}),
    };

    blockSpans = [];
    if (parsed?.ok) {
      ({ blockSpans } = parsed);
      next = bindIds(parsed, base.doc.children, idPrefix);
      if (next.doc.children.length === 0) {
        next = {
          ...next,
          doc: { ...next.doc, children: emptyDocument.children },
        };
      }
    }
    base = Object.freeze({ ...next, text });

    return base;
  };

  parse(initialSource);

  return Object.freeze({
    getBase: () => base,
    parse,
    serialize: (nextDoc: EditorDocumentValue) =>
      codec.save({
        baseDoc: base.doc,
        baseSpans: blockSpans,
        baseText: base.text,
        nextDoc,
      }),
  });
};

type BridgeFailure = Readonly<{ message: string; ok: false }>;

type BridgeResult<T extends Readonly<{ ok: boolean }>> =
  | BridgeFailure
  | Readonly<Omit<Extract<T, { ok: true }>, 'diagnostics'>>;

type MarkdownBridgeCodec = Readonly<{
  parseWithSpans: (source: string) => BridgeResult<MarkdownSpanParseResult>;
  serializeFresh: (
    document: EditorDocumentValue
  ) => BridgeResult<MarkdownSpanSerializeResult>;
  serializePreservingSpans: (
    input: Omit<
      SerializeMarkdownPreservingSpansInput,
      'options' | 'parseOptions'
    >
  ) => BridgeResult<MarkdownSpanSerializeResult>;
}>;

/** Makes references that the caller did not configure into wikilinks. */
const withWikilinks = (
  plugins: readonly MarkdownPluginReference[]
): readonly MarkdownPluginReference[] =>
  plugins.map((plugin): MarkdownPluginReference => {
    if (Array.isArray(plugin)) return withWikilinks(plugin);
    const { configure, key, name } = plugin as Readonly<{
      configure?: (config: unknown) => MarkdownPluginReference;
      key?: string;
      name?: string;
    }>;

    return typeof configure === 'function' &&
      (key === 'reference' || name === 'reference') &&
      !('definition' in plugin && 'options' in plugin)
      ? configure({ initialState: { markdownFormat: 'wikilink' } })
      : plugin;
  });

const failureOf = ({
  diagnostics: [{ message }],
}: Extract<MarkdownSpanParseResult, { ok: false }>): BridgeFailure =>
  Object.freeze({ message, ok: false });

const deliverSave = (
  saved: MarkdownSpanSerializeResult
): BridgeResult<MarkdownSpanSerializeResult> => {
  if (!saved.ok) return failureOf(saved);
  const { diagnostics, ...result } = saved;

  return Object.freeze(result);
};

/**
 * Creates a neutral bridge codec connecting `platejs/markdown`
 * (including span-preserving serialization and native `[[wikilink]]`/`![[embed]]`)
 * directly to `openWorkspaceFilesystemBridge`.
 */
export const createMarkdownBridgeCodec = (
  options: MarkdownBridgeCodecOptions
): MarkdownBridgeCodec => {
  assertDetachedPlugins('createMarkdownBridgeCodec', options);
  const {
    defaultReferenceFormat,
    parseOptions,
    plugins,
    schema,
    serializeOptions,
  } = options;
  const codec = createSpanCodec({
    parsePolicy: allowLoss(parseOptions),
    plugins:
      defaultReferenceFormat === 'ref' ? plugins : withWikilinks(plugins),
    schema,
    serializePolicy: allowLoss(serializeOptions),
  });

  return Object.freeze({
    parseWithSpans: (source) => {
      const parsed = codec.parse(source);

      if (!parsed.ok) return failureOf(parsed);
      const { diagnostics, ...result } = parsed;

      return Object.freeze(result);
    },
    serializeFresh: (document) =>
      deliverSave(
        codec.save({
          baseDoc: document,
          baseSpans: [],
          baseText: '',
          nextDoc: document,
        })
      ),
    serializePreservingSpans: (input) => deliverSave(codec.save(input)),
  });
};
