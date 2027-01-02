import { must } from './loom-helpers';
import { Sorted } from './sorted';

const ZERO = () => 0;

export class Rows<T> {
  readonly #all: T[];
  declare readonly length: number;
  private constructor(all: T[], length: number) {
    this.#all = all;
    this.length = length;
  }
  static of<T>(items: Iterable<T> = []): Rows<T> {
    const all = [...items];
    return new Rows(all, all.length);
  }
  at(index: number): T | undefined {
    const i = index < 0 ? this.length + index : index;
    return i < this.length ? this.#all[i] : undefined;
  }
  with(item: T): Rows<T> {
    const { length } = this;
    const all = this.#all;
    const own = all.length === length ? all : all.slice(0, length);
    own.push(item);
    return new Rows(own, length + 1);
  }
  findLast(test: (item: T) => boolean): T | undefined {
    for (let i = this.length - 1; i >= 0; i -= 1) {
      if (test(must(this.#all[i]))) return this.#all[i];
    }
    return undefined;
  }
  tail(test: (item: T) => boolean): T[] {
    let from = this.length;
    while (from && test(must(this.#all[from - 1]))) from -= 1;
    return this.#all.slice(from, this.length);
  }
  toArray(): T[] {
    return this.#all.slice(0, this.length);
  }
  [Symbol.iterator](): Iterator<T> {
    return this.toArray()[Symbol.iterator]();
  }
}
export class Names<V> {
  readonly #byHash: Sorted<ReadonlyArray<readonly [string, V]>>;
  private constructor(byHash: Sorted<ReadonlyArray<readonly [string, V]>>) {
    this.#byHash = byHash;
  }
  static empty<V>(): Names<V> {
    return new Names(new Sorted(ZERO));
  }
  static load<V>(
    byHash: Sorted<ReadonlyArray<readonly [string, V]>>
  ): Names<V> {
    return new Names(byHash);
  }
  get pages(): Sorted<ReadonlyArray<readonly [string, V]>> {
    return this.#byHash;
  }
  get(key: string): V | undefined {
    return this.#byHash.get(hashOf(key))?.find(([name]) => name === key)?.[1];
  }
  *all(): Generator<readonly [string, V]> {
    for (const { value } of this.#byHash.from()) yield* value;
  }
  with(key: string, value: V): Names<V> {
    const next = this.#byHash.fork();
    const hash = hashOf(key);
    const others = next.get(hash)?.filter(([name]) => name !== key) ?? [];
    next.set(hash, [...others, [key, value]]);
    return new Names(next);
  }
  without(key: string): Names<V> {
    const hash = hashOf(key);
    const others = this.#byHash.get(hash)?.filter(([name]) => name !== key);
    if (!others) return this;
    const next = this.#byHash.fork();
    if (others.length) next.set(hash, others);
    else next.delete(hash);
    return new Names(next);
  }
}
/** A proposal's protocol id starts with the operation that created it. The label belongs to the application. */
export const labelOf = (id: string) => id.slice(id.indexOf('#') + 1);
export class Roster<V extends { readonly id: string }> {
  readonly #numbers: Names<number>;
  readonly #items: Sorted<V>;
  private constructor(numbers: Names<number>, items: Sorted<V>) {
    this.#numbers = numbers;
    this.#items = items;
  }
  static of<V extends { readonly id: string }>(
    items: readonly V[] = []
  ): Roster<V> {
    const none = new Roster<V>(Names.empty(), new Sorted(ZERO));
    let next = 0;
    return none.with(
      items.map(({ id }) => id),
      () => {
        const cur = next;
        next += 1;
        return must(items[cur]);
      }
    );
  }
  get(id: string): V | undefined {
    const number = this.#numbers.get(id);
    return number === undefined ? undefined : this.#items.get(number);
  }
  named(label: string): V | undefined {
    return this.get(`#${label}`);
  }
  name(id: string): Roster<V> {
    const number = must(this.#numbers.get(id));
    return new Roster(
      this.#numbers.with(`#${labelOf(id)}`, number),
      this.#items
    );
  }
  with(
    ids: Iterable<string>,
    change: (old: V | undefined, id: string) => V
  ): Roster<V> {
    let numbers = this.#numbers;
    const items = this.#items.fork();
    const all = new Map<number, V>();
    let next = items.size;
    for (const id of ids) {
      const known = numbers.get(id);
      let number: number;
      if (known === undefined) {
        number = next;
        next += 1;
        numbers = numbers.with(id, number).with(`#${labelOf(id)}`, number);
      } else {
        number = known;
      }
      all.set(number, change(all.get(number) ?? items.get(number), id));
    }
    items.setAll([...all]);
    return new Roster(numbers, items);
  }
  *[Symbol.iterator](): Generator<V> {
    for (const { value } of this.#items.from()) yield value;
  }
}
export function hashOf(text: string): number {
  let [low, high] = [0x9e_37_79_b9, 0x41_c6_ce_57];
  for (let i = 0; i < text.length; i += 1) {
    low = Math.imul(low ^ text.charCodeAt(i), 0x85_eb_ca_77);
    high = Math.imul(high ^ low ^ (low >>> 13), 0xc2_b2_ae_3d);
  }
  return (low >>> 0) * 0x10_00_00 + ((high ^ (high >>> 15)) >>> 12);
}
