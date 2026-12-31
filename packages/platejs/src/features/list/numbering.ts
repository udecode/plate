import {
  type Doc,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Receipt,
  span,
} from '../../core';
import { num } from '../../html/engine/list';
import {
  countAll,
  createLanes,
  type ListEntry,
  type ListLanes,
  readAncestorEntries,
} from './lib/listNumbering.internal';
import {
  buildMarkerFromOrdinal,
  type DefaultListStyleScheme,
  isSafeListOrdinal,
  isStruckListElement,
  type ListMarker,
  normalizeElementListKind,
  readListLevelsObj,
  resolveExplicitListStyle,
} from './markers';

type RankedListNode = { element: ElementNode; rank: number };
type NumberedEntry = ListEntry<RankedListNode>;
type ListIndex = {
  entries: Map<ElementNode, NumberedEntry>;
  lanes: Map<string, ListLanes<RankedListNode>>;
  ranks: Map<NodeJSON, number>;
  markers: Map<ElementNode, ListMarker>;
};

const listMarkerCache =
  /*#__PURE__*/
  new WeakMap<readonly NodeJSON[], ListIndex>();

const compareRank = (a: NumberedEntry, b: NumberedEntry) =>
  a.key.rank - b.key.rank;

const makeListEntry = (
  element: ElementNode,
  rank: number
): NumberedEntry | undefined => {
  const kind = normalizeElementListKind(element);
  if (!kind || isStruckListElement(element)) return undefined;
  return {
    facts: {
      id: typeof element.listId === 'string' ? element.listId : '',
      level: Math.max(1, num(element.indent, 1)),
      levels: readListLevelsObj(element.listLevels),
      numbered: kind === 'numbered',
      restart: isSafeListOrdinal(element.listRestart)
        ? element.listRestart
        : undefined,
      start: isSafeListOrdinal(element.listStart)
        ? element.listStart
        : undefined,
      style: resolveExplicitListStyle(element),
    },
    key: { element, rank },
    ordinal: undefined,
  };
};

const buildListIndex = (children: readonly NodeJSON[]): ListIndex => {
  const index: ListIndex = {
    entries: new Map(),
    lanes: new Map(),
    markers: new Map(),
    ranks: new Map(),
  };
  const groups = new Map<string, NumberedEntry[]>();
  let rank = 0;
  const visit = (nodes: readonly NodeJSON[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      rank += 1;
      index.ranks.set(node, rank);
      const entry = makeListEntry(node, rank);
      if (entry) {
        index.entries.set(node, entry);
        const group = groups.get(entry.facts.id);
        if (group) group.push(entry);
        else groups.set(entry.facts.id, [entry]);
      }
      visit(node.children);
    }
  };
  visit(children);
  for (const [id, entries] of groups) {
    countAll(entries);
    index.lanes.set(id, createLanes(entries));
  }
  listMarkerCache.set(children, index);
  return index;
};

/** Invalidates or refreshes cached list markers after a committed receipt. */
export const advanceListIndex = (_receipt: Receipt): void => {
  // Marker indices are WeakMap-keyed by immutable children arrays, so new states rebuild lazily on read.
};

const listMarkerSchemeCache =
  /*#__PURE__*/
  new WeakMap<object, DefaultListStyleScheme | undefined>();

export const readListMarker = (
  children: readonly NodeJSON[],
  node: ElementNode,
  defaultLevelStyles?: DefaultListStyleScheme
): ListMarker | undefined => {
  const index = listMarkerCache.get(children) ?? buildListIndex(children);
  return resolveMarkerFromIndex(index, node, defaultLevelStyles);
};

type DocListIndex = ListIndex & {
  entriesByKey: Map<NodeKey, NumberedEntry>;
  nodesByKey: Map<NodeKey, ElementNode>;
};

const docListMarkerCache =
  /*#__PURE__*/
  new WeakMap<Doc, Map<string, DocListIndex>>();

const buildDocListIndex = (doc: Doc, root?: string): DocListIndex => {
  const index: DocListIndex = {
    entries: new Map(),
    entriesByKey: new Map(),
    lanes: new Map(),
    markers: new Map(),
    nodesByKey: new Map(),
    ranks: new Map(),
  };
  const groups = new Map<string, NumberedEntry[]>();
  const size = doc.size(root);
  let rank = 0;
  if (size > 0) {
    for (const [key, , node] of doc.nodes(span(0, size, root))) {
      if (!isElementNode(node)) continue;
      rank += 1;
      index.ranks.set(node, rank);
      index.nodesByKey.set(key, node);
      const entry = makeListEntry(node, rank);
      if (entry) {
        index.entries.set(node, entry);
        index.entriesByKey.set(key, entry);
        const group = groups.get(entry.facts.id);
        if (group) group.push(entry);
        else groups.set(entry.facts.id, [entry]);
      }
    }
  }
  for (const [id, entries] of groups) {
    countAll(entries);
    index.lanes.set(id, createLanes(entries));
  }
  return index;
};

const resolveMarkerFromIndex = (
  index: ListIndex,
  node: ElementNode,
  defaultLevelStyles?: DefaultListStyleScheme,
  entryOverride?: NumberedEntry
): ListMarker | undefined => {
  const normalizedScheme =
    defaultLevelStyles &&
    (defaultLevelStyles.bulleted?.length || defaultLevelStyles.numbered?.length)
      ? defaultLevelStyles
      : undefined;
  if (
    !listMarkerSchemeCache.has(index) ||
    listMarkerSchemeCache.get(index) !== normalizedScheme
  ) {
    index.markers.clear();
    listMarkerSchemeCache.set(index, normalizedScheme);
  }
  const cached = index.markers.get(node);
  if (cached) return cached;
  const kind = normalizeElementListKind(node);
  const entry = entryOverride ?? index.entries.get(node);
  if (!kind || (!entry && !index.ranks.has(node))) return undefined;
  const ancestors = new Map<
    number,
    { element: ElementNode; ordinal: number }
  >();
  if (
    entry &&
    (entry.facts.levels || entry.facts.style === 'decimal-outline')
  ) {
    const lanes = index.lanes.get(entry.facts.id);
    if (lanes) {
      for (const [level, parent] of readAncestorEntries(
        lanes,
        entry,
        compareRank
      )) {
        if (parent.ordinal !== undefined) {
          ancestors.set(level, {
            element: parent.key.element,
            ordinal: parent.ordinal,
          });
        }
      }
    }
  }
  const value = buildMarkerFromOrdinal(
    node,
    kind,
    entry?.ordinal,
    ancestors,
    normalizedScheme
  );
  index.markers.set(node, value);
  return value;
};

export const readListMarkerInDoc = (
  doc: Doc,
  at: NodeKey | ElementNode,
  root?: string,
  defaultLevelStyles?: DefaultListStyleScheme
): ListMarker | undefined => {
  const resolvedRoot =
    root ?? (typeof at === 'string' ? doc.node(at)?.at.root : undefined);
  const cacheKey = resolvedRoot ?? '';
  let byRoot = docListMarkerCache.get(doc);
  if (!byRoot) {
    byRoot = new Map();
    docListMarkerCache.set(doc, byRoot);
  }
  let index = byRoot.get(cacheKey);
  if (!index) {
    index = buildDocListIndex(doc, resolvedRoot);
    byRoot.set(cacheKey, index);
  }
  if (typeof at === 'string') {
    const node = index.nodesByKey.get(at);
    if (!node) return undefined;
    return resolveMarkerFromIndex(
      index,
      node,
      defaultLevelStyles,
      index.entriesByKey.get(at)
    );
  }
  if (index.ranks.has(at)) {
    return resolveMarkerFromIndex(index, at, defaultLevelStyles);
  }
  if (typeof at.id === 'string' && at.id) {
    const key = doc.byId(at.id, resolvedRoot);
    if (key) {
      const node = index.nodesByKey.get(key);
      if (node) {
        return resolveMarkerFromIndex(
          index,
          node,
          defaultLevelStyles,
          index.entriesByKey.get(key)
        );
      }
    }
  }
  const targetJson = JSON.stringify(at);
  for (const [key, cand] of index.nodesByKey) {
    if (
      cand.type === at.type &&
      cand.listType === at.listType &&
      cand.listId === at.listId &&
      cand.indent === at.indent &&
      JSON.stringify(cand) === targetJson
    ) {
      return resolveMarkerFromIndex(
        index,
        cand,
        defaultLevelStyles,
        index.entriesByKey.get(key)
      );
    }
  }
  return undefined;
};
