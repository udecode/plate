import type { NodeKey } from '../../model/types';
import { makeNodeKey } from './bridge';
import { canonicalStringify } from './canonical';
import { type Doc, same } from './doc';
import { must } from './loom-helpers';
import {
  type Branch,
  EMPTY,
  type ElementJSON,
  type Leaf,
  type NodeJSON,
  type Tree,
  contentOf,
  headOf,
  elementId,
  isContainer,
  isText,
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
function opened(
  pages: ReadonlyArray<Placed<Tree>>,
  height: number
): ReadonlyArray<Placed<Tree>> {
  return pages.flatMap((placed) => {
    const [page, start] = placed;
    if (page.height < height) return [placed];
    let index = start;
    return (page as Branch).items.map((item) => {
      const at = index;
      index += item.count;
      return [item, at] as const;
    });
  });
}
const nodesIn = (
  pages: ReadonlyArray<Placed<Tree>>
): ReadonlyArray<Placed<NodeJSON>> =>
  pages.flatMap(([page, start]) =>
    (page as Leaf).items.map((node, i) => [node, start + i] as const)
  );
/** The nodes in pages that only one of two lists has. An edit leaves all other pages as they are. */
function apart(before: Tree, after: Tree) {
  let old: ReadonlyArray<Placed<Tree>> = [[before, 0]];
  let now: ReadonlyArray<Placed<Tree>> = [[after, 0]];
  for (let height = Math.max(before.height, after.height); ; height -= 1) {
    [old, now] = [without(old, now), without(now, old)];
    work.pages += old.length + now.length;
    if (!height) return [nodesIn(old), nodesIn(now)] as const;
    [old, now] = [opened(old, height), opened(now, height)];
  }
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
const isSameHead = (a: NodeJSON, b: NodeJSON): boolean => {
  const [one, two] = [headOf(a), headOf(b)];
  return same(one, two) || canonicalStringify(one) === canonicalStringify(two);
};

const content = (from?: ElementJSON) =>
  from && isContainer(from) ? contentOf(from) : EMPTY;
/** Whether two lists of nodes read differently. Tells the elements of the second one that do, and those built again without a change. */
export function differs(
  old: Tree,
  now: Tree,
  add: (node: ElementJSON) => void,
  keep?: (own: ElementJSON, node: ElementJSON) => void
) {
  if (old === now) return false;
  const [left, right] = apart(old, now);
  const known = new Map(
    left.flatMap(([node]) => (isText(node) ? [] : [[elementId(node), node]]))
  );
  let isOther = left.length !== right.length;
  for (const [i, [node, index]] of right.entries()) {
    const [was, place] = left[i] ?? [];
    if (index !== place) isOther = true;
    if (node === was) continue;
    if (isText(node)) {
      isOther ||= !was || !isText(was) || !isSameHead(was, node);
      continue;
    }
    const own = known.get(elementId(node));
    if (own !== was) isOther = true;
    if (own === node) continue;
    const isInside = differs(content(own), content(node), add, keep);
    if (own && !isInside && isSameHead(own, node)) {
      keep?.(own, node);
      continue;
    }
    add(node);
    isOther = true;
  }
  return isOther;
}

/** The elements that differ between two documents or are only in the second one, and all elements around them. */
export function dirtyKeys(
  before: Doc,
  after: Doc,
  prefix: string
): readonly NodeKey[] {
  const keys: NodeKey[] = [];
  for (const [root, tree] of Object.entries(after.roots)) {
    const old = Object.hasOwn(before.roots, root) ? before.roots[root] : EMPTY;
    differs(old ?? EMPTY, tree, (node) =>
      keys.push(makeNodeKey(prefix, root, elementId(node)))
    );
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
