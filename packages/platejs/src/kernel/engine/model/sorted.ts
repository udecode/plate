import { must } from './loom-helpers';
import { type Placed, work } from './tree';

const FANOUT = 32;

export interface Page<V> extends Placed {
  owner: object;
  readonly height: number;
  readonly keys: number[];
  readonly items: Array<V | Page<V>>;
  readonly ends: number[];
}
export type Setting<V> = readonly [key: number, value: V | undefined];
export interface Entry<V> {
  readonly key: number;
  readonly value: V;
  readonly start: number;
}
/** Index of the last key that is not above `key`, or -1. */
export function lastUpTo(keys: readonly number[], key: number): number {
  let low = 0;
  let high = keys.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (must(keys[mid]) <= key) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}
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
export class Sorted<V> {
  #owner: object = {};
  #root: Page<V> = this.#page(0);
  #count = 0;
  readonly #weigh: (value: V) => number;
  constructor(weigh: (value: V) => number) {
    this.#weigh = weigh;
  }
  #page(height: number): Page<V> {
    const owner = this.#owner;
    return { owner, height, keys: [], items: [], ends: [], place: null };
  }
  /** A map from pages that were read back. */
  static load<V>(weigh: (value: V) => number, top: Page<V> | null): Sorted<V> {
    const all = new Sorted<V>(weigh);
    if (!top) return all;
    const count = (page: Page<V>): number =>
      page.height
        ? page.items.reduce<number>(
            (sum, item) => sum + count(item as Page<V>),
            0
          )
        : page.items.length;
    all.#root = top;
    all.#count = count(top);
    return all;
  }
  /** One page as a store holds it. */
  static page<V>(
    weigh: (value: V) => number,
    height: number,
    keys: number[],
    items: Array<V | Page<V>>
  ): Page<V> {
    let total = 0;
    const ends = items.map(
      (item) => (total += height ? totalOf(item as Page<V>) : weigh(item as V))
    );
    return { owner: {}, height, keys, items, ends, place: null };
  }
  /** The pages, for a store that holds each of them once. They do not change afterwards. */
  get top(): Page<V> {
    this.#owner = {};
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
    this.#owner = {};
    return copy;
  }
  floor(key: number): Entry<V> | null {
    let page = this.#root;
    let start = 0;
    for (;;) {
      work.pages += 1;
      const i = lastUpTo(page.keys, key);
      if (i < 0) return null;
      if (i) start += must(page.ends[i - 1]);
      const item = must(page.items[i]);
      if (page.height === 0) {
        return { key: must(page.keys[i]), value: item as V, start };
      }
      page = item as Page<V>;
    }
  }
  get(key: number): V | undefined {
    const found = this.floor(key);
    return found?.key === key ? found.value : undefined;
  }
  below(key: number): Entry<V> | null {
    let page = this.#root;
    let start = 0;
    for (;;) {
      work.pages += 1;
      let i = lastUpTo(page.keys, key);
      if (i >= 0 && page.keys[i] === key) i -= 1;
      if (i < 0) return null;
      if (i) start += must(page.ends[i - 1]);
      const item = must(page.items[i]);
      if (page.height === 0) {
        return { key: must(page.keys[i]), value: item as V, start };
      }
      page = item as Page<V>;
    }
  }
  above(key: number): Entry<V> | null {
    const search = (page: Page<V>, start: number): Entry<V> | null => {
      work.pages += 1;
      const from = lastUpTo(page.keys, key);
      for (let i = Math.max(from, 0); i < page.items.length; i += 1) {
        const before = start + (i ? must(page.ends[i - 1]) : 0);
        const item = must(page.items[i]);
        if (page.height > 0) {
          const found = search(item as Page<V>, before);
          if (found) return found;
        } else if (must(page.keys[i]) > key) {
          return { key: must(page.keys[i]), value: item as V, start: before };
        }
      }
      return null;
    };
    return search(this.#root, 0);
  }
  first(): Entry<V> | null {
    return this.above(-Infinity);
  }
  last(): Entry<V> | null {
    return this.below(Infinity);
  }
  at(offset: number): Entry<V> | null {
    if (offset >= this.weight) return null;
    let page = this.#root;
    let start = 0;
    for (;;) {
      work.pages += 1;
      const i = lastUpTo(page.ends, offset - start) + 1;
      if (i) start += must(page.ends[i - 1]);
      const item = must(page.items[i]);
      if (page.height === 0) {
        return { key: must(page.keys[i]), value: item as V, start };
      }
      page = item as Page<V>;
    }
  }
  *from(key = -Infinity): Generator<Entry<V>> {
    this.#owner = {};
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
  set(key: number, value: V): void {
    this.#root = this.#owned(this.#root);
    const split = this.#put(this.#root, key, value);
    if (!split) return;
    const root = this.#page(this.#root.height + 1);
    for (const child of [this.#root, split]) {
      root.keys.push(must(child.keys[0]));
      root.items.push(child);
    }
    this.#root = this.#weighed(root, 0);
  }
  setAll(settings: ReadonlyArray<Setting<V>>): void {
    if (!settings.length) return;
    const entries = inOrder(settings);
    let level = this.#merged(this.#root, entries, 0, entries.length);
    while (level.length > 1) {
      const keys = level.map((page) => must(page.keys[0]));
      level = this.#paged(must(level[0]).height + 1, keys, level);
    }
    this.#root = level[0] ?? this.#page(0);
    while (this.#root.height > 0 && this.#root.items.length === 1) {
      this.#root = this.#root.items[0] as Page<V>;
    }
  }
  delete(key: number): void {
    if (this.get(key) === undefined) return;
    this.#count -= 1;
    this.#root = this.#owned(this.#root);
    this.#drop(this.#root, key);
    while (this.#root.height > 0 && this.#root.items.length === 1) {
      this.#root = this.#root.items[0] as Page<V>;
    }
    if (this.#root.height > 0 && !this.#root.items.length) {
      this.#root = this.#page(0);
    }
  }
  #owned(page: Page<V>): Page<V> {
    if (page.owner === this.#owner) return page;
    work.copies += 1;
    return {
      owner: this.#owner,
      place: null,
      height: page.height,
      keys: page.keys.slice(),
      items: page.items.slice(),
      ends: page.ends.slice(),
    };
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
      const own = { keys: keys.slice(from, to), items: items.slice(from, to) };
      return this.#weighed(Object.assign(this.#page(height), own), 0);
    });
  }
  #weighed(page: Page<V>, from: number): Page<V> {
    const { items, ends, height } = page;
    ends.length = items.length;
    let total = from ? must(ends[from - 1]) : 0;
    for (let i = from; i < items.length; i += 1) {
      const item = must(items[i]);
      total += height ? totalOf(item as Page<V>) : this.#weigh(item as V);
      ends[i] = total;
    }
    return page;
  }
  #put(page: Page<V>, key: number, value: V): Page<V> | null {
    const { keys, items } = page;
    let i = lastUpTo(keys, key);
    if (page.height === 0) {
      if (i >= 0 && keys[i] === key) items[i] = value;
      else {
        this.#count += 1;
        i += 1;
        keys.splice(i, 0, key);
        items.splice(i, 0, value);
      }
    } else {
      i = Math.max(i, 0);
      const child = this.#owned(items[i] as Page<V>);
      items[i] = child;
      const split = this.#put(child, key, value);
      keys[i] = must(child.keys[0]);
      if (split) {
        keys.splice(i + 1, 0, must(split.keys[0]));
        items.splice(i + 1, 0, split);
      }
    }
    if (items.length <= FANOUT) {
      this.#weighed(page, i);
      return null;
    }
    const half = i === items.length - 1 ? FANOUT - 4 : FANOUT >> 1;
    const right = this.#page(page.height);
    right.keys.push(...keys.splice(half));
    right.items.push(...items.splice(half));
    this.#weighed(page, Math.min(i, half));
    return this.#weighed(right, 0);
  }
  #drop(page: Page<V>, key: number): void {
    const { keys, items } = page;
    const i = lastUpTo(keys, key);
    let empty = true;
    if (page.height > 0) {
      const child = this.#owned(items[i] as Page<V>);
      items[i] = child;
      this.#drop(child, key);
      empty = !child.items.length;
      if (!empty) keys[i] = must(child.keys[0]);
    }
    if (empty) {
      keys.splice(i, 1);
      items.splice(i, 1);
    }
    this.#weighed(page, i);
  }
}
