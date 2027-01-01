import type { NodeKey } from '../../model/types';
import { makeNodeKey } from './bridge';
import { canonicalStringify } from './canonical';
import type { Doc } from './doc';
import { must } from './loom-helpers';
import {
  type Branch,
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
type Placed<T> = readonly [item: T, index: number];

function without<T>(
  mine: ReadonlyArray<Placed<T>>,
  others: ReadonlyArray<Placed<T>>
): ReadonlyArray<Placed<T>> {
  const known = new Set(others.map(([item]) => item));
  return mine.filter(([item]) => !known.has(item));
}
/** The items of the pages that high, in place of those pages. The items of the lowest pages are nodes. */
const opened = (
  pages: ReadonlyArray<Placed<Tree>>,
  height: number
): ReadonlyArray<Placed<Tree>> =>
  pages.flatMap((placed) => {
    const [page, first] = placed;
    if (page.height < height) return [placed];
    let index = first;
    return (page as Branch).items.map((item) => {
      const at = index;
      index += height ? item.count : 1;
      return [item, at] as const;
    });
  });
/** The nodes in pages that only one of two lists has. An edit leaves all other pages as they are. */
function apart(before: Tree, after: Tree) {
  let old: ReadonlyArray<Placed<Tree>> = [[before, 0]];
  let now: ReadonlyArray<Placed<Tree>> = [[after, 0]];
  for (let height = Math.max(before.height, after.height); height >= 0;) {
    [old, now] = [without(old, now), without(now, old)];
    work.pages += old.length + now.length;
    [old, now] = [opened(old, height), opened(now, height)];
    height -= 1;
  }
  return [old, now] as unknown as readonly [
    ReadonlyArray<Placed<NodeJSON>>,
    ReadonlyArray<Placed<NodeJSON>>,
  ];
}
/** The runs of nodes in those pages. As many nodes stand between two runs in both lists, and they are the same ones. */
export function splices(before: Tree, after: Tree) {
  /** How many nodes each list has in a run, by the number of shared nodes before it. */
  const runs = new Map<number, [old: number, now: number]>();
  for (const [side, list] of apart(before, after).entries()) {
    for (const [i, [, index]] of list.entries()) {
      const run = runs.get(index - i) ?? [0, 0];
      run[side as 0 | 1] += 1;
      runs.set(index - i, run);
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
            (typeof a[key] === 'object' &&
              canonicalStringify(a[key]) === canonicalStringify(b[key]))))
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
  const treeOf = ({ roots }: Doc, root: string) =>
    (Object.hasOwn(roots, root) && roots[root]) || EMPTY;
  for (const root of Object.keys({ ...after.roots, ...before.roots })) {
    const other = differs(treeOf(before, root), treeOf(after, root), (node) =>
      keys.push(makeNodeKey(prefix, root, elementId(node)))
    );
    if (other > 1) keys.reshaped = true;
  }
  return Object.freeze(keys);
}

/** Whether two documents read the same. */
export function isSameDoc(a: Doc, b: Doc): boolean {
  const names = (values: object) =>
    canonicalStringify(Object.keys(values).sort());
  return (
    a === b ||
    (names(a.roots) === names(b.roots) &&
      names(a.records) === names(b.records) &&
      Object.entries(a.records).every(
        ([key, value]) =>
          value === b.records[key] ||
          canonicalStringify(value) === canonicalStringify(b.records[key])
      ) &&
      Object.entries(a.roots).every(
        ([key, tree]) =>
          Object.hasOwn(b.roots, key) &&
          !differs(tree, must(b.roots[key]), () => {})
      ))
  );
}
