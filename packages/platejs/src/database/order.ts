export type Side = (a: number, b: number) => number;
/** What orders cost, in slots. */
export interface OrderWork {
  /** Written into a new list. */
  copied: number;
  /** Looked at, one by one. */
  scanned: number;
}
/** Slots in an order that never changes, so a snapshot can keep it. */
export interface Order {
  readonly length: number;
  /** All slots, for a loop over them. */
  readonly parts: readonly Uint32Array[];
  slice(from?: number, to?: number): Uint32Array;
  /** The place of a slot that is in here. `compare` has to be the one of this order, with the values of then. */
  placeOf(slot: number, compare: Side): number;
  /** Leaves out what is at `places` and puts `slots` in. The same order when that changes nothing. */
  patch(
    places: readonly number[],
    slots: readonly number[],
    compare: Side
  ): Order;
}

/** One list. A patch copies it once, in runs, however many slots move. */
class FlatOrder implements Order {
  readonly parts: readonly Uint32Array[];
  readonly #slots: Uint32Array;
  readonly #work: OrderWork;
  constructor(slots: Uint32Array, work: OrderWork) {
    this.#slots = slots;
    this.#work = work;
    this.parts = [slots];
  }
  get length(): number {
    return this.#slots.length;
  }
  slice(from?: number, to?: number): Uint32Array {
    return this.#slots.subarray(from, to);
  }
  /** The first place that is not before `slot`. It looks past the places in `gone`, whose values are other ones by now. */
  #find(slot: number, compare: Side, gone?: ReadonlySet<number>): number {
    const slots = this.#slots;
    let [low, high] = [0, slots.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      let at = middle;
      while (at < high && gone?.has(at)) at += 1;
      this.#work.scanned += at - middle + 1;
      if (at < high && compare(slots[at], slot) < 0) low = at + 1;
      else high = middle;
    }
    return low;
  }
  placeOf(slot: number, compare: Side): number {
    return this.#find(slot, compare);
  }
  patch(
    places: readonly number[],
    slots: readonly number[],
    compare: Side
  ): Order {
    const old = this.#slots;
    const out = Uint32Array.from(places).sort();
    const gone = new Set(places);
    const into = [...slots].sort(compare);
    const spots = into.map((slot) => this.#find(slot, compare, gone));
    let before = 0;
    const isSame =
      out.length === into.length &&
      into.every((slot, at) => {
        const [place, spot] = [out[at], spots[at]];
        while (before < out.length && out[before] < spot) {
          before += 1;
        }
        return old[place] === slot && spot - before === place - at;
      });
    if (isSame) return this;
    const next = new Uint32Array(old.length - out.length + into.length);
    let [from, to, left] = [0, 0, 0];
    const copy = (end: number) => {
      if (end - from > 32) next.set(old.subarray(from, end), to);
      else {
        for (let at = from; at < end; at += 1) {
          next[to + at - from] = old[at];
        }
      }
      to += end - from;
    };
    const copyTo = (end: number) => {
      for (; left < out.length && out[left] < end; left += 1) {
        copy(out[left]);
        from = out[left] + 1;
      }
      copy(end);
      from = end;
    };
    for (const [at, slot] of into.entries()) {
      copyTo(spots[at]);
      next[to] = slot;
      to += 1;
    }
    copyTo(old.length);
    this.#work.copied += next.length;
    return new FlatOrder(next, this.#work);
  }
}
/** Takes slots that are in their order already. */
export const orderOf = (slots: Uint32Array, work: OrderWork): Order =>
  new FlatOrder(slots, work);
