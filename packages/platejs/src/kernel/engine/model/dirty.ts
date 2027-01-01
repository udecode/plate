import { type NodeKey, recall } from '../../model/types';
import { makeNodeKey } from './bridge';
import { sameJson } from './canonical';
import { type Doc, treeAt } from './doc';
import { must } from './loom-helpers';
import {
  EMPTY,
  type ElementJSON,
  type Leaf,
  type NodeJSON,
  type Tree,
  elementId,
  isText,
  keptContent,
  work,
} from './tree';

/** A page or a node, and how many nodes stand before it among its siblings. */
type Placed = readonly [item: Tree | NodeJSON, index: number];

/** What is in the pages of a list that are as high as the highest. */
const opened = (pages: readonly Placed[], height: number): Placed[] =>
  pages.flatMap((placed) => {
    const [page, start] = placed as readonly [Tree, number];
    if (page.height < height) return [placed];
    let index = start;
    return page.items.map((item): Placed => {
      const at = index;
      index += height ? (item as Tree).count : 1;
      return [item, at];
    });
  });
/**
 * The nodes that two lists do not share, without those that both start and end with. An edit leaves all other pages as
 * they are, and in the same order.
 */
function apart(before: Tree, after: Tree) {
  let old: Placed[] = [[before, 0]];
  let now: Placed[] = [[after, 0]];
  for (let height = Math.max(before.height, after.height); ; height -= 1) {
    const isShared = (at: number) =>
      old.length && now.length && old.at(at)?.[0] === now.at(at)?.[0];
    while (isShared(-1)) {
      old.pop();
      now.pop();
    }
    let first = 0;
    while (isShared(first)) first += 1;
    [old, now] = [old.slice(first), now.slice(first)];
    if (height < 0) {
      return [old, now] as readonly [
        old: ReadonlyArray<readonly [node: NodeJSON, index: number]>,
        now: ReadonlyArray<readonly [node: NodeJSON, index: number]>,
      ];
    }
    const [mine, others] = [old, now].map(
      (list) => new Set(list.map(([page]) => page))
    );
    old = old.filter(([page]) => !others?.has(page));
    now = now.filter(([page]) => !mine?.has(page));
    work.pages += old.length + now.length;
    [old, now] = [opened(old, height), opened(now, height)];
  }
}
/** The runs of nodes in those pages. As many nodes stand between two runs in both lists, and they are the same ones. */
export function splices(before: Tree, after: Tree) {
  /** How many nodes each list has in a run, by the number of shared nodes before it. */
  const runs = new Map<number, [old: number, now: number]>();
  for (const [side, list] of apart(before, after).entries()) {
    for (const [i, [, index]] of list.entries()) {
      recall(runs, index - i, () => [0, 0] as [number, number])[
        side as 0 | 1
      ] += 1;
    }
  }
  let from = 0;
  let start = 0;
  return [...runs]
    .sort(([a], [b]) => a - b)
    .map(([kept, [old, now]]) => {
      from += old;
      start += now;
      return [
        kept + from - old,
        kept + from,
        kept + start - now,
        kept + start,
      ] as const;
    });
}
/** Whether two texts, or two elements with one id, read the same without their children. */
const isSameHead = (a: NodeJSON, b: NodeJSON): boolean => {
  const names = (node: NodeJSON) =>
    Object.keys(node).filter((key) => key !== 'id' || isText(node));
  const keys = names(a);
  return (
    keys.length === names(b).length &&
    keys.every(
      (key) =>
        a[key] === b[key] ||
        (key in b &&
          (key === 'children' ||
            (typeof a[key] === 'object' && sameJson(a[key], b[key]))))
    )
  );
};

type Nodes = Tree | (Pick<Leaf, 'height' | 'items'> & { count?: number });
const nodesOf = (node?: ElementJSON): Nodes =>
  (node && keptContent(node)) ?? { height: 0, items: node?.children ?? [] };
/** Whether two lists of nodes read differently: 0 no, 1 yes, 3 with elements that came, went or moved. Tells the elements of the second one that do, and those built again without a change. */
export function differs(
  old: Nodes,
  now: Nodes,
  add: (node: ElementJSON) => void,
  keep?: (own: ElementJSON, node: ElementJSON) => void
) {
  if (old === now) return 0;
  let left = old.items as readonly NodeJSON[];
  let right = now.items as readonly NodeJSON[];
  let other = 0;
  // The nodes of one page cost less to compare than pages.
  if (old.height + now.height) {
    const [one, two] = apart(old as Tree, now as Tree);
    if (one.some(([, index], i) => two[i]?.[1] !== index)) other |= 1;
    left = one.map(([node]) => node);
    right = two.map(([node]) => node);
  }
  let from = 0;
  let a = left.length;
  let b = right.length;
  while (from < a && left[from] === right[from]) from += 1;
  while (a > from && b > from && left[a - 1] === right[b - 1]) {
    a -= 1;
    b -= 1;
  }
  let known: Map<string, ElementJSON> | undefined;
  if (a !== b) {
    other |= left.slice(from, a).some((one) => !isText(one)) ? 3 : 1;
  }
  for (let i = from; i < b; i += 1) {
    const node = must(right[i]);
    const was = i < a ? left[i] : undefined;
    if (node === was) continue;
    if (isText(node)) {
      if (was && !isText(was)) other = 3;
      else if (!was || !isSameHead(was, node)) other |= 1;
      continue;
    }
    const id = elementId(node);
    let own = was as ElementJSON | undefined;
    if (!was || isText(was) || elementId(was) !== id) {
      known ??= new Map(
        left
          .slice(from, a)
          .flatMap((one) => (isText(one) ? [] : [[elementId(one), one]]))
      );
      own = known.get(id);
    }
    // One that is new next to nothing is neither known nor in the place of another.
    if (!own || own !== was) other = 3;
    if (own === node) continue;
    const isInside = differs(nodesOf(own), nodesOf(node), add, keep);
    if (own && !isInside && isSameHead(own, node)) {
      keep?.(own, node);
      continue;
    }
    add(node);
    other |= isInside | 1;
  }
  return other;
}

/** Those elements, and whether any came, went or moved. */
export type Dirty = readonly NodeKey[] & { readonly reshaped?: boolean };
/** The elements that differ between two documents or are only in the second one, and all elements around them. */
export function dirtyKeys(before: Doc, after: Doc, prefix: string): Dirty {
  const keys: NodeKey[] & { reshaped?: boolean } = [];
  for (const root of Object.keys({ ...after.roots, ...before.roots })) {
    const other = differs(
      treeAt(before, root) ?? EMPTY,
      treeAt(after, root) ?? EMPTY,
      (node) => keys.push(makeNodeKey(prefix, root, elementId(node)))
    );
    if (other > 1) keys.reshaped = true;
  }
  return Object.freeze(keys);
}

/** Whether two documents read the same. */
export function isSameDoc(a: Doc, b: Doc): boolean {
  const names = (values: object) => Object.keys(values).sort();
  return (
    a === b ||
    (Object.entries(a.roots).every(([key, tree]) => {
      const other = treeAt(b, key);
      // Most edits make one longer, and that takes no walk to see.
      return tree.size === other?.size && !differs(tree, other, () => {});
    }) &&
      sameJson(names(a.roots), names(b.roots)) &&
      sameJson(names(a.records), names(b.records)) &&
      Object.entries(a.records).every(
        ([key, value]) =>
          value === b.records[key] || sameJson(value, b.records[key])
      ))
  );
}
