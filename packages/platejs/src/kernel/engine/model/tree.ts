import { type Run, ownText } from './chunks';
import { must } from './loom-helpers';

export const work = {
  pages: 0,
  copies: 0,
};

export type Props = Readonly<Record<string, unknown>>;
export interface TextJSON {
  readonly text: string;
  readonly [mark: string]: unknown;
}
export interface ElementJSON {
  readonly id: string;
  readonly type: string;
  readonly children?: readonly NodeJSON[];
  readonly [prop: string]: unknown;
}
export type NodeJSON = ElementJSON | TextJSON;
const FANOUT = 32;
const PROMOTE = 64;
const LIGHT = 8;
const CONTENT = Symbol.for('lazy.c');
/**
 * What was found out about a page. It is here because a WeakMap with an entry for each page stops everything for up to
 * 100 ms when it grows, and makes each garbage collection longer.
 */
interface Notes extends Placed {
  /** Its checksum. */
  sum: Run | null;
  /** The last path that was looked up from here. */
  path: Frame[] | null;
}
export interface Placed {
  /** Its number in a store. */
  place: { readonly shelf: object; readonly id: number } | null;
}
export interface Frame {
  readonly node: ElementJSON | null;
  readonly content: Tree;
  readonly start: number;
  readonly index: number;
  readonly childStart: number;
}
export interface Leaf extends Notes {
  readonly height: 0;
  readonly items: readonly NodeJSON[];
  readonly ends: readonly number[];
  readonly count: number;
  readonly size: number;
  readonly types: number;
  /** Two numbers for each item: its checksum, once it was read. */
  sums: number[] | null;
}
export interface Branch extends Notes {
  readonly height: number;
  readonly items: readonly Tree[];
  readonly ends: readonly number[];
  readonly count: number;
  readonly size: number;
  readonly types: number;
}
export type Tree = Leaf | Branch;
export const isText = (node: NodeJSON): node is TextJSON =>
  (node as TextJSON).text !== undefined;
export const isContainer = (node: NodeJSON): node is ElementJSON =>
  'children' in node;
const typeBits = new Map<string, number>([['text', 1]]);
export function typeBit(type: string): number {
  let bit = typeBits.get(type);
  if (bit === undefined) {
    bit = typeBits.size < 31 ? 1 << typeBits.size : 1 << 31;
    typeBits.set(type, bit);
  }
  return bit;
}
export const typeOf = (node: NodeJSON): string =>
  isText(node) ? 'text' : node.type;
export function typesBetween(
  tree: Tree,
  from: number,
  to: number
): readonly string[] {
  const found = new Set<string>();
  const visit = (page: Tree, start: number): void => {
    const end = start + page.size;
    if (end <= from || start >= to) return;
    work.pages += 1;
    if (from <= start && end <= to && page.types >= 0) {
      for (const [type, bit] of typeBits) if (page.types & bit) found.add(type);
      return;
    }
    page.items.forEach((item, i) => {
      const at = start + (i ? must(page.ends[i - 1]) : 0);
      if (page.height > 0) visit(item as Tree, at);
      else if (at < to && start + must(page.ends[i]) > from) {
        found.add(typeOf(item as NodeJSON));
      }
    });
  };
  visit(tree, 0);
  return [...found].sort();
}
/** The content of an element that is large enough to hold pages of its own. */
export const keptContent = (node: NodeJSON): Tree | undefined =>
  (node as { [CONTENT]?: Tree })[CONTENT];
function weigh(children: readonly NodeJSON[], limit: number): number {
  let count = 0;
  for (const child of children) {
    if (isText(child)) return count;
    count += 1;
    if (keptContent(child)) return limit;
    if (count < limit && isContainer(child)) {
      count += weigh(must(child.children), limit - count);
    }
    if (count >= limit) return limit;
  }
  return count;
}
export function sizeOf(node: NodeJSON): number {
  if (isText(node)) return node.text.length;
  const kept = keptContent(node);
  if (kept) return 2 + kept.size;
  const { children } = node;
  if (!children) return 1;
  let size = 2;
  for (const child of children) size += sizeOf(child);
  return size;
}
export function leaf(
  items: readonly NodeJSON[],
  sizes?: readonly number[],
  sums: number[] | null = null
): Leaf {
  const ends: number[] = new Array(items.length);
  let size = 0;
  let types = 0;
  let last = '';
  for (let i = 0; i < items.length; i += 1) {
    size += sizes ? must(sizes[i]) : sizeOf(must(items[i]));
    ends[i] = size;
    const type = typeOf(must(items[i]));
    if (type !== last) types |= typeBit(type);
    last = type;
  }
  const count = items.length;
  return {
    height: 0,
    items,
    ends,
    count,
    size,
    types,
    sums,
    sum: null,
    path: null,
    place: null,
  };
}
export function branch(items: readonly Tree[]): Branch {
  const ends: number[] = new Array(items.length);
  let size = 0;
  let count = 0;
  let types = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = must(items[i]);
    size += item.size;
    count += item.count;
    types |= item.types;
    ends[i] = size;
  }
  const height = must(items[0]).height + 1;
  return {
    height,
    items,
    ends,
    count,
    size,
    types,
    sum: null,
    path: null,
    place: null,
  };
}
export const EMPTY: Tree =
  /*#__PURE__*/
  leaf([]);
function pages<T>(items: readonly T[]): Array<readonly T[]> {
  const count = Math.ceil(items.length / FANOUT);
  if (count === 1) return [items];
  const at = (i: number): number => Math.floor((i * items.length) / count);
  return Array.from({ length: count }, (_, i) => items.slice(at(i), at(i + 1)));
}
function stack(level: readonly Tree[]): Tree {
  let nodes = level;
  while (nodes.length > 1) nodes = pages(nodes).map(branch);
  let root = nodes[0] ?? EMPTY;
  while (root.height > 0 && root.items.length === 1) {
    root = must((root as Branch).items[0]);
  }
  return root;
}
export const treeOf = (items: readonly NodeJSON[]): Tree =>
  items.length ? stack(pages(items).map((page) => leaf(page))) : EMPTY;
export interface Change {
  readonly from: number;
  readonly to: number;
  readonly run: readonly NodeJSON[];
}
function spliceLevel(node: Tree, changes: readonly Change[]): Tree[] {
  work.pages += 1;
  if (node.height === 0) {
    const { items, ends, sums } = node as Leaf;
    const next: NodeJSON[] = [];
    const sizes: number[] = [];
    const known: number[] = [];
    let at = 0;
    const keep = (to: number): void => {
      for (; at < to; at += 1) {
        next.push(must(items[at]));
        sizes.push(must(ends[at]) - (at ? must(ends[at - 1]) : 0));
        if (sums) known.push(must(sums[at * 2]), must(sums[at * 2 + 1]));
      }
    };
    for (const { from, to, run } of changes) {
      keep(from);
      for (const child of run) {
        next.push(child);
        sizes.push(sizeOf(child));
        known.push(Number.NaN, Number.NaN);
      }
      at = to;
    }
    keep(items.length);
    if (!next.length) return [];
    const parts = pages(sizes);
    let from = 0;
    return pages(next).map((page, i) => {
      const start = from;
      from += page.length * 2;
      return leaf(page, parts[i], sums && known.slice(start, from));
    });
  }
  const next: Tree[] = [];
  let start = 0;
  let k = 0;
  let placed = false;
  for (const item of (node as Branch).items) {
    const end = start + item.count;
    const own: Change[] = [];
    for (; k < changes.length && must(changes[k]).from <= end; k += 1) {
      const { from, to, run } = must(changes[k]);
      own.push({
        from: Math.max(from, start) - start,
        to: Math.min(to, end) - start,
        run: placed ? [] : run,
      });
      placed = to > end;
      if (placed) break;
    }
    if (!own.length) next.push(item);
    else for (const part of spliceLevel(item, own)) next.push(part);
    start = end;
  }
  const merged = mergeSmall(next);
  return merged.length ? pages(merged).map(branch) : [];
}
function mergeSmall(items: Tree[]): Tree[] {
  for (let i = 0; i + 1 < items.length;) {
    const left = must(items[i]);
    const right = must(items[i + 1]);
    if (left.items.length + right.items.length > FANOUT / 2) i += 1;
    else {
      const both =
        left.height > 0
          ? branch([...(left as Branch).items, ...(right as Branch).items])
          : joinedLeaf(left as Leaf, right as Leaf);
      items.splice(i, 2, both);
    }
  }
  return items;
}
const joinedLeaf = (left: Leaf, right: Leaf): Leaf =>
  leaf(
    [...left.items, ...right.items],
    undefined,
    left.sums && right.sums && [...left.sums, ...right.sums]
  );
export function splice(tree: Tree, changes: readonly Change[]): Tree {
  const [{ from, to, run }] = changes as [Change];
  const isAll = changes.length === 1 && to - from === tree.count;
  return isAll ? treeOf(run) : stack(spliceLevel(tree, changes));
}
export interface Found {
  node: NodeJSON;
  index: number;
  start: number;
}
const firstAbove = (ends: readonly number[], pos: number): number => {
  let low = 0;
  let high = ends.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (must(ends[mid]) > pos) high = mid;
    else low = mid + 1;
  }
  return low;
};
export function childAt(tree: Tree, pos: number): Found {
  let node = tree;
  let start = 0;
  let index = 0;
  for (;;) {
    work.pages += 1;
    const i = firstAbove(node.ends, pos - start);
    if (i) start += must(node.ends[i - 1]);
    if (node.height === 0) {
      return { node: must((node as Leaf).items[i]), index: index + i, start };
    }
    const { items } = node as Branch;
    for (let k = 0; k < i; k += 1) index += must(items[k]).count;
    node = must(items[i]);
  }
}
export function childBy(tree: Tree, index: number): Found {
  let node = tree;
  let start = 0;
  let left = index;
  while (node.height > 0) {
    work.pages += 1;
    for (const item of (node as Branch).items) {
      if (left < item.count) {
        node = item;
        break;
      }
      left -= item.count;
      start += item.size;
    }
  }
  if (left) start += must(node.ends[left - 1]);
  return { node: must((node as Leaf).items[left]), index, start };
}
export function eachChild(
  tree: Tree,
  from: number,
  to: number,
  visit: (node: NodeJSON, start: number, index: number, end: number) => void,
  start = 0,
  index = 0
): void {
  let at = start;
  let count = index;
  for (let i = 0; i < tree.items.length; i += 1) {
    const end = start + must(tree.ends[i]);
    if (at > to) return;
    if (end >= from) {
      if (tree.height === 0) {
        visit(must((tree as Leaf).items[i]), at, count, end);
      } else {
        eachChild(must((tree as Branch).items[i]), from, to, visit, at, count);
      }
    }
    at = end;
    count += tree.height === 0 ? 1 : must((tree as Branch).items[i]).count;
  }
}
export function toArray(tree: Tree): readonly NodeJSON[] {
  if (tree.height === 0) return Object.freeze((tree as Leaf).items);
  const out: NodeJSON[] = [];
  const walk = (node: Tree): void => {
    if (node.height === 0) {
      for (const item of (node as Leaf).items) out.push(item);
    } else for (const item of (node as Branch).items) walk(item);
  };
  walk(tree);
  return Object.freeze(out);
}
export const contentOf = (node: ElementJSON): Tree =>
  keptContent(node) ?? leaf(must(node.children));
export const emptyContainers = new WeakSet<object>();
/** Gives a node children that are made when somebody first reads them. */
export function putChildren(
  node: object,
  make: () => readonly unknown[]
): void {
  let memo: readonly unknown[] | undefined;
  const get: (() => readonly unknown[]) & { [CONTENT]?: 1 } = () =>
    (memo ??= make());
  get[CONTENT] = 1;
  Object.defineProperty(node, 'children', { get, enumerable: true });
}
export function element(head: Props, content: Tree): ElementJSON {
  const node: Record<string, unknown> = {};
  for (const key of Object.keys(head)) {
    node[key] = key === 'children' ? undefined : head[key];
  }
  const wide = content.count > PROMOTE;
  if (wide) putChildren(node, () => toArray(content));
  else node.children = toArray(content);
  const heavy =
    wide ||
    (!(content.types & 1) &&
      (content.count > LIGHT ||
        weigh(node.children as readonly NodeJSON[], LIGHT + 1) > LIGHT));
  if (heavy) Object.defineProperty(node, CONTENT, { value: content });
  return Object.freeze(node) as unknown as ElementJSON;
}
function sameTree(a: Tree, b: Tree): boolean {
  if (a === b) return true;
  if (a.size !== b.size || a.count !== b.count) return false;
  if (a.height && b.height && a.items.length === b.items.length) {
    const [left, right] = [a.items, b.items] as [Tree[], Tree[]];
    const aligned = left.every(
      ({ count }, i) => count === must(right[i]).count
    );
    if (aligned) return left.every((page, i) => sameTree(page, must(right[i])));
  }
  const [one, two] = [toArray(a), toArray(b)];
  return one.every((node, i) => sameNode(node, must(two[i])));
}
function sameNode(a: NodeJSON, b: NodeJSON): boolean {
  if (a === b) return true;
  const [one, two] = [headOf(a), headOf(b)];
  if (JSON.stringify(one) !== JSON.stringify(two)) return false;
  if (!isContainer(a) || !isContainer(b)) {
    return isContainer(a) === isContainer(b);
  }
  return sameTree(contentOf(a), contentOf(b));
}
export function headOf(node: Props): Props {
  const head: Record<string, unknown> = {};
  for (const key of Object.keys(node)) {
    if (key !== 'children') head[key] = node[key];
  }
  return head;
}
export function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value;
  const inner = Array.isArray(value) ? value : Object.values(value);
  for (const item of inner) if (typeof item === 'object') deepFreeze(item);
  return Object.freeze(value);
}
const freezeProps = (node: Props): void => {
  for (const key in node) {
    if (key !== 'children' && typeof node[key] === 'object') {
      deepFreeze(node[key]);
    }
  }
};
export function adopt(node: NodeJSON): NodeJSON {
  if (keptContent(node)) return node;
  freezeProps(node);
  if (isText(node)) return ownText(node);
  if (!isContainer(node)) return Object.freeze(node);
  const children = node.children as NodeJSON[];
  let same = true;
  const own = children.map((child) => {
    const next = adopt(child);
    same &&= next === child;
    return next;
  });
  const light = !own.length || weigh(own, LIGHT + 1) <= LIGHT;
  if (same && light) {
    Object.freeze(children);
    return Object.freeze(node);
  }
  return element(node, treeOf(own));
}
