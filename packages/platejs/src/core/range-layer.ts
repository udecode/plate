// Ranges that stay with their text. An anchor names the text it covers, and so does each block, so the ranges in a block
// are where the names meet. Nothing has to follow the edits of a document, whoever makes them.
import { type NameRun, type Origin, readAnchor } from '../kernel/model/anchor';
import { ends, span, widthOf } from './read';
import type { Anchor, Doc, EditorState, NodeKey, Span } from './types';

/** All ranges with one anchor, so what a thousand of them name is there once. */
interface Cover<T> {
  /** Undefined once its last range is gone. It can be large, and a lane keeps the cover until somebody searches there. */
  anchor: Anchor | undefined;
  readonly home: Home<T>;
  /** By writer. */
  readonly lanes: Map<string, Lane<T>>;
  readonly values: Map<string, T>;
}
/** Characters in a row that one or more anchors name. */
interface Held<T> {
  readonly at: number;
  readonly end: number;
  covers: Array<Cover<T>>;
}
/** What anchors of one origin name in one root. */
interface Home<T> {
  readonly name: string;
  readonly origin: Origin;
  readonly root: string | undefined;
  /** By writer. */
  readonly lanes: Map<string, Lane<T>>;
  /** Anchors without text, which name no characters. */
  readonly points: Set<Cover<T>>;
  /** How many anchors there are. A home without any is gone at once. */
  size: number;
}
/** A part of a range in a block, from the start of the content of that. */
export interface RangeHit<T> {
  readonly id: string;
  readonly value: T;
  readonly from: number;
  readonly to: number;
}
/** What changed: some blocks, or too many to name. */
export type Touched = ReadonlySet<NodeKey> | null;

/** From this many blocks on, a change is about all of them. */
const MANY = 64;

/** The first index in an order from which on something holds. */
function firstOf(size: number, test: (i: number) => boolean) {
  let low = 0;
  let high = size;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The runs of one writer in order, as a tree: the middle of a part of the list is over the halves of it. */
class Lane<T> {
  /** How many anchors have a run here. */
  size = 0;
  #list: Array<Held<T>> = [];
  /** The furthest end in the part of the list that has its middle here, so a search skips parts that end too early. */
  #reach: number[] = [];
  #added: Array<Held<T>> = [];
  #hasGone = false;
  add(at: number, end: number, cover: Cover<T>) {
    // Anchors that were made late name the same runs. The list is sorted at each doubling, to find them.
    if (this.#added.length > this.#list.length) this.#settle();
    const i = firstOf(
      this.#list.length,
      (n) => order(this.#list[n], { at, end }) >= 0
    );
    const known = this.#list[i];
    if (known?.at === at && known.end === end) known.covers.push(cover);
    else this.#added.push({ at, end, covers: [cover] });
  }
  drop() {
    this.size -= 1;
    this.#hasGone = true;
  }
  /** Calls `take` for each run that has a name in common with some. */
  over(from: number, to: number, take: (run: Held<T>) => void) {
    this.#settle();
    const list = this.#list;
    const visit = (low: number, high: number) => {
      if (low >= high) return;
      const middle = (low + high) >> 1;
      if (this.#reach[middle] <= from) return;
      visit(low, middle);
      const run = list[middle];
      if (run.at >= to) return;
      if (run.end > from) take(run);
      visit(middle + 1, high);
    };
    visit(0, list.length);
  }
  #settle() {
    if (!this.#added.length && !this.#hasGone) return;
    let all = this.#list;
    if (this.#hasGone) {
      all = [...all, ...this.#added].filter((run) => {
        run.covers = run.covers.filter(({ values }) => values.size);
        return run.covers.length;
      });
    } else all = all.concat(this.#added);
    this.#hasGone = false;
    this.#added = [];
    this.#list = [];
    for (const run of all.sort(order)) {
      const last = this.#list.at(-1);
      if (last && !order(last, run)) last.covers.push(...run.covers);
      else this.#list.push(run);
    }
    const reach: number[] = new Array(this.#list.length);
    const measure = (low: number, high: number): number => {
      if (low >= high) return 0;
      const middle = (low + high) >> 1;
      return (reach[middle] = Math.max(
        measure(low, middle),
        this.#list[middle].end,
        measure(middle + 1, high)
      ));
    };
    measure(0, reach.length);
    this.#reach = reach;
  }
}
const order = (a: Readonly<{ at: number; end: number }>, b: typeof a) =>
  a.at - b.at || a.end - b.end;

/** Anchor-backed range store that tracks edits automatically and resolves hits per block. */
export class RangeLayer<T> {
  readonly #host: Readonly<{ state: EditorState }>;
  readonly #items = new Map<string, Cover<T>>();
  /** By what the anchor says. Two roots can have places that say the same. */
  readonly #covers = new Map<string, ReadonlyArray<Cover<T>>>();
  readonly #homes = new Map<string, Home<T>>();
  readonly #listeners = new Set<(blocks: Touched) => void>();
  /** The homes that a document knows the names of, by root. */
  #known:
    | Readonly<{
        doc: Doc;
        of: Map<string | undefined, ReadonlyArray<Home<T>>>;
      }>
    | undefined;
  /** Where the anchors without text are in a document, in order. */
  #places:
    | Readonly<{
        doc: Doc;
        of: Map<Home<T>, ReadonlyArray<readonly [pos: number, Cover<T>]>>;
      }>
    | undefined;
  #touched: Set<NodeKey> | null = new Set();
  #changes = 0;
  #depth = 0;
  constructor(host: Readonly<{ state: EditorState }>) {
    this.#host = host;
  }
  get size() {
    return this.#items.size;
  }
  get(id: string) {
    const { anchor, values } = this.#items.get(id) ?? {};
    return anchor && values && { anchor, value: values.get(id) as T };
  }
  set(id: string, place: Span | Anchor, value: T) {
    const anchor =
      'encoded' in place ? place : this.#host.state.doc.anchor(place);
    this.batch(() => {
      const cover =
        this.#covers
          .get(anchor.encoded)
          ?.find(
            ({ anchor: own }) =>
              own?.root === anchor.root && own?.epoch === anchor.epoch
          ) ?? this.#read(anchor);
      if (this.#items.get(id) !== cover) this.delete(id);
      cover.values.set(id, value);
      this.#items.set(id, cover);
      this.#touch(anchor);
    });
  }
  delete(id: string) {
    const cover = this.#items.get(id);
    if (!cover?.anchor) return false;
    const { anchor, home, lanes, values } = cover;
    this.batch(() => {
      this.#items.delete(id);
      values.delete(id);
      if (!values.size) {
        const { encoded } = anchor;
        const rest = this.#covers.get(encoded)?.filter((c) => c !== cover);
        if (rest?.length) this.#covers.set(encoded, rest);
        else this.#covers.delete(encoded);
        cover.anchor = undefined;
        if (home.points.delete(cover)) this.#places = undefined;
        for (const [writer, lane] of lanes) {
          lane.drop();
          if (!lane.size) home.lanes.delete(writer);
        }
        home.size -= 1;
        if (!home.size) {
          this.#homes.delete(home.name);
          this.#known = undefined;
        }
      }
      this.#touch(anchor);
    });
    return true;
  }
  /** Makes several changes and tells of them once. */
  batch(run: () => void) {
    this.#depth += 1;
    try {
      run();
    } finally {
      this.#depth -= 1;
      if (!this.#depth && this.#changes) {
        const touched = this.#touched;
        this.#touched = new Set();
        this.#changes = 0;
        for (const listener of this.#listeners) listener(touched);
      }
    }
  }
  /** The parts of ranges in a block, in order. Text that somebody typed into a range is not a part of it. */
  in(key: NodeKey, state = this.#host.state): ReadonlyArray<RangeHit<T>> {
    const { doc } = state;
    const node = this.#items.size && doc.node(key);
    if (!node) return [];
    const { pos, root } = node.at;
    const homes = this.#homesIn(doc, root);
    if (!homes.length) return [];
    const start = pos + 1;
    const size = widthOf(state, node.value) - 2;
    const found = new Map<Cover<T>, Array<[from: number, to: number]>>();
    const add = (cover: Cover<T>, from: number, to: number) => {
      const parts = found.get(cover);
      if (parts) parts.push([from, to]);
      else found.set(cover, [[from, to]]);
    };
    if (size > 0 && homes.some(({ lanes }) => lanes.size)) {
      for (const [base, [writer, at, length]] of namesIn(
        doc,
        span(start, start + size, root)
      )) {
        for (const { lanes } of homes) {
          lanes.get(writer)?.over(at, at + length, (run) => {
            const from = base + Math.max(run.at - at, 0);
            const to = base + Math.min(run.end - at, length);
            for (const cover of run.covers) add(cover, from, to);
          });
        }
      }
    }
    for (const home of homes) {
      const places = this.#placesOf(home, doc);
      for (
        let i = firstOf(places.length, (n) => (places[n]?.[0] ?? 0) >= start);
        i < places.length;
        i += 1
      ) {
        const [at, cover] = places[i];
        if (at > start + size) break;
        add(cover, at - start, at - start);
      }
    }
    const hits: Array<RangeHit<T>> = [];
    for (const [{ values }, parts] of found) {
      const joined: Array<[from: number, to: number]> = [];
      for (const part of parts.sort(([a], [b]) => a - b)) {
        const last = joined.at(-1);
        if (last?.[1] === part[0]) last[1] = part[1];
        else joined.push(part);
      }
      for (const [id, value] of values) {
        for (const [from, to] of joined) hits.push({ id, value, from, to });
      }
    }
    return hits.sort((a, b) => a.from - b.from || b.to - a.to);
  }
  /** Hears which blocks to draw again. */
  subscribe(listener: (blocks: Touched) => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  #read(anchor: Anchor): Cover<T> {
    const { origin, runs } = readAnchor(anchor);
    const { encoded, root } = anchor;
    const name = JSON.stringify([root, origin.epoch, origin.room]);
    let home = this.#homes.get(name);
    if (!home) {
      home = {
        name,
        origin,
        root,
        lanes: new Map(),
        points: new Set(),
        size: 0,
      };
      this.#homes.set(name, home);
      this.#known = undefined;
    }
    home.size += 1;
    const cover: Cover<T> = {
      anchor,
      home,
      lanes: new Map(),
      values: new Map(),
    };
    this.#covers.set(encoded, [...(this.#covers.get(encoded) ?? []), cover]);
    if (!runs.length) {
      home.points.add(cover);
      this.#places = undefined;
    }
    for (const [writer, at, size] of runs) {
      const lane = home.lanes.get(writer) ?? new Lane<T>();
      home.lanes.set(writer, lane);
      if (!cover.lanes.has(writer)) lane.size += 1;
      cover.lanes.set(writer, lane);
      lane.add(at, at + size, cover);
    }
    return cover;
  }
  /**
   * An anchor from another document can have the same names for other text. One from before a room was joined counts from
   * then on.
   */
  #homesIn(doc: Doc, root: string | undefined) {
    if (this.#known?.doc !== doc) this.#known = { doc, of: new Map() };
    const known =
      this.#known.of.get(root) ??
      [...this.#homes.values()].filter(
        (home) => home.root === root && doc.holds(home.origin)
      );
    this.#known.of.set(root, known);
    return known;
  }
  /** One search per anchor and document, since what an anchor stands beside can go, come back or change its side. */
  #placesOf(home: Home<T>, doc: Doc) {
    if (this.#places?.doc !== doc) this.#places = { doc, of: new Map() };
    const known = this.#places.of.get(home);
    if (known) return known;
    const places = [...home.points]
      .flatMap((cover) =>
        (cover.anchor ? doc.locate(cover.anchor).pieces : []).map(
          ({ anchor }) => [anchor.pos, cover] as const
        )
      )
      .sort(([a], [b]) => a - b);
    this.#places.of.set(home, places);
    return places;
  }
  #touch(anchor: Anchor) {
    this.#changes += 1;
    if (this.#changes > MANY) this.#touched = null;
    const { doc } = this.#host.state;
    if (!this.#touched || !this.#listeners.size) return;
    for (const { anchor: from, focus: to } of doc.locate(anchor).pieces) {
      // A caret has the block around it.
      for (const { key } of doc.resolve(from)) this.#touched.add(key);
      if (from.pos === to.pos) continue;
      for (const [key, , { children }] of doc.nodes({
        anchor: from,
        focus: to,
      })) {
        if (!children) continue;
        this.#touched.add(key);
        if (this.#touched.size > MANY) {
          this.#touched = null;
          return;
        }
      }
    }
  }
}

/** The names in the content of a block, each with its place from the start of that. */
function* namesIn(
  doc: Doc,
  block: Span
): Iterable<readonly [base: number, run: NameRun]> {
  const own = doc.anchor(block);
  const { runs } = readAnchor(own);
  const { from, to } = ends(block);
  let base = 0;
  if (runs.reduce((sum, run) => sum + run[2], 0) === to - from) {
    for (const run of runs) {
      yield [base, run];
      base += run[2];
    }
    return;
  }
  // A repair added something without a name, so the names go to the places around that.
  const places = doc.locate(own).pieces.map((piece) => ends(piece));
  let next = 0;
  for (const [writer, first, size] of runs) {
    for (let done = 0; done < size;) {
      const place = places[next];
      if (!place) return;
      const part = Math.min(size - done, place.to - place.from - base);
      yield [place.from - from + base, [writer, first + done, part]];
      done += part;
      base += part;
      if (base === place.to - place.from) {
        next += 1;
        base = 0;
      }
    }
  }
}
