import type { Descendant, TextNode } from '../../../core';
import type { List as MdList } from '../mdast';
import type { MdMark, SerializeMdContext } from './conversionTypes';
import type { SerializableListElement } from './listHelpers';

export type MdContainer = Exclude<MdMark, { type: 'inlineCode' | 'text' }>;

export type ResolvedLeafMark =
  | Readonly<{ container: MdContainer; kind: 'container' }>
  | Readonly<{ kind: 'inlineCode' }>
  | Readonly<{ kind: 'omitted'; owner: string }>
  | Readonly<{ kind: 'refused'; message: string; owner: string }>
  | Readonly<{ kind: 'unsafe'; message: string; nodeType: string }>;

export type MarkdownListAudit = {
  countsAs: Map<MdList, MdList>;
  firstItems: Map<MdList, SerializableListElement>;
  items: Array<
    Readonly<{ id: string; list: MdList; node: SerializableListElement }>
  >;
};

type ScopeOptions = Pick<SerializeMdContext, 'encodeScope' | 'operation'>;

const scopeOf = (options: ScopeOptions): object =>
  options.encodeScope ?? options.operation;

const getOrCreateScoped = <T>(
  map: WeakMap<object, T>,
  scope: object,
  create: () => T
): T => {
  let entry = map.get(scope);

  if (!entry) {
    entry = create();
    map.set(scope, entry);
  }

  return entry;
};

const lookupScoped = <T, R>(
  map: WeakMap<object, T>,
  options: ScopeOptions,
  read: (entry: T) => R | undefined
): R | undefined => {
  let cursor = options.encodeScope;

  while (cursor) {
    const entry = map.get(cursor);
    const hit = entry ? read(entry) : undefined;

    if (hit !== undefined) return hit;
    cursor = cursor.parent;
  }

  const root = map.get(options.operation);

  return root ? read(root) : undefined;
};

const structureKeys = new WeakMap<
  object,
  WeakMap<Descendant, ReadonlySet<string>>
>();
const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Record properties of `node` that the enclosing Markdown structure writes,
 * such as list topology, so the node's own tag does not repeat them.
 */
export const setMarkdownStructureKeys = (
  options: ScopeOptions,
  node: Descendant,
  keys: ReadonlySet<string>
) => {
  getOrCreateScoped(structureKeys, scopeOf(options), () => new WeakMap()).set(
    node,
    keys
  );
};

export const getMarkdownStructureKeys = (
  options: ScopeOptions,
  node: Descendant
): ReadonlySet<string> =>
  lookupScoped(structureKeys, options, (byNode) => byNode.get(node)) ?? NO_KEYS;

const listAudits = new WeakMap<object, MarkdownListAudit>();

const createEmptyListAudit = (): MarkdownListAudit => ({
  countsAs: new Map(),
  firstItems: new Map(),
  items: [],
});

export const getMarkdownListAudit = (
  options: ScopeOptions
): MarkdownListAudit =>
  getOrCreateScoped(listAudits, scopeOf(options), createEmptyListAudit);

export const peekMarkdownListAudit = (
  options: ScopeOptions
): MarkdownListAudit | undefined => listAudits.get(scopeOf(options));

export const commitMarkdownListAudit = (fromScope: object, toScope: object) => {
  const source = listAudits.get(fromScope);

  if (!source) return;
  const target = getOrCreateScoped(listAudits, toScope, createEmptyListAudit);

  for (const [list, previous] of source.countsAs) {
    target.countsAs.set(list, previous);
  }
  for (const [list, first] of source.firstItems) {
    target.firstItems.set(list, first);
  }
  target.items.push(...source.items);
};

export const continueMarkdownList = (
  options: ScopeOptions,
  list: MdList,
  previous: MdList
) => {
  getMarkdownListAudit(options).countsAs.set(list, previous);
};

const resolvedLeafMarks = new WeakMap<
  object,
  WeakMap<TextNode, Map<string, ResolvedLeafMark>>
>();

export const getCachedLeafMark = (
  options: ScopeOptions,
  leaf: TextNode,
  key: string
): ResolvedLeafMark | undefined =>
  lookupScoped(resolvedLeafMarks, options, (byLeaf) =>
    byLeaf.get(leaf)?.get(key)
  );

export const setCachedLeafMark = (
  options: ScopeOptions,
  leaf: TextNode,
  key: string,
  value: ResolvedLeafMark
) => {
  const byLeaf = getOrCreateScoped(
    resolvedLeafMarks,
    scopeOf(options),
    () => new WeakMap()
  );
  let byKey = byLeaf.get(leaf);

  if (!byKey) {
    byKey = new Map();
    byLeaf.set(leaf, byKey);
  }
  byKey.set(key, value);
};
