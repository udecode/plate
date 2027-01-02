import { firstNot } from '../../model/types';
import { must } from './loom-helpers';
import { type Placed, work } from './tree';

const FANOUT = 32;

/** A page does not change once it is made, so maps and stores can share it. */
export interface Page<V> extends Placed {
  readonly height: number;
  readonly keys: readonly number[];
  readonly items: ReadonlyArray<V | Page<V>>;
  readonly ends: readonly number[];
}
export type Setting<V> = readonly [key: number, value: V | undefined];
export interface Entry<V> {
  readonly key: number;
  readonly value: V;
  readonly start: number;
}
/** Index of the last key that is not above `key`, or -1. */
export const lastUpTo = (keys: readonly number[], key: number): number =>
  firstNot(keys.length, (at) => must(keys[at]) <= key) - 1;
function inOrder<V>(
  settings: ReadonlyArray<Setting<V>>
): ReadonlyArray<Setting<V>> {
  for (let i = 1; i < settings.length; i += 1) {
    if (must(settings[i])[0] < must(settings[i - 1])[0]) {
      return [...settings].sort((a, b) => a[0] - b[0]);
    }
  }
  return settings;
}
const totalOf = (page: Page<unknown>): number => page.ends.at(-1) ?? 0;
const countOf = ({ height, items }: Page<unknown>): number =>
  height
    ? items.reduce<number>(
        (sum, item) => sum + countOf(item as Page<unknown>),
        0
      )
    : items.length;
export class Sorted<V> {
  #root: Page<V>;
  #count = 0;
  readonly #weigh: (value: V) => number;
  constructor(weigh: (value: V) => number) {
    this.#weigh = weigh;
    this.#root = this.#page(0, [], []);
  }
  #page(
    height: number,
    keys: readonly number[],
    items: ReadonlyArray<V | Page<V>>
  ): Page<V> {
    return Sorted.page(this.#weigh, height, keys, items);
  }
  /** A map from pages that were read back. */
  static load<V>(weigh: (value: V) => number, top: Page<V> | null): Sorted<V> {
    const all = new Sorted<V>(weigh);
    if (top) {
      all.#root = top;
      all.#count = countOf(top);
    }
    return all;
  }
  /** One page as a store holds it. */
  static page<V>(
    weigh: (value: V) => number,
    height: number,
    keys: readonly number[],
    items: ReadonlyArray<V | Page<V>>
  ): Page<V> {
    let total = 0;
    const ends = items.map(
      (item) => (total += height ? totalOf(item as Page<V>) : weigh(item as V))
    );
    return { height, keys, items, ends, place: null };
  }
  /** The pages, for a store that holds each of them once. */
  get top(): Page<V> {
    return this.#root;
  }
  get size(): number {
    return this.#count;
  }
  get weight(): number {
    return totalOf(this.#root);
  }
  fork(): Sorted<V> {
    const copy = new Sorted<V>(this.#weigh);
    copy.#root = this.#root;
    copy.#count = this.#count;
    return copy;
  }
  /** Goes down from the top, in each page to the item that `pick` names. */
  #down(pick: (page: Page<V>, start: number) => number): Entry<V> | null {
    let page = this.#root;
    let start = 0;
    for (;;) {
      work.pages += 1;
      const i = pick(page, start);
      if (i < 0) return null;
      if (i) start += must(page.ends[i - 1]);
      const item = must(page.items[i]);
      if (page.height === 0) {
        return { key: must(page.keys[i]), value: item as V, start };
      }
      page = item as Page<V>;
    }
  }
  floor(key: number): Entry<V> | null {
    return this.#down(({ keys }) => lastUpTo(keys, key));
  }
  get(key: number): V | undefined {
    const found = this.floor(key);
    return found?.key === key ? found.value : undefined;
  }
  below(key: number): Entry<V> | null {
    return this.#down(({ keys }) => {
      const i = lastUpTo(keys, key);
      return keys[i] === key ? i - 1 : i;
    });
  }
  above(key: number): Entry<V> | null {
    for (const entry of this.from(key)) if (entry.key > key) return entry;
    return null;
  }
  first(): Entry<V> | null {
    return this.above(-Infinity);
  }
  last(): Entry<V> | null {
    return this.below(Infinity);
  }
  at(offset: number): Entry<V> | null {
    if (offset >= this.weight) return null;
    return this.#down(({ ends }, start) => lastUpTo(ends, offset - start) + 1);
  }
  *from(key = -Infinity): Generator<Entry<V>> {
    const path: Array<{ page: Page<V>; next: number; start: number }> = [];
    const enter = (page: Page<V>, start: number) => {
      work.pages += 1;
      path.push({ page, next: Math.max(lastUpTo(page.keys, key), 0), start });
    };
    enter(this.#root, 0);
    for (let last = path.at(-1); last; last = path.at(-1)) {
      const { page, start } = last;
      const i = last.next;
      last.next += 1;
      if (i >= page.items.length) {
        path.pop();
        continue;
      }
      const item = must(page.items[i]);
      const before = start + (i ? must(page.ends[i - 1]) : 0);
      if (page.height > 0) enter(item as Page<V>, before);
      else if (must(page.keys[i]) >= key) {
        yield { key: must(page.keys[i]), value: item as V, start: before };
      }
    }
  }
  set(key: number, value: V | undefined): void {
    this.setAll([[key, value]]);
  }
  delete(key: number): void {
    this.set(key, undefined);
  }
  /** Puts entries in, and takes out those without a value. */
  setAll(settings: ReadonlyArray<Setting<V>>): void {
    if (!settings.length) return;
    const entries = inOrder(settings);
    let level = this.#merged(this.#root, entries, 0, entries.length);
    while (level.length > 1) {
      const keys = level.map((page) => must(page.keys[0]));
      level = this.#paged(must(level[0]).height + 1, keys, level);
    }
    // A page that holds one other page says nothing.
    let [top] = level;
    while (top?.height && top.items.length < 2) top = top.items[0] as Page<V>;
    this.#root = top ?? this.#page(0, [], []);
  }
  #merged(
    page: Page<V>,
    entries: ReadonlyArray<Setting<V>>,
    from: number,
    to: number
  ): Array<Page<V>> {
    work.pages += 1;
    work.copies += 1;
    const keys: number[] = [];
    const items: Array<V | Page<V>> = [];
    const add = (key: number, item: V | Page<V> | undefined) => {
      if (item === undefined) return;
      keys.push(key);
      items.push(item);
    };
    let next = from;
    for (let i = 0; i < page.keys.length; i += 1) {
      const key = must(page.keys[i]);
      const item = must(page.items[i]);
      if (page.height === 0) {
        while (next < to && must(entries[next])[0] < key) {
          add(...must(entries[next]));
          next += 1;
        }
        if (next < to && must(entries[next])[0] === key) {
          add(...must(entries[next]));
          next += 1;
        } else add(key, item);
        continue;
      }
      const first = next;
      const end = page.keys[i + 1] ?? Infinity;
      while (next < to && must(entries[next])[0] < end) next += 1;
      if (first === next) add(key, item);
      else {
        for (const part of this.#merged(
          item as Page<V>,
          entries,
          first,
          next
        )) {
          add(must(part.keys[0]), part);
        }
      }
    }
    if (page.height === 0) {
      while (next < to) {
        add(...must(entries[next]));
        next += 1;
      }
      this.#count += keys.length - page.keys.length;
    }
    return this.#paged(page.height, keys, items);
  }
  #paged(
    height: number,
    keys: readonly number[],
    items: ReadonlyArray<V | Page<V>>
  ): Array<Page<V>> {
    const count = Math.ceil(items.length / FANOUT);
    const at = (i: number) => Math.floor((i * items.length) / count);
    return Array.from({ length: count }, (_, i) => {
      const [from, to] = [at(i), at(i + 1)];
      return this.#page(height, keys.slice(from, to), items.slice(from, to));
    });
  }
}
