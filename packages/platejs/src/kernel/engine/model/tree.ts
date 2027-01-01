import { firstNot, markLazyChildren } from '../../model/types';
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
  /** Missing where only the kernel knows the id, so read it with `elementId`. */
  readonly id?: string;
  readonly type: string;
  readonly children?: readonly NodeJSON[];
  readonly [prop: string]: unknown;
}
export type NodeJSON = ElementJSON | TextJSON;
const FANOUT = 32;
const PROMOTE = 64;
const LIGHT = 8;
const CONTENT = Symbol('c');
/**
 * What was found out about a page. It is here because a WeakMap with an entry for each page stops everything for up to
 * 100 ms when it grows, and makes each garbage collection longer.
 */
interface Notes extends Placed {
  /** Its checksum. */
  sum: Run | null;
  /** The last path that was looked up from here. */
  path: Frame[] | null;
  /** What a table has in these rows or cells. */
  shape: Shape | null;
  /** What it is in an export, once one was made. */
  json?: string;
}
export interface Shape {
  /** How many cells each row has, or -1 when rows differ or a cell spans more than one place. */
  readonly width: number;
  /** Bits of the types of the cells. */
  readonly types: bigint;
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
  readonly types: bigint;
  readonly deep: bigint;
  /** Two numbers for each item: its checksum, once it was read. */
  sums: number[] | null;
}
export interface Branch extends Notes {
  readonly height: number;
  readonly items: readonly Tree[];
  readonly ends: readonly number[];
  readonly count: number;
  readonly size: number;
  readonly types: bigint;
  readonly deep: bigint;
}
export type Tree = Leaf | Branch;
export const isText = (node: NodeJSON): node is TextJSON =>
  (node as TextJSON).text !== undefined;
export const isContainer = (node: NodeJSON): node is ElementJSON =>
  'children' in node;
/** What the ids start with that a document gets for its elements without one. */
export const SEED = '\u0001k:seed/';
/**
 * The id of an element that came without one. Nobody outside sees it, so the element can go out as it is. As long as
 * nobody reads it, it stays the number of the element, because the texts take a third of the time that a document needs.
 */
// oxlint-disable-next-line typescript/no-extraneous-class -- it only hands its subclass the node that gets the private field
class Hidden extends class {
  constructor(node: object) {
    // oxlint-disable-next-line no-constructor-return -- the subclass puts its private field on this object
    return node;
  }
} {
  #id: string | number;
  /** Puts an id on a node that is not frozen yet. A private field takes a third of the time of a hidden property. */
  constructor(node: object, id: string | number) {
    super(node);
    this.#id = id;
  }
  static read = (node: object): string | undefined => {
    if (!(#id in node)) return undefined;
    const id = node.#id;
    return typeof id === 'string' ? id : (node.#id = SEED + id);
  };
}
export const hiddenId = Hidden.read;
export const hideId = (node: object, id: string | number): object =>
  new Hidden(node, id);
export const elementId = (node: object): string =>
  hiddenId(node) ?? ((node as ElementJSON).id as string);
const typeBits = new Map<string, bigint>([['text', 1n]]);
export function typeBit(type: string): bigint {
  let bit = typeBits.get(type);
  if (!bit) typeBits.set(type, (bit = 1n << BigInt(typeBits.size)));
  return bit;
}
export const knownTypeBit = (type: string): bigint => typeBits.get(type) ?? 0n;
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
    if (from <= start && end <= to) {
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
const deepTypes = (node: NodeJSON): bigint =>
  isText(node)
    ? 1n
    : typeBit(node.type) |
      (keptContent(node)?.deep ??
        node.children?.reduce((b, c) => b | deepTypes(c), 0n) ??
        0n);
/** With `most`, the types that are in it at most, it stops reading types once it has found them all. */
export function leaf(
  items: readonly NodeJSON[],
  sizes?: readonly number[],
  sums: number[] | null = null,
  most?: readonly [types: bigint, deep: bigint]
): Leaf {
  const ends: number[] = new Array(items.length);
  let size = 0;
  let types = 0n;
  let deep = 0n;
  for (let i = 0; i < items.length; i += 1) {
    const item = must(items[i]);
    size += sizes ? must(sizes[i]) : sizeOf(item);
    ends[i] = size;
    if (types !== most?.[0] || deep !== most[1]) {
      types |= typeBit(typeOf(item));
      deep |= deepTypes(item);
    }
  }
  return {
    height: 0,
    items,
    ends,
    count: items.length,
    size,
    types,
    deep,
    sums,
    sum: null,
    shape: null,
    path: null,
    place: null,
  };
}
export function branch(items: readonly Tree[]): Branch {
  const ends: number[] = new Array(items.length);
  let size = 0;
  let count = 0;
  let types = 0n;
  let deep = 0n;
  for (let i = 0; i < items.length; i += 1) {
    const item = must(items[i]);
    size += item.size;
    count += item.count;
    types |= item.types;
    deep |= item.deep;
    ends[i] = size;
  }
  return {
    height: must(items[0]).height + 1,
    items,
    ends,
    count,
    size,
    types,
    deep,
    sum: null,
    shape: null,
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
export function treeOf(
  items: readonly NodeJSON[],
  sizes?: readonly number[]
): Tree {
  if (!items.length) return EMPTY;
  const parts = sizes && pages(sizes);
  return stack(pages(items).map((page, i) => leaf(page, parts?.[i])));
}
export interface Change {
  readonly from: number;
  readonly to: number;
  readonly run: readonly NodeJSON[];
}
function spliceLevel(node: Tree, changes: readonly Change[]): Tree[] {
  work.pages += 1;
  if (node.height === 0) {
    const { items, ends, sums } = node as Leaf;
    let { types, deep } = node;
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
        types |= typeBit(typeOf(child));
        deep |= deepTypes(child);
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
      return leaf(page, parts[i], sums && known.slice(start, from), [
        types,
        deep,
      ]);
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
export function childAt(tree: Tree, pos: number): Found {
  let node = tree;
  let start = 0;
  let index = 0;
  for (;;) {
    work.pages += 1;
    const { ends } = node;
    const rest = pos - start;
    const i = firstNot(ends.length - 1, (at) => must(ends[at]) <= rest);
    if (i) start += must(ends[i - 1]);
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
  const { ends, height } = tree;
  const items = tree.items as ReadonlyArray<NodeJSON & Tree>;
  const first = firstNot(ends.length - 1, (i) => start + must(ends[i]) < from);
  let at = first ? start + must(ends[first - 1]) : start;
  let count = index;
  for (let i = height ? 0 : first; i < items.length && at <= to; i += 1) {
    const item = must(items[i]);
    if (i >= first) {
      const end = start + must(ends[i]);
      if (height) eachChild(item, from, to, visit, at, count);
      else if (end >= from) visit(item, at, count + i, end);
      at = end;
    }
    if (height) count += item.count;
  }
}
export const toArray = (tree: Tree): readonly NodeJSON[] =>
  Object.freeze(
    tree.height
      ? ([] as NodeJSON[]).concat(...(tree as Branch).items.map(toArray))
      : (tree as Leaf).items
  );
export const contentOf = (node: ElementJSON): Tree =>
  keptContent(node) ?? leaf(must(node.children));
export const emptyContainers = new WeakSet<object>();
/** Gives a node children that are made when somebody first reads them. */
export function putChildren(
  node: object,
  make: () => readonly unknown[]
): void {
  let memo: readonly unknown[] | undefined;
  Object.defineProperty(node, 'children', {
    get: markLazyChildren(() => (memo ??= make())),
    enumerable: true,
  });
}
export function ownProps(source: Props): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    if (key !== 'children') out[key] = source[key];
  }
  return out;
}
export function element(head: Props, content: Tree): ElementJSON {
  const node = ownProps(head);
  const id = hiddenId(head);
  if (id) hideId(node, id);
  const wide = content.count > PROMOTE;
  if (wide) putChildren(node, () => toArray(content));
  else node.children = toArray(content);
  const heavy =
    wide ||
    (!(content.types & 1n) &&
      (content.count > LIGHT ||
        weigh(node.children as readonly NodeJSON[], LIGHT + 1) > LIGHT));
  if (heavy) Object.defineProperty(node, CONTENT, { value: content });
  return Object.freeze(node) as unknown as ElementJSON;
}
export function headOf(node: Props): Props {
  const head = ownProps(node);
  const id = hiddenId(node);
  if (id) head.id = id;
  return head;
}
export function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  for (const item of Object.values(value)) deepFreeze(item);
  return Object.freeze(value);
}
export function adopt(node: NodeJSON): NodeJSON {
  if (keptContent(node)) return node;
  if (isText(node) || !isContainer(node)) return adoptOver(node);
  const children = node.children as NodeJSON[];
  const own = children.map(adopt);
  return own.some((child, i) => child !== children[i])
    ? element(node, treeOf(own))
    : adoptOver(node);
}
/** Takes a node whose children were taken before. A bare one has nothing else to freeze. */
export function adoptOver(node: NodeJSON, isBare?: boolean): NodeJSON {
  if (!isBare) {
    for (const key in node) if (key !== 'children') deepFreeze(node[key]);
  }
  if (isText(node)) return ownText(node);
  const { children } = node;
  if (children && weigh(children, LIGHT + 1) > LIGHT) {
    return element(node, treeOf(children));
  }
  Object.freeze(children);
  return Object.freeze(node);
}
