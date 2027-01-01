import {
  type Piece,
  type Pos,
  addPieces,
  piecesSize,
  slicePieces,
} from './doc';
import type { Attrs } from './edit';
import { mergeRanges } from './fit';
import { must } from './loom-helpers';
import type { Token, TokenRun } from './op';
import { type Entry, type Setting, Sorted } from './sorted';

export interface Bracket {
  readonly move: string;
  readonly side: 'home' | 'away';
  readonly end: boolean;
}
export interface Span {
  readonly writer: string;
  readonly at: number;
  readonly size: number;
  readonly shown: boolean;
  readonly gone: readonly string[];
  readonly kept: readonly string[];
  readonly writes: readonly string[];
  readonly hidden: readonly Piece[] | null;
  readonly forced: boolean;
  readonly refit: Attrs | null;
  readonly bracket: Bracket | null;
}
export const REPAIR = '~';
export const BRACKET = '[';
export const NONE: readonly string[] = Object.freeze([]);
/**
 * Claim on tokens whose own operation is off. It does not name that one, because the tokens do, so what several
 * operations inserted side by side stays one span.
 */
export const UNDONE = '+';
/**
 * Claims on hidden content from before a checkpoint: somebody deleted it, or its own operation was off. They name no
 * operation, so neighbors that went at different times become one span.
 */
export const SETTLED: readonly string[] = Object.freeze(['settled']);
export const WITHDRAWN: readonly string[] = Object.freeze([
  `${UNDONE}${SETTLED[0]}`,
]);
/** Thrown when two spans leave no number between them. The caller spaces the weave out and starts over. */
export class CrowdedError extends Error {
  declare readonly rank: number;
  constructor(rank: number) {
    super('No room between two spans');
    this.name = 'CrowdedError';
    this.rank = rank;
  }
}
/** Neighbors that get new ranks together, and the room that each of them has to get. */
const CROWD = 64;
const LEAST_GAP = 1 / 256;
/** Throws when ranks do not rise from `low` to `next`. */
function ordered(low: number, ranks: number[], next = Infinity): number[] {
  const all = [low, ...ranks, next];
  if (all.some((rank, i) => i > 0 && rank <= must(all[i - 1]))) {
    throw new CrowdedError(low);
  }
  return ranks;
}
/** How often each rank was the lower or the upper end of a gap that got something. */
interface Ends {
  readonly low: Map<number, number>;
  readonly high: Map<number, number>;
}
export const span = (init: SpanInit): Span => ({
  shown: true,
  gone: NONE,
  kept: NONE,
  writes: NONE,
  hidden: null,
  forced: false,
  refit: null,
  bracket: null,
  ...init,
});
/** A span as plain data. What is missing has its usual value. */
export type SpanInit = Pick<Span, 'writer' | 'at' | 'size'> & Partial<Span>;
export type Place = Entry<Span>;
/** A span whose name has a new rank, or none any more. */
type Renamed = readonly [span: Span, rank: number | undefined];
/** True for a span that a repair made, forced or refitted. */
const isOwed = ({ writer, forced, refit }: Span): boolean =>
  writer === REPAIR || forced || refit !== null;
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a === b || (a.length === b.length && a.every((item, i) => item === b[i]));
/** True when `b` continues `a` and nothing tells them apart. */
const continues = (a: Span, b: Span): boolean =>
  a.writer === b.writer &&
  a.at + a.size === b.at &&
  a.shown === b.shown &&
  !a.bracket &&
  !b.bracket &&
  !a.forced &&
  !b.forced &&
  !a.refit &&
  !b.refit &&
  a.writer !== REPAIR &&
  sameList(a.gone, b.gone) &&
  sameList(a.kept, b.kept) &&
  sameList(a.writes, b.writes);
export const nextTo = ({ spans }: Weave, key: number, step: -1 | 1) =>
  step < 0 ? spans.below(key) : spans.above(key);
export class Weave {
  /** Sorted by rank, a number that only orders spans within this copy. Weights are the tokens that show. */
  declare readonly spans: Sorted<Span>;
  readonly #names: Map<string, Sorted<number>>;
  declare readonly debts: Sorted<true>;
  declare readonly brackets: Sorted<true>;
  #repairs;
  private constructor(
    spans: Sorted<Span>,
    names: Map<string, Sorted<number>>,
    /** Ranks of spans that a repair made, forced or refitted. */
    debts: Sorted<true>,
    brackets: Sorted<true>,
    /** Next number for a repair. It only goes up, so a new repair never takes the name of one that just went away. */
    repairs = 0
  ) {
    this.spans = spans;
    this.#names = names;
    this.debts = debts;
    this.brackets = brackets;
    this.#repairs = repairs;
  }
  /** Only kept for an operation that would run out of ranks without it. */
  ends: Ends | null = null;
  /** Writers whose name list this copy already owns. */
  readonly #mine = new Set<string>();
  /** Told about each span that `split` divides, while an operation works on this copy. */
  onSplit: ((rank: number, next: number) => void) | null = null;
  static of(writer: string, at: number, size: number): Weave {
    const weave = new Weave(
      new Sorted((s) => (s.shown ? s.size : 0)),
      new Map(),
      new Sorted(() => 0),
      new Sorted(() => 0)
    );
    if (size) weave.put(0, span({ writer, at, size }));
    return weave;
  }
  /** Puts spans in this order. Neighbors that nothing tells apart join. */
  static from(list: readonly SpanInit[]): Weave {
    const weave = Weave.of('', 0, 0);
    list.forEach((init, i) => weave.put(i, span(init)));
    weave.join([...list.keys()], () => false);
    return weave;
  }
  /** The weave of a checkpoint, from spans that a store held. */
  static load(spans: Sorted<Span>): Weave {
    const names = new Map<string, Array<Setting<number>>>();
    const debts = new Sorted<true>(() => 0);
    let repairs = 0;
    for (const { key, value } of spans.from()) {
      if (isOwed(value)) debts.set(key, true);
      if (value.writer === REPAIR) {
        repairs = Math.max(repairs, value.at + value.size);
      }
      const list = names.get(value.writer) ?? [];
      if (!list.length) names.set(value.writer, list);
      list.push([value.at, key]);
    }
    const sorted = [...names].map(([writer, list]) => {
      const all = new Sorted<number>(() => 0);
      all.setAll(list);
      return [writer, all] as const;
    });
    return new Weave(
      spans,
      new Map(sorted),
      debts,
      new Sorted(() => 0),
      repairs
    );
  }
  /** A copy that can change without touching this one. */
  fork(): Weave {
    this.#mine.clear();
    const next = new Weave(
      this.spans.fork(),
      new Map(this.#names),
      this.debts.fork(),
      this.brackets.fork(),
      this.#repairs
    );
    next.ends = this.ends;
    return next;
  }
  /** What repairs made, forced or refitted. */
  owed(): TokenRun[] {
    return [...this.debts.from()].map(({ key }): TokenRun => {
      const { writer, at, size } = must(this.spans.get(key));
      return [writer, at, size];
    });
  }
  /** The same weave with new, evenly spaced ranks, ready for long chains. */
  spaced(): Weave {
    const next = Weave.of('', 0, 0);
    next.ends = { low: new Map(), high: new Map() };
    let rank = 0;
    for (const { value } of this.spans.from()) {
      next.put(rank, value);
      rank += 1;
    }
    return next;
  }
  /** The same weave with new ranks around one place. The rest keeps its ranks, so the size of a weave does not matter. */
  spacedAt(rank: number): Weave {
    const next = this.fork();
    next.ends = { low: new Map(), high: new Map() };
    const { spans } = next;
    let first = spans.floor(rank) ?? spans.first();
    for (let count = CROWD; first; count *= 2) {
      for (let i = 0; i < count / 2; i += 1) {
        first = spans.below(first.key) ?? first;
      }
      const places: Place[] = [];
      for (const place of spans.from(first.key)) {
        if (places.length === count) break;
        places.push(place);
      }
      const last = must(places.at(-1)).key;
      const low = spans.below(first.key)?.key ?? first.key - count;
      const high = spans.above(last)?.key ?? last + count;
      const gap = (high - low) / (places.length + 1);
      if (gap < LEAST_GAP && places.length < spans.size) continue;
      for (const { key } of places) next.remove(key);
      places.forEach(({ value }, i) => next.put(low + gap * (i + 1), value));
      break;
    }
    return next;
  }
  /** The span that was found last. Tokens that stand together are mostly looked up one after the other. */
  #last: Place | null = null;
  /** The span that holds a token. */
  find(writer: string, at: number): Place | null {
    const known = this.#last?.value;
    if (
      known?.writer === writer &&
      at >= known.at &&
      at < known.at + known.size
    ) {
      return this.#last;
    }
    const rank = this.#names.get(writer)?.floor(at)?.value;
    if (rank === undefined) return null;
    const place = must(this.spans.floor(rank));
    const { value } = place;
    if (at >= value.at + Math.max(value.size, 1)) return null;
    this.#last = place;
    return place;
  }
  /** Where a token is in the document, or the gap where it would return. */
  positionOf([writer, at]: Token): { pos: Pos; shown: boolean } | null {
    const place = this.find(writer, at);
    if (!place) return null;
    const { start, value } = place;
    return {
      pos: start + (value.shown ? at - value.at : 0),
      shown: value.shown,
    };
  }
  /** The token that shows just after `pos`. */
  tokenAt(pos: Pos): Token | null {
    const place = this.spans.at(pos);
    return place && [place.value.writer, place.value.at + pos - place.start];
  }
  /** Names of the tokens in a range of the document. Tokens of repairs are left out unless `all` is set. */
  runsIn(from: Pos, to: Pos, all = false): TokenRun[] {
    const out: TokenRun[] = [];
    let pos = from;
    while (pos < to) {
      const { value, start } = must(this.spans.at(pos));
      const end = Math.min(to, start + value.size);
      const last = out.at(-1);
      const at = value.at + pos - start;
      if (all || value.writer !== REPAIR) {
        if (last && last[0] === value.writer && last[1] + last[2] === at) {
          out[out.length - 1] = [last[0], last[1], last[2] + end - pos];
        } else out.push([value.writer, at, end - pos]);
      }
      pos = end;
    }
    return out;
  }
  /** Spans that hold tokens of a run, by name. */
  *within([writer, at, size]: TokenRun): Generator<Place> {
    const whole = this.find(writer, at);
    if (whole && at + size <= whole.value.at + whole.value.size) {
      yield whole;
      return;
    }
    const names = this.#names.get(writer);
    let name = names?.floor(at) ?? names?.above(at);
    for (; name && name.key < at + size; name = must(names).above(name.key)) {
      const place = must(this.spans.floor(name.value));
      if (place.value.at + place.value.size > at) yield place;
    }
  }
  /**
   * First and last token of each part between two tokens. A part ends where a move starts or ends whose other end lies
   * outside, and around each token in `without` that no move inside has brought. Only what `hasName` ends a part.
   */
  partsOf(
    first: Token,
    last: Token,
    hasName: (span: Span) => boolean,
    without: readonly Token[] = []
  ): Token[] {
    const [start, end] = [first, last].map(
      (token) => must(this.find(...token)).key
    );
    const inside: Place[] = [];
    const lone: number[] = [];
    const waiting: number[] = [];
    for (const place of this.spans.from(start)) {
      if (place.key > must(end)) break;
      inside.push(place);
      const { bracket } = place.value;
      if (bracket && !bracket.end) waiting.push(place.key);
      else if (bracket && waiting.pop() === undefined) lone.push(place.key);
    }
    const cuts = new Set([...lone, ...waiting]);
    const out: Token[] = [];
    let open = false;
    let depth = 0;
    for (const { key, value } of inside) {
      const { writer, at, size, bracket } = value;
      if (cuts.has(key)) open = false;
      else if (bracket) depth += bracket.end ? -1 : 1;
      if (bracket || !hasName(value)) continue;
      let from = key === start ? first[1] : at;
      const to = key === end ? last[1] : at + size - 1;
      const holes = without
        .flatMap(([name, hole]) =>
          !depth && name === writer && hole >= from && hole <= to ? [hole] : []
        )
        .sort((a, b) => a - b);
      for (const hole of [...holes, to + 1]) {
        if (from < hole) {
          const part = [writer, hole - 1] as const;
          if (open) out[out.length - 1] = part;
          else out.push([writer, from], part);
        }
        open = hole > to && from < hole;
        from = hole + 1;
      }
    }
    return out;
  }
  put(rank: number, value: Span): void {
    this.#last = null;
    this.spans.set(rank, value);
    this.#owe(rank, value);
    if (value.bracket) this.brackets.set(rank, true);
    const { writer, at, size } = value;
    if (writer === REPAIR) this.#repairs = Math.max(this.#repairs, at + size);
    if (this.#names.get(writer)?.get(at) !== rank) {
      this.#namesOf(writer).set(at, rank);
    }
  }
  remove(rank: number): void {
    const { writer, at } = must(this.spans.get(rank));
    this.#last = null;
    this.spans.delete(rank);
    this.debts.delete(rank);
    this.brackets.delete(rank);
    this.#namesOf(writer).delete(at);
  }
  /**
   * Free ranks after the span at `after`, or at the front when that is null. They take half of the free space. A chain
   * grows towards one end that stays the same, and then each step takes less than the one before, so thousands fit.
   */
  room(after: number | null, count: number): number[] {
    if (!count) return [];
    const next = (after === null ? this.spans.first() : this.spans.above(after))
      ?.key;
    const low = after ?? (next ?? 0) - 2 * count;
    const high = next ?? low + 2 * count;
    const lows = this.ends?.low.get(low) ?? 0;
    const highs = this.ends?.high.get(high) ?? 0;
    this.ends?.low.set(low, lows + 1);
    this.ends?.high.set(high, highs + 1);
    const size = (high - low) / 2 ** Math.min(Math.abs(highs - lows) + 1, 9);
    const start = lows > highs ? high - size - size / count : low;
    const ranks = Array.from(
      { length: count },
      (_, i) => start + (size / count) * (i + 1)
    );
    return ordered(low, ranks, next);
  }
  /**
   * Ranks for the parts of the span at `rank` that start at some offsets. A part takes room by its size, so cuts one
   * after the other do not run out of it.
   */
  #cut(rank: number, size: number, offsets: readonly number[]) {
    const next = this.spans.above(rank)?.key;
    const step = ((next ?? rank + size + 1) - rank) / size;
    return ordered(
      rank,
      offsets.map((offset) => rank + step * offset),
      next
    );
  }
  /** Adds a span after the one at `after`, or at the front when that is null. Returns its rank. */
  insert(after: number | null, init: SpanInit): number {
    const [rank] = this.room(after, 1);
    this.put(must(rank), span(init));
    return must(rank);
  }
  insertBracket(after: number | null, bracket: Bracket): number {
    const at = (this.#names.get(BRACKET)?.last()?.key ?? -1) + 1;
    return this.insert(after, { writer: BRACKET, at, size: 0, bracket });
  }
  /** Adds tokens that a repair made up. */
  insertRepair(after: number | null, hidden: readonly Piece[]): number {
    const size = piecesSize(hidden);
    const at = this.#repairs;
    return this.insert(after, { writer: REPAIR, at, size, hidden });
  }
  /** Takes spans out and puts them back after the one at `after`, in order. Returns their new ranks. */
  carry(places: readonly Place[], after: number): number[] {
    for (const { key } of places) this.remove(key);
    const ranks = this.room(after, places.length);
    places.forEach(({ value }, i) => this.put(must(ranks[i]), value));
    return ranks;
  }
  /** Divides the span at `rank` so that `offset` starts a new one. Returns the rank of the second half. */
  split(rank: number, offset: number): number {
    const value = must(this.spans.get(rank));
    if (offset <= 0) return rank;
    const { size, at, hidden } = value;
    const right = {
      ...value,
      at: at + offset,
      size: size - offset,
      hidden: hidden && slicePieces(hidden, offset, size),
    };
    const next = must(this.#cut(rank, size, [offset])[0]);
    this.put(next, span(right));
    this.put(rank, {
      ...value,
      size: offset,
      hidden: hidden && slicePieces(hidden, 0, offset),
    });
    this.onSplit?.(rank, next);
    return next;
  }
  /** Makes a token start its own span. Returns the rank, or null for a token that is not here. */
  startAt([writer, at]: Token): number | null {
    const place = this.find(writer, at);
    return place && this.split(place.key, at - place.value.at);
  }
  /** Makes a token end its span. */
  endAt([writer, at]: Token): number | null {
    const place = this.find(writer, at);
    if (!place) return null;
    const offset = at + 1 - place.value.at;
    if (offset < place.value.size) this.split(place.key, offset);
    return place.key;
  }
  /** Gives the tokens of a run spans of their own. Returns their ranks. */
  isolate(run: TokenRun): number[] {
    return this.change([run], (own) => own);
  }
  /** Gives the tokens of some runs spans of their own, and `how` says what becomes of each. Returns their ranks. */
  change(runs: readonly TokenRun[], how: (own: Span) => Span): number[] {
    /** What the runs take of each span, as offsets. */
    const found = new Map<
      number,
      { place: Place; parts: Array<[number, number]> }
    >();
    for (const run of runs) {
      for (const place of this.within(run)) {
        const { key, value } = place;
        const from = Math.max(run[1] - value.at, 0);
        const to = Math.min(run[1] + run[2] - value.at, value.size);
        if (!found.has(key)) found.set(key, { place, parts: [] });
        must(found.get(key)).parts.push([from, to]);
      }
    }
    const spans: Array<Setting<Span>> = [];
    const names: Renamed[] = [];
    const ranks: number[] = [];
    const all = [...found.values()].sort((a, b) => a.place.key - b.place.key);
    for (const { place, parts } of all) {
      const { key, value } = place;
      const { at, size, hidden } = value;
      const own = mergeRanges(parts);
      const cuts = new Set([0, ...own.flat(), size]);
      const ends = [...cuts].slice(1);
      const more = [key, ...this.#cut(key, size, ends.slice(0, -1))];
      let from = 0;
      let next = 0;
      for (let i = 0; i < ends.length; i += 1) {
        const to = must(ends[i]);
        const part = { ...value, at: at + from, size: to - from };
        if (hidden && ends.length > 1) {
          part.hidden = slicePieces(hidden, from, to);
        }
        const isOwn = own[next]?.[0] === from;
        if (isOwn) {
          next += 1;
          ranks.push(must(more[i]));
        }
        spans.push([must(more[i]), isOwn ? how(part) : part]);
        if (i) {
          names.push([part, more[i]]);
          this.onSplit?.(key, must(more[i]));
        }
        from = to;
      }
    }
    this.#setAll(spans, names);
    return ranks;
  }
  /** Joins the spans at some ranks, which are in order, with neighbors that nothing tells apart from them. */
  join(ranks: readonly number[], isBorder: (span: Span) => boolean): void {
    const { spans } = this;
    const out: Array<Setting<Span>> = [];
    const names: Renamed[] = [];
    const goesOn = (a: Place, b: Place | null): boolean =>
      b !== null && continues(a.value, b.value) && !isBorder(b.value);
    let rest = spans.from(Infinity);
    const read = (): Place | null => rest.next().value ?? null;
    let next: Place | null = read();
    /** Rank of the last span that some row has. Rows that stand side by side are read in one go. */
    let done = -Infinity;
    for (const rank of ranks) {
      if (rank <= done) continue;
      const row: Place[] = [];
      if (next?.key !== rank) {
        rest = spans.from(rank);
        next = read();
        if (next?.key !== rank) continue;
        const before = spans.below(rank);
        if (before && goesOn(before, next)) row.push(before);
      }
      do {
        row.push(must(next));
        next = read();
      } while (goesOn(must(row.at(-1)), next));
      done = must(row.at(-1)).key;
      if (row.length === 1) continue;
      const [{ key, value }] = row as [Place];
      const hidden = value.hidden && value.hidden.slice();
      const size = row.reduce((sum, { value: each }) => sum + each.size, 0);
      out.push([key, { ...value, size, hidden }]);
      for (const { key: gone, value: each } of row.slice(1)) {
        if (hidden) addPieces(hidden, must(each.hidden));
        out.push([gone, undefined]);
        names.push([each, undefined]);
      }
    }
    this.#setAll(out, names);
  }
  /** Sets or removes spans at some ranks, which are in order. */
  #setAll(
    spans: ReadonlyArray<Setting<Span>>,
    renamed: readonly Renamed[]
  ): void {
    const names = new Map<string, Array<Setting<number>>>();
    for (const [{ writer, at }, rank] of renamed) {
      if (!names.has(writer)) names.set(writer, []);
      must(names.get(writer)).push([at, rank]);
    }
    for (const [writer, list] of names) this.#namesOf(writer).setAll(list);
    for (const [rank, value] of spans) {
      this.#owe(rank, value);
    }
    this.fill(spans);
  }
  /** Gives spans their content while the document does not have it. Nothing else about them changes. */
  fill(spans: ReadonlyArray<Setting<Span>>): void {
    this.spans.setAll(spans);
    this.#last = null;
  }
  #owe(rank: number, value: Span | undefined): void {
    if (value && isOwed(value)) this.debts.set(rank, true);
    else if (this.debts.size) this.debts.delete(rank);
  }
  /** The names of a writer in a copy that this weave may change. */
  #namesOf(writer: string): Sorted<number> {
    let names = this.#names.get(writer);
    if (!names || !this.#mine.has(writer)) {
      names = names?.fork() ?? new Sorted(() => 0);
      this.#names.set(writer, names);
      this.#mine.add(writer);
    }
    return names;
  }
}
