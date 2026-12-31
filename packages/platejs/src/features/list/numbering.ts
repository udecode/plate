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
import { elementsIn } from '../../lib/splices';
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

type Numbered = { element: ElementNode; ordinal: number; index: number };
type Entry = {
  node: ElementNode;
  kind: NonNullable<ReturnType<typeof normalizeElementListKind>>;
  ordinal?: number;
  ancestors: Map<number, Numbered>;
  scheme?: DefaultListStyleScheme;
  marker?: ListMarker;
};
type ListIndex = {
  entries: WeakMap<ElementNode, Entry>;
  keys: Map<NodeKey, Entry>;
};
type Group = {
  counters: Map<number, Numbered>;
  stack: Array<{ index: number; level: number }>;
};

const lists = new WeakMap<readonly NodeJSON[], ListIndex>();
const docs = new WeakMap<Doc, Map<string, ListIndex>>();

const latestAtOrAbove = (
  ancestors: ReadonlyArray<{ index: number; level: number }>,
  limit: number
) => {
  let low = 0;
  let high = ancestors.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (ancestors[middle].level <= limit) low = middle + 1;
    else high = middle;
  }

  return low === 0 ? -1 : ancestors[low - 1].index;
};

function builder() {
  const index: ListIndex = { entries: new WeakMap(), keys: new Map() };
  const groups = new Map<string, Group>();
  let rank = 0;
  function add(node: ElementNode, key?: NodeKey) {
    const kind = normalizeElementListKind(node);
    if (!kind) return;
    const entry: Entry = { node, kind, ancestors: new Map() };
    index.entries.set(node, entry);
    if (key) index.keys.set(key, entry);
    if (isStruckListElement(node)) return;
    const id = typeof node.listId === 'string' ? node.listId : '';
    let group = groups.get(id);
    if (!group) groups.set(id, (group = { counters: new Map(), stack: [] }));
    const { counters, stack } = group;
    const level = Math.max(1, num(node.indent, 1));
    if (kind === 'numbered') {
      const levels = readListLevelsObj(node.listLevels);
      const continues = (depth: number, prior: Numbered) => {
        const restart = (
          depth === level
            ? levels
            : (levels ?? readListLevelsObj(prior.element.listLevels))
        )?.[depth]?.restartAfter;
        return (
          restart === 0 ||
          latestAtOrAbove(stack, Math.min(depth - 1, restart ?? depth - 1)) <
            prior.index
        );
      };
      const previous = counters.get(level);
      const start = isSafeListOrdinal(node.listStart)
        ? node.listStart
        : (levels?.[level]?.start ?? 1);
      entry.ordinal = isSafeListOrdinal(node.listRestart)
        ? node.listRestart
        : previous && continues(level, previous)
          ? previous.ordinal + 1
          : start;
      if (
        level > 1 &&
        (levels || resolveExplicitListStyle(node) === 'decimal-outline')
      ) {
        for (const [depth, parent] of counters) {
          if (depth < level && continues(depth, parent)) {
            entry.ancestors.set(depth, parent);
          }
        }
      }
      counters.set(level, {
        element: node,
        index: rank,
        ordinal: entry.ordinal,
      });
    }
    while (stack.length && (stack.at(-1)?.level ?? 0) >= level) stack.pop();
    stack.push({ level, index: rank });
    rank += 1;
  }
  return { index, add };
}

function marker(entry: Entry | undefined, styles?: DefaultListStyleScheme) {
  if (!entry) return undefined;
  const scheme =
    styles?.numbered?.length || styles?.bulleted?.length ? styles : undefined;
  if (!entry.marker || entry.scheme !== scheme) {
    entry.scheme = scheme;
    entry.marker = buildMarkerFromOrdinal(
      entry.node,
      entry.kind,
      entry.ordinal,
      entry.ancestors,
      scheme
    );
  }
  return entry.marker;
}

export function readListMarker(
  children: readonly NodeJSON[],
  node: ElementNode,
  scheme?: DefaultListStyleScheme
) {
  let index = lists.get(children);
  if (!index) {
    const built = builder();
    function visit(nodes: readonly NodeJSON[]) {
      for (const child of nodes) {
        if (!isElementNode(child)) continue;
        built.add(child);
        visit(child.children);
      }
    }
    visit(children);
    ({ index } = built);
    lists.set(children, index);
  }
  return marker(index.entries.get(node), scheme);
}

function sameNumbering(a: ElementNode, b: ElementNode) {
  return (
    a === b ||
    (normalizeElementListKind(a) === normalizeElementListKind(b) &&
      isStruckListElement(a) === isStruckListElement(b) &&
      [
        'listId',
        'listType',
        'listStyleType',
        'listStyle',
        'indent',
        'listStart',
        'listRestart',
        'listRestartPolite',
        'listLevels',
      ].every((k) => Object.is(a[k], b[k])))
  );
}

function topKey(doc: Doc, index: number, root?: string): NodeKey | undefined {
  const pt = doc.point([index], 0, root);
  if (!pt) return undefined;
  const nodes = doc.nodes(span(pt.pos, pt.pos + 1, root));
  const first = nodes[Symbol.iterator]().next();
  return first.done ? undefined : first.value[0];
}

/** Numbering depends on list order and marker properties, never on text or distance between items. */
export function advanceListIndex({ before, after, changes }: Receipt) {
  const old = before.doc;
  const { doc } = after;
  const prior = docs.get(old);
  if (!prior || old === doc) return;
  const moved = changes.some((c) =>
    c.steps.some((step) => step.kind === 'move')
  );
  const next = new Map<string, ListIndex>();
  function reusable(index: ListIndex, root?: string) {
    const splices = doc.splices(old, root);
    const single = splices.length === 1;
    for (const [from, to, start, end] of splices) {
      const firstKey =
        !moved && single && to - from === 1 && end - start === 1
          ? topKey(old, from, root)
          : undefined;
      const sameSingleBlock =
        firstKey !== undefined && firstKey === topKey(doc, start, root);
      const keys: NodeKey[] = [];
      for (const [key] of elementsIn(
        old,
        root,
        sameSingleBlock ? doc : undefined,
        from,
        to
      )) {
        if (index.keys.has(key)) keys.push(key);
      }
      let pos = 0;
      for (const [key, node] of elementsIn(
        doc,
        root,
        sameSingleBlock ? old : undefined,
        start,
        end
      )) {
        if (!normalizeElementListKind(node)) continue;
        const entry = index.keys.get(key);
        if (key !== keys[pos] || !entry || !sameNumbering(node, entry.node)) {
          return false;
        }
        pos += 1;
        index.entries.set(node, entry);
      }
      if (pos !== keys.length) return false;
    }
    return true;
  }
  for (const [id, index] of prior) {
    if (reusable(index, id || undefined)) next.set(id, index);
  }
  docs.set(doc, next);
}

export function readListMarkerInDoc(
  doc: Doc,
  at: NodeKey | ElementNode,
  ownRoot?: string,
  scheme?: DefaultListStyleScheme
) {
  const root =
    ownRoot ?? (typeof at === 'string' ? doc.node(at)?.at.root : undefined);
  const id = root ?? '';
  let byRoot = docs.get(doc);
  if (!byRoot) docs.set(doc, (byRoot = new Map()));
  let index = byRoot.get(id);
  if (!index) {
    const built = builder();
    for (const [key, node] of elementsIn(doc, root)) built.add(node, key);
    ({ index } = built);
    byRoot.set(id, index);
  }
  if (typeof at === 'string') return marker(index.keys.get(at), scheme);
  const entry = index.entries.get(at);
  if (entry) return marker(entry, scheme);
  const key = at.id && doc.byId(at.id, root);
  if (key && index.keys.has(key)) return marker(index.keys.get(key), scheme);
  if (!normalizeElementListKind(at)) return undefined;
  const target = JSON.stringify(at);
  for (const [k, item] of index.keys) {
    if (JSON.stringify(doc.node(k)?.value) === target) {
      return marker(item, scheme);
    }
  }
  return undefined;
}
