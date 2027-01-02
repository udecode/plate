import { recall } from '../../model/types';
import {
  type Base,
  type Core,
  type Fact,
  type Home,
  type Line,
  type Homes,
  claimsOf,
  coreOf,
  factOf,
  keepsOf,
  lineAt,
  matesOf,
  namesOf,
  ordered,
  recordAt,
  recordOf,
  shellsIn,
  sourceOf,
} from './core';
import { type Proposal, proposalAt, runsOf } from './dependencies';
import {
  type Doc,
  type Piece,
  type Pos,
  type RootId,
  elementsIn,
  endOf,
  isOpen,
  isShell,
  pieceSize,
  piecesSize,
  resolve,
  rootOf,
  slicePieces,
  sliceTree,
} from './doc';
import { applyOp } from './fold';
import { lineOf, must } from './loom-helpers';
import { type Item, isSpent } from './mend';
import {
  type Op,
  type Token,
  type TokenRun,
  RefusedError,
  partsOf,
} from './op';
import { Names, Rows } from './persistent';
import { isWithdrawn } from './proposal';
import type { Schema } from './schema';
import type { Sorted } from './sorted';
import { reopened, suggestions } from './suggestions';
import { sumOf } from './sum';
import { meet } from './trace';
import {
  type NodeJSON,
  type Tree,
  contentOf,
  eachChild,
  elementId,
  isContainer,
  isText,
  sizeOf,
} from './tree';
import {
  type Place,
  type Span,
  type Weave,
  CrowdedError,
  NONE,
  REPAIR,
  SETTLED,
  UNDONE,
  WITHDRAWN,
} from './weave';
import { writtenOf } from './written';

/** Work that can stop after each small step and go on later. */
export type Paced<T> = Generator<void, T, void>;
function finish<T>(work: Paced<T>): T {
  for (;;) {
    const { done, value } = work.next();
    if (done) return value;
  }
}
/** What stays of a checkpoint's keeps: they stand against no claim in particular. */
export const KEPT: readonly string[] = Object.freeze(['#']);
/** What a hidden run is called after a checkpoint, when nothing has to tell which operation hid it. */
function settledClaims(
  claims: readonly string[],
  isWaiting: boolean,
  isNamed: boolean
): readonly string[] {
  const own = isWaiting ? claims.filter((claim) => claim === UNDONE) : NONE;
  const others = claims.filter((claim) => !own.includes(claim));
  const deletions = others.filter((claim) => !claim.startsWith(UNDONE));
  const isUndone = others.length > deletions.length;
  return [
    ...own,
    // A suggestion can still put something in there, and then the deletion has to be known.
    ...(isNamed || !deletions.length ? deletions : SETTLED),
    ...(isUndone ? WITHDRAWN : NONE),
  ];
}
/** Tokens that a suggestion wrote. */
const writtenBy = ({ parts }: Proposal): TokenRun[] =>
  [...parts].flatMap(({ ops }) =>
    ops.map(({ id, size }): TokenRun => [...partsOf(id), size])
  );

/** Runs of tokens in one root that operations wrote, claimed, kept or gave attributes. */
function* touched(
  { ops, lines, schema }: Core,
  root: RootId
): Paced<TokenRun[]> {
  if (schema.types.has('*')) {
    // Such a deletion also claims what others put inside, and only the spans say so.
    return [...must(lines[root]).weave.spans.from()].flatMap(
      ({ value: { writer, at, size, bracket } }): TokenRun[] =>
        bracket ? [] : [[writer, at, size]]
    );
  }
  const runs: TokenRun[] = [];
  for (const records of ops.values()) {
    for (const { value } of records.from()) {
      yield;
      const { op, extra } = value;
      const [writer, clock] = partsOf(op.id);
      op.acts.forEach((act, i) => {
        if (!('root' in act) || act.root !== root) return;
        if (act.do === 'insert') {
          runs.push([writer, clock + act.at, piecesSize(act.pieces)]);
        } else if (act.do === 'root' && act.children?.length) {
          runs.push([writer, clock + act.at, piecesSize(act.children)]);
        } else if ('runs' in act) runs.push(...act.runs, ...(extra[i] ?? []));
      });
    }
  }
  return runs;
}
/** Writes down what settled operations say about shells, on top of what earlier checkpoints wrote. */
class Facts {
  declare readonly facts: Map<string, Sorted<Fact>>;
  readonly #mine = new Set<string>();
  readonly #floor: Core;
  constructor(floor: Core) {
    this.#floor = floor;
    this.facts = new Map(floor.base.facts);
  }
  /** Notes what the document alone would not tell about a shell. `id` is that of its element while it shows. */
  note(
    root: RootId,
    token: Token,
    id: string | null,
    claims = NONE,
    born?: Piece
  ): string {
    const floor = this.#floor;
    const line = lineAt(floor, root, token);
    const fact: Fact = {
      ...(id !== null && line !== id && { line }),
      ...factOf(floor, token, line, claims),
      ...(born && { born }),
    };
    if (Object.keys(fact).length) this.#of(token[0]).set(token[1], fact);
    else this.forget(token);
    return line;
  }
  /** Notes the shells of a hidden element that an operation made or put together, and of those in it. */
  noteInside(root: RootId, writer: string, at: number, node: NodeJSON): void {
    if (isText(node) || !recordAt(this.#floor.ops, [writer, at])) return;
    this.note(root, [writer, at], elementId(node));
    if (!isContainer(node)) return;
    eachChild(contentOf(node), 0, sizeOf(node) - 2, (child, start) =>
      this.noteInside(root, writer, at + 1 + start, child)
    );
    this.note(root, [writer, at + sizeOf(node) - 1], elementId(node));
  }
  forget([writer, at]: Token, size = 1): void {
    const list = this.facts.get(writer);
    for (let next = list?.floor(at + size - 1); next && next.key >= at;) {
      this.#of(writer).delete(next.key);
      next = must(this.facts.get(writer)).below(next.key);
    }
  }
  #of(writer: string): Sorted<Fact> {
    if (!this.#mine.has(writer)) {
      this.facts.set(writer, this.facts.get(writer)?.fork() ?? ordered());
      this.#mine.add(writer);
    }
    return must(this.facts.get(writer));
  }
}

/** Spans that are joined in one step. */
const JOINED = 16;
/** Joins what nothing tells apart any more, except where another suggestion begins. */
function* join(
  weave: Weave,
  ranks: readonly number[],
  suggested: Core['suggested']
): Paced<void> {
  const ownerOf = (writer: string, at: number) =>
    proposalAt(suggested, writer, at)?.proposal;
  const all = [...new Set(ranks)].sort((a, b) => a - b);
  for (let i = 0; i < all.length; i += JOINED) {
    weave.join(
      all.slice(i, i + JOINED),
      ({ writer, at }) => ownerOf(writer, at) !== ownerOf(writer, at - 1)
    );
    yield;
  }
}
/**
 * The lineage of one root at the checkpoint without its operations. What it hides stays until the next one, because
 * edits on the way can still name it. Only lone shells still say who hid them, because that pairs them.
 */
class Settling {
  declare readonly weave: Weave;
  readonly #floor: Core;
  readonly #root: RootId;
  readonly #facts: Facts;
  /** Operations of the suggestions that go on. */
  readonly #waiting: Core['suggested'];
  constructor(
    floor: Core,
    root: RootId,
    facts: Facts,
    waiting: Core['suggested'],
    weave: Weave
  ) {
    [this.#floor, this.#root, this.#facts] = [floor, root, facts];
    [this.#waiting, this.weave] = [waiting, weave];
  }
  /** Settles what changed, and says what went and what is hidden now. */
  *run(
    runs: readonly TokenRun[],
    needed: readonly TokenRun[]
  ): Paced<{ gone: TokenRun[]; hidden: TokenRun[] }> {
    const { weave } = this;
    const floor = this.#floor;
    /** Where a move took something from or put it. An element there can end somewhere else since. */
    const ends = new Set<Pos>();
    for (const { key } of [...weave.brackets.from()]) {
      ends.add(must(weave.spans.floor(key)).start);
      weave.remove(key);
      yield;
    }
    const found = new Set<number>();
    for (const run of runs) {
      for (const { key } of weave.within(run)) found.add(key);
      yield;
    }
    const old = floor.base.hidden[this.#root] ?? [];
    const before = floor.base.weaves[this.#root];
    for (const run of old) {
      for (const { key, value } of weave.within(run)) {
        const { writer, at, shown, hidden } = value;
        // A repair can show something and hide it again without any edit that names it.
        const last = before?.find(writer, at)?.value.hidden;
        if (!shown && hidden !== last) found.add(key);
      }
      yield;
    }
    const named = new Set<number>();
    for (const run of needed) {
      for (const { key } of weave.within(run)) named.add(key);
      yield;
    }
    const ranks: number[] = [];
    for (const rank of [...found].sort((a, b) => a - b)) {
      ranks.push(...this.#span(rank, named.has(rank)));
      yield;
    }
    yield* this.#around(runs, ends);
    const gone = yield* this.#drop(old, needed, ranks);
    yield* join(weave, ranks, floor.suggested);
    const hidden = new Map<number, TokenRun>();
    for (const run of [...old, ...runs]) {
      for (const { key, value } of weave.within(run)) {
        const { writer, at, size, shown } = value;
        if (!shown) hidden.set(key, [writer, at, size]);
      }
      yield;
    }
    return { gone, hidden: [...hidden.values()] };
  }
  /**
   * Drops what the last checkpoint hid already, except for what a suggestion names and what only a repair hides.
   * Whoever can still edit knew that checkpoint and brings nothing back from it by name. Lone shells only go in pairs
   * that say nothing any more: all that is left of an element, or the two sides of a split that was joined again.
   */
  *#drop(
    runs: readonly TokenRun[],
    needed: readonly TokenRun[],
    ranks: number[]
  ): Paced<TokenRun[]> {
    const { weave } = this;
    const waiting = this.#waiting;
    const { spans } = weave;
    const kept = new Set<number>();
    for (const run of needed) {
      for (const { value } of [...weave.within(run)]) {
        if (value.shown) continue;
        const [writer, from, size] = meet(run, value);
        let [low, high, end] = [Infinity, 0, value.at];
        // A half of a hidden element would no longer say what it was half of.
        for (const piece of must(value.hidden)) {
          const start = end;
          end += pieceSize(piece);
          if (end <= from || start >= from + size) continue;
          [low, high] = [Math.min(low, start), end];
        }
        for (const rank of weave.isolate([writer, low, high - low])) {
          kept.add(rank);
        }
      }
      yield;
    }
    ranks.push(...kept);
    const old = new Set<number>();
    for (const run of runs) {
      for (const { key, value } of weave.within(run)) {
        const { writer, at, shown, gone } = value;
        const isNeeded = kept.has(key) || proposalAt(waiting, writer, at);
        if (shown || isNeeded || !gone.length) continue;
        old.add(key);
      }
      yield;
    }
    const gone: TokenRun[] = [];
    const remove = (rank: number): void => {
      const { writer, at, size } = must(spans.get(rank));
      this.#facts.forget([writer, at], size);
      gone.push([writer, at, size]);
      ranks.push(spans.below(rank)?.key ?? rank);
      weave.remove(rank);
    };
    const shells: number[] = [];
    for (const rank of [...old].sort((a, b) => a - b)) {
      const hidden = must(must(spans.get(rank)).hidden);
      let next = rank;
      // Lone shells can share a span with each other and with text.
      for (const [i, piece] of hidden.entries()) {
        const own = next;
        if (i + 1 < hidden.length) next = weave.split(own, pieceSize(piece));
        if (isShell(piece)) {
          old.add(own);
          shells.push(own);
          ranks.push(own);
        } else remove(own);
      }
      yield;
    }
    for (const rank of shells) {
      const left = spans.below(rank);
      const right = must(spans.get(rank));
      if (
        left &&
        old.has(left.key) &&
        isSpent(this.#shell(left.value), this.#shell(right))
      ) {
        remove(rank);
        remove(left.key);
      }
      yield;
    }
    return gone;
  }
  /** A lone hidden shell as the repairs read it. */
  #shell({ writer, at, hidden, gone }: Span): Item {
    const token = [writer, at] as const;
    const [piece] = must(hidden) as [Piece];
    const kind = isOpen(piece) ? 'open' : 'close';
    return {
      kind,
      token,
      on: false,
      by: gone,
      types: [],
      line: must(lineOf(piece)),
      joins: matesOf(this.#floor, gone, token),
    };
  }
  /** Settles one span. In a hidden one, each lone shell gets a span of its own. */
  #span(rank: number, isNamed: boolean): number[] {
    const { weave } = this;
    const floor = this.#floor;
    const value = must(weave.spans.get(rank));
    const { writer, forced } = value;
    if (writer === REPAIR) return [];
    const claims = claimsOf(floor.ops, value);
    if (value.shown) {
      const kept = keepsOf(floor.ops, value).length ? KEPT : NONE;
      // One that only shows because of a repair can still go.
      const gone = forced ? this.#named([writer, value.at], claims) : NONE;
      weave.put(rank, { ...value, writes: NONE, gone, kept });
      return [rank];
    }
    // A repair can change attributes only while something shows.
    const hidden = value.refit
      ? writtenOf(floor, this.#root, { ...value, refit: null })
      : must(value.hidden);
    if (value.refit) weave.put(rank, { ...value, hidden });
    const isWaiting = (at: number) =>
      proposalAt(this.#waiting, value.writer, at) !== null;
    const out: number[] = [];
    let next = rank;
    let { at } = value;
    for (let first = 0, last = 1; first < hidden.length; first = last) {
      const waits = isWaiting(at);
      let size = pieceSize(must(hidden[first]));
      const end = isShell(must(hidden[first])) ? first + 1 : hidden.length;
      for (last = first + 1; last < end; last += 1) {
        const piece = must(hidden[last]);
        if (isShell(piece) || isWaiting(at + size) !== waits) break;
        size += pieceSize(piece);
      }
      const own = next;
      if (last < hidden.length) next = weave.split(own, size);
      this.#settle(own, claims, waits, isNamed);
      out.push(own);
      at += size;
    }
    return out;
  }
  /** Claims on a lone shell, each with the name of its operation. */
  #named(token: Token, claims: readonly string[]): readonly string[] {
    const isWaiting = proposalAt(this.#waiting, ...token) !== null;
    return isWaiting ? claims : namesOf(this.#floor, claims, token);
  }
  #settle(
    rank: number,
    claims: readonly string[],
    isWaiting: boolean,
    isNamed: boolean
  ): void {
    const { weave } = this;
    const root = this.#root;
    const facts = this.#facts;
    const value = must(weave.spans.get(rank));
    const { writer, at } = value;
    const plain = { ...value, writes: NONE, kept: NONE };
    const [first] = must(value.hidden) as [Piece];
    if (isShell(first)) {
      const token = [writer, at] as const;
      const gone = this.#named(token, claims);
      const line = facts.note(root, token, null, gone);
      const isWhole = isOpen(first) && first.open.id === line;
      const piece = isWhole ? { open: first.open } : { ...first, line };
      weave.put(rank, { ...plain, gone, hidden: [piece] });
      return;
    }
    let start = at;
    for (const piece of must(value.hidden)) {
      facts.noteInside(root, writer, start, piece as NodeJSON);
      start += pieceSize(piece);
    }
    const gone = settledClaims(claims, isWaiting, isNamed);
    weave.put(rank, { ...plain, gone });
  }
  /** Notes the elements around each shell that came, went or changed hands, and around the ends of each move. */
  *#around(runs: readonly TokenRun[], ends: Iterable<Pos>): Paced<void> {
    const { weave } = this;
    const floor = this.#floor;
    const root = this.#root;
    const facts = this.#facts;
    const tree = rootOf(floor.doc, root);
    const done = new Set<number>();
    const visit = (pos: number) => {
      for (const frame of resolve(tree, pos)) {
        if (!frame.node || done.has(frame.start)) continue;
        done.add(frame.start);
        for (const at of [frame.start - 1, endOf(frame) - 1]) {
          const { value, start } = must(weave.spans.at(at));
          const { writer, forced, gone, refit } = value;
          if (writer === REPAIR) continue;
          const token = [writer, value.at + at - start] as const;
          const was =
            refit && must(must(floor.lines[root]).weave.find(...token));
          const [born] = was
            ? writtenOf(floor, root, { ...was.value, refit: null })
            : [];
          facts.note(
            root,
            token,
            elementId(frame.node),
            forced ? gone : NONE,
            born
          );
        }
      }
    };
    for (const pos of ends) {
      visit(pos);
      yield;
    }
    for (const run of runs) {
      yield;
      const [writer, at, size] = run;
      for (const { value, start } of weave.within(run)) {
        if (!value.shown) {
          visit(start);
          continue;
        }
        const from = Math.max(at, value.at);
        const to = Math.min(at + size, value.at + value.size);
        const shells =
          writer === REPAIR
            ? Array.from({ length: to - from }, (_, i) => from + i)
            : shellsIn(floor, root, [writer, from, to - from]).map(
                ({ token }) => token[1]
              );
        for (const number of shells) {
          const pos = start + number - value.at;
          visit(pos);
          visit(pos + 1);
        }
      }
    }
  }
}
/** What changed about the elements of a checkpoint since the last one, as `Homes.of` would read them. */
function* rehomed(
  floor: Core,
  weaves: Base['weaves'],
  changed: ReadonlyMap<RootId, readonly TokenRun[]>
): Paced<Homes> {
  const { doc, base } = floor;
  const changes = new Map<string, Home | null>();
  type Take = (id: string, home: Home, place: Place) => void;
  function* read(
    root: RootId,
    weave: Weave,
    tree: Tree,
    runs: Iterable<TokenRun>,
    take: Take
  ): Paced<void> {
    for (const [writer, first, size] of runs) {
      yield;
      for (const place of weave.within([writer, first, size])) {
        const { value, start } = place;
        const from = Math.max(first, value.at);
        const [low, high] = [
          from - value.at,
          Math.min(first + size - value.at, value.size),
        ];
        const pieces = value.hidden
          ? slicePieces(value.hidden, low, high)
          : sliceTree(tree, start + low, start + high);
        for (const [id, at] of elementsIn(pieces, from)) {
          take(id, { root, token: [writer, at] }, place);
        }
      }
    }
  }
  /** What shows goes before what does not, and then the first one counts. */
  const isBetter = (
    { root, token }: Home,
    { key, value }: Place,
    other: Home | null | undefined
  ): boolean => {
    const old = other && weaves[other.root]?.find(...other.token);
    if (value.shown || !old) return true;
    if (old.value.shown || other.root !== root) return false;
    return key < old.key || (key === old.key && token[1] < other.token[1]);
  };
  for (const [root, weave] of Object.entries(base.weaves)) {
    const runs = weaves[root] ? (changed.get(root) ?? []) : wholeOf(weave);
    yield* read(root, weave, rootOf(base.doc, root), runs, (id) =>
      changes.set(id, null)
    );
  }
  for (const [root, weave] of Object.entries(weaves)) {
    const runs = base.weaves[root] ? (changed.get(root) ?? []) : wholeOf(weave);
    yield* read(root, weave, rootOf(doc, root), runs, (id, home, place) => {
      const other = () =>
        changes.has(id) ? changes.get(id) : base.homes.get(id);
      if (place.value.shown || isBetter(home, place, other())) {
        changes.set(id, home);
      }
    });
  }
  let { homes } = base;
  for (const change of changes) {
    homes = homes.with([change]);
    yield;
  }
  return homes;
}
const wholeOf = (weave: Weave): TokenRun[] =>
  [...weave.spans.from()].flatMap(({ value: { writer, at, size, bracket } }) =>
    bracket ? [] : [[writer, at, size] as const]
  );
/**
 * A checkpoint without what came before it. The work follows what changed since the last one and not the document.
 * Everyone who starts from a checkpoint starts from this.
 */
function* settled(floor: Core): Paced<Base> {
  const { order, doc, proposals: all } = floor;
  const { proposals, suggested } = suggestions(
    [...all].flatMap((each) => reopened(each, floor) ?? [])
  );
  // Only the most recent checkpoint needs expiry diagnostics. Writer clocks reject duplicates,
  // the horizon rejects old edits and the revision distinguishes a later use of the same label.
  let closed = Names.empty<true>();
  let count = 0;
  for (const { id } of all) {
    if (proposals.get(id)) continue;
    closed = closed.with(id, true);
    count += 1;
    if (count === 64) break;
  }
  const facts = new Facts(floor);
  const weaves: Record<RootId, Weave> = {};
  const hidden: Record<RootId, readonly TokenRun[]> = {};
  /** What the suggestions that go on name, by root. */
  const needed = new Map<RootId, TokenRun[]>();
  for (const { parts } of proposals) {
    for (const act of [...parts].flatMap(({ ops }) =>
      ops.flatMap(({ acts }) => acts)
    )) {
      if (!('root' in act) || act.do === 'guard') continue;
      const names = recall(needed, act.root, () => []);
      names.push(...runsOf(act));
      for (const side of (act.do === 'insert' && act.sides) || []) {
        if (side) names.push([...side[0], 1]);
      }
    }
    yield;
  }
  // A suggestion can end without an edit that names its content, and then nothing else leads there.
  const over = [...floor.base.proposals]
    .filter((each) => proposals.get(each.id) !== each)
    .flatMap(writtenBy);
  const runs = new Map<RootId, readonly TokenRun[]>();
  for (const [root, { weave }] of Object.entries(floor.lines)) {
    if (!Object.hasOwn(doc.roots, root)) continue;
    const own = [
      ...(yield* touched(floor, root)),
      ...over,
      ...[floor.base.weaves[root], weave].flatMap((each) => each?.owed() ?? []),
    ];
    const next = weave.fork();
    const settling = new Settling(floor, root, facts, suggested, next);
    const result = yield* settling.run(own, needed.get(root) ?? []);
    hidden[root] = result.hidden;
    runs.set(root, [...own, ...result.gone]);
    weaves[root] = next;
  }
  const homes = yield* rehomed(floor, weaves, runs);
  return {
    order,
    doc,
    weaves,
    hidden,
    proposals,
    closed,
    facts: facts.facts,
    homes,
  };
}
const EMPTY: Doc = Object.freeze({
  roots: Object.freeze({}),
  records: Object.freeze({}),
});
/** The state right at a checkpoint. It was checked when it was made, so the work follows its roots. */
export function coreAt(schema: Schema, base: Base): Core {
  const lines: Record<RootId, Line> = {};
  for (const [root, weave] of Object.entries(base.weaves)) {
    lines[root] = {
      weave,
      tree: rootOf(base.doc, root),
      gone: [],
      kept: [],
      arrivals: Rows.of(),
    };
  }
  return {
    ...coreOf(schema, EMPTY),
    doc: base.doc,
    base,
    lines,
    order: base.order,
    ...suggestions(base.proposals),
  };
}
/** A copy that starts at a checkpoint. */
export function* startAt(floor: Core): Paced<Core> {
  try {
    return coreAt(floor.schema, yield* settled(floor));
  } catch (error) {
    if (!(error instanceof CrowdedError)) throw error;
    // Ranks are private to a copy, so running out of them must not change what it forgets.
    const lines = Object.entries(floor.lines).map(([root, line]) => [
      root,
      { ...line, weave: line.weave.spaced() },
    ]);
    return coreAt(
      floor.schema,
      yield* settled({ ...floor, lines: Object.fromEntries(lines) })
    );
  }
}
/** Takes one more operation on a copy that started later. Null when that copy cannot, or reads otherwise. */
export function tried(trial: Core | null, op: Op, order: number): Core | null {
  try {
    return trial && applyOp(trial, op, order).core;
  } catch (error) {
    if (error instanceof RefusedError) return null;
    throw error;
  }
}
export const marked = (core: Core, order: number): Core => ({
  ...core,
  order,
  floor: { ...core, order, floor: null },
});
/** Whether an operation names something that was deleted at the checkpoint. */
const namesDeleted = ({ acts }: Op, { lines }: Core): boolean =>
  acts.some((act) => {
    const weave = 'root' in act ? lines[act.root]?.weave : null;
    if (!weave) return false;
    return runsOf(act).some((run) =>
      [...weave.within(run)].some(({ value }) => !value.shown)
    );
  });
/**
 * Whether what came before the last checkpoint makes no difference any more to what came after it: nothing was made
 * without knowing it that would mind, and nobody has taken any of it back.
 */
export function stallReason(core: Core, trial: Core | null) {
  const { ops, log, floor } = core;
  if (!floor) return null;
  for (const { value: op } of log.from(floor.order + 1)) {
    if (op.seen < floor.order) {
      const { news = Infinity } = must(recordOf(ops, op.id));
      if (news <= floor.order || namesDeleted(op, floor)) {
        return 'late-seen' as const;
      }
    }
    const turned = op.acts.flatMap((act) =>
      act.do === 'switch' ? act.ops : []
    );
    if (
      turned.some(
        (id) => recordOf(floor.ops, id) ?? sourceOf(floor, partsOf(id))
      )
    ) {
      return 'pre-floor-switch' as const;
    }
  }
  if (trial && sumOf(trial) === sumOf(core)) return null;
  return replayStall(core);
}
export function replayStall(core: Core) {
  for (const proposal of core.proposals) {
    if (proposal.status === 'pending' && !isWithdrawn(core, proposal)) {
      return 'open-proposal' as const;
    }
  }
  return 'replay-mismatch' as const;
}
/**
 * The state after one more checkpoint. What came before the last one is forgotten when a copy that starts there reads
 * the same. That copy then goes on in the place of this one, so everyone has the same state and not only the same text.
 */
export function settle(core: Core): Core {
  const { floor } = core;
  let trial: Core | null = floor && finish(startAt(floor));
  if (floor) {
    for (const { key, value } of core.log.from(floor.order + 1)) {
      trial = tried(trial, value, key);
    }
  }
  return marked(
    trial && !stallReason(core, trial) ? trial : core,
    core.order + 1
  );
}
