import {
  type ElementNode,
  type Descendant,
  countWork,
  isElementNode,
  type Commit,
} from '../../core';
import { num } from './indent-options';
import {
  type ListEntry,
  type ListLanes,
  countAll,
  createLanes,
  type ListFacts,
  changeLanes,
  changedListMarkers,
  readAncestorEntries,
} from './lib/listNumbering.internal';
import {
  type ResolvedListMarker,
  normalizeElementListKind,
  isStruckListElement,
  readListLevelsObj,
  isSafeListOrdinal,
  resolveExplicitListStyle,
  type DefaultListStyleScheme,
  buildMarkerFromOrdinal,
} from './markers';

type RankedListNode = { element: ElementNode; rank: number };
type NumberedEntry = ListEntry<RankedListNode>;
type ListIndex = {
  entries: Map<ElementNode, NumberedEntry>;
  lanes: Map<string, ListLanes<RankedListNode>>;
  ranks: Map<Descendant, number>;
  flat: boolean;
  markers: Map<ElementNode, ResolvedListMarker>;
};
export const listMarkerCache = new WeakMap<readonly Descendant[], ListIndex>();
const compareRank = (a: NumberedEntry, b: NumberedEntry) =>
  a.key.rank - b.key.rank;
const makeListEntry = (
  element: ElementNode,
  rank: number
): NumberedEntry | undefined => {
  const kind = normalizeElementListKind(element);
  if (!kind || isStruckListElement(element)) return undefined;
  return {
    key: { element, rank },
    ordinal: undefined,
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
  };
};
const buildListIndex = (children: readonly Descendant[]): ListIndex => {
  countWork('list.full');
  const index: ListIndex = {
    entries: new Map(),
    lanes: new Map(),
    ranks: new Map(),
    flat: true,
    markers: new Map(),
  };
  const groups = new Map<string, NumberedEntry[]>();
  let rank = 0;
  const visit = (nodes: readonly Descendant[], nested: boolean) => {
    countWork('list.visited', nodes.length);
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (nested) index.flat = false;
      rank += 1;
      index.ranks.set(node, rank);
      const entry = makeListEntry(node, rank);
      if (entry) {
        index.entries.set(node, entry);
        const group = groups.get(entry.facts.id);
        if (group) group.push(entry);
        else groups.set(entry.facts.id, [entry]);
      }
      visit(node.children, true);
    }
  };
  visit(children, false);
  for (const [id, entries] of groups) {
    countAll(entries);
    index.lanes.set(id, createLanes(entries));
  }
  listMarkerCache.set(children, index);
  return index;
};

// A flat edit preserves the order of every sibling outside its replaced range.
// Allocate ranks in that gap and rebuild if two ranks can no longer be separated.
export const advanceListIndex = (commit: Commit) => {
  const before = commit.before.children;
  const after = commit.after.children;
  const index = listMarkerCache.get(before);
  if (!index?.flat || before === after || listMarkerCache.has(after)) return;
  let from = Infinity;
  let to = 0;
  let delta = 0;
  for (const step of commit.steps) {
    if (step.kind === 'setSelection') continue;
    if (!('path' in step) || step.root) return;
    if (step.path.length === 0) {
      if (step.kind !== 'spliceChildren') return;
      from = Math.min(from, step.index);
      to = Math.max(to, step.index + step.removed.length - delta);
      delta += step.insert.length - step.removed.length;
    } else {
      from = Math.min(from, step.path[0]);
      to = Math.max(to, step.path[0] + 1 - delta);
      if (step.path.length === 1 && step.kind === 'splitNode') delta += 1;
      if (step.path.length === 1 && step.kind === 'joinNodes') return;
    }
  }
  if (
    !Number.isFinite(from) ||
    before.length + delta !== after.length ||
    to - from > 128
  ) {
    return;
  }
  const count = to + delta - from;
  const lower = index.ranks.get(before[from - 1]) ?? 0;
  const upper = index.ranks.get(before[to]) ?? lower + count + 1;
  const gap = (upper - lower) / (count + 1);
  if (
    lower + gap <= lower ||
    upper - gap >= upper ||
    after
      .slice(from, to + delta)
      .some((n) => !isElementNode(n) || n.children.some(isElementNode))
  ) {
    return;
  }
  const changes = new Map<
    string,
    { removed: Map<NumberedEntry, ListFacts>; placed: NumberedEntry[] }
  >();
  const group = (id: string) => {
    let change = changes.get(id);
    if (!change) {
      change = { removed: new Map(), placed: [] };
      changes.set(id, change);
    }
    return change;
  };
  const dirty = new Set<ElementNode>();
  listMarkerCache.delete(before);
  for (let i = from; i < to; i++) {
    const node = before[i];
    if (!isElementNode(node)) continue;
    index.ranks.delete(node);
    index.markers.delete(node);
    const entry = index.entries.get(node);
    if (entry) {
      group(entry.facts.id).removed.set(entry, entry.facts);
      index.entries.delete(node);
    }
  }
  for (let i = 0; i < count; i++) {
    const node = after[from + i];
    if (!isElementNode(node)) continue;
    const rank = lower + (i + 1) * gap;
    index.ranks.set(node, rank);
    const entry = makeListEntry(node, rank);
    if (entry) {
      group(entry.facts.id).placed.push(entry);
      index.entries.set(node, entry);
    }
  }
  for (const [id, { removed, placed }] of changes) {
    const lanes = changeLanes(
      index.lanes.get(id) ?? createLanes<RankedListNode>([]),
      removed,
      placed,
      compareRank,
      compareRank,
      (entry) => {
        index.markers.delete(entry.key.element);
        dirty.add(entry.key.element);
      }
    );
    if (lanes.size) index.lanes.set(id, lanes);
    else index.lanes.delete(id);
  }
  changedListMarkers.set(after, dirty);
  listMarkerCache.set(after, index);
};

const listMarkerSchemeCache = new WeakMap<
  object,
  DefaultListStyleScheme | undefined
>();

export const readListMarker = (
  children: readonly Descendant[],
  node: ElementNode,
  defaultLevelStyles?: DefaultListStyleScheme
) => {
  const index = listMarkerCache.get(children) ?? buildListIndex(children);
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
  const entry = index.entries.get(node);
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
