import {
  type Doc,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Receipt,
  span,
} from '../../core';
import { isString } from '../../core/plugin-utils';
import { recall } from '../../core/recall';
import { firstNot } from '../../core/search';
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
/** The indexes read from a document. Each entry brings the code that keeps it, so lists drawn without it do not ship it. */
const docs = new WeakMap<
  Doc,
  Readonly<{
    roots: Map<string, ListIndex>;
    advance: (receipt: Receipt, prior: ReadonlyMap<string, ListIndex>) => void;
  }>
>();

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
    const { counters, stack } = recall(
      groups,
      isString(node.listId) ? node.listId : '',
      (): Group => ({ counters: new Map(), stack: [] })
    );
    const level = Math.max(1, num(node.indent, 1));
    if (kind === 'numbered') {
      const levels = readListLevelsObj(node.listLevels);
      const continues = (depth: number, prior: Numbered) => {
        const restart = (
          depth === level
            ? levels
            : (levels ?? readListLevelsObj(prior.element.listLevels))
        )?.[depth]?.restartAfter;
        if (restart === 0) return true;
        const limit = Math.min(depth - 1, restart ?? depth);
        const end = firstNot(stack.length, (i) => stack[i].level <= limit);
        return !end || stack[end - 1].index < prior.index;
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
    while ((stack.at(-1)?.level ?? 0) >= level) stack.pop();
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
  const index = recall(lists, children, () => {
    const built = builder();
    function visit(nodes: readonly NodeJSON[]) {
      for (const child of nodes) {
        if (!isElementNode(child)) continue;
        built.add(child);
        visit(child.children);
      }
    }
    visit(children);
    return built.index;
  });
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
  const [first] = doc.nodes(span(pt.pos, pt.pos + 1, root));
  return first?.[0];
}

/** Carries the indexes of a document over to the next one. */
export function advanceListIndex(receipt: Receipt) {
  const old = receipt.before.doc;
  const entry = docs.get(old);
  if (entry && old !== receipt.after.doc) entry.advance(receipt, entry.roots);
}

/** Numbering depends on list order and marker properties, never on text or distance between items. */
function advance(
  { before, after, changes }: Receipt,
  prior: ReadonlyMap<string, ListIndex>
) {
  const old = before.doc;
  const { doc } = after;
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
  docs.set(doc, { roots: next, advance });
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
  const { roots } = recall(docs, doc, () => ({
    roots: new Map<string, ListIndex>(),
    advance,
  }));
  const index = recall(roots, id, () => {
    const built = builder();
    for (const [key, node] of elementsIn(doc, root)) built.add(node, key);
    return built.index;
  });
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
