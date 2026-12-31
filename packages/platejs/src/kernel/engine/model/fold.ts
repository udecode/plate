import { META_RECORD_KEY } from './bridge';
import {
  type Core,
  type Fact,
  type Home,
  type Line,
  type OpRecord,
  type RecordLine,
  type Suggested,
  checkDoc,
  claimsOf,
  contentOfAct,
  homeOf,
  birthOf,
  mateOf,
  namedBy,
  ordered,
  recordOf,
} from './core';
import {
  type Decision,
  type Named,
  type Part,
  type Proposal,
  carriersOf,
  checkStates,
  isOn,
  lackOf,
  needsOf,
  proposalAt,
  suggestedIn,
} from './dependencies';
import {
  type Doc,
  type Piece,
  type RootId,
  MAIN,
  elementsIn,
  isClose,
  isOpen,
  isTextPiece,
  same,
  withKey,
  pieceSize,
  piecesSize,
} from './doc';
import { type Edit, dip, patch as patchedWith } from './edit';
import { type Repair, type Run, Loom } from './loom';
import { type Lead, leadOf, must, findLast } from './loom-helpers';
import {
  type Act,
  type Op,
  type Lost,
  type Token,
  type TokenRun,
  type Verdict,
  type Writes,
  RefusedError,
  addRun,
  ownOp,
  partsOf,
} from './op';
import { type Names, Rows } from './persistent';
import type { Sorted } from './sorted';
import { sidesOf, takenOver } from './suggestions';
import { type Props, adopt, treeOf } from './tree';
import { CrowdedError, REPAIR, UNDONE, Weave } from './weave';
import { writtenOf } from './written';

type Patches = ReadonlyMap<RootId, ReadonlyArray<readonly Edit[]>>;
export interface Folded {
  readonly core: Core;
  readonly patches: Patches;
  /** Something came in whose neighbors do not stand side by side any more. */
  readonly isApart?: boolean;
}
export const refuseChanged = (): never => {
  throw new RefusedError('changed', 'Its text changed');
};
/** Which suggestion set a field of a record last in one decision, by record and field. */
type Setters = Record<string, Record<string, string>>;
/** All that shows in a root. */
export const shownIn = ({ weave }: Pick<Line, 'weave'>) =>
  weave.runsIn(0, weave.spans.weight);
/**
 * Whether what a suggestion sets is as its author saw it, or has that value by now. One from an earlier version does not
 * say what its author saw on an element.
 */
const isAsSeen = (writes: Writes) => (piece: Piece) =>
  Object.entries(writes).every(([name, write]) => {
    const now = ((isOpen(piece) ? piece.open : piece) as Props)[name] ?? null;
    return !('was' in write) || same(now, write.was) || same(now, write.to);
  });
function shows({ weave }: Pick<Line, 'weave'>, run: TokenRun): boolean {
  const [, at, size] = run;
  let left = size;
  for (const { value } of weave.within(run)) {
    if (!value.shown) return false;
    const from = Math.max(at, value.at);
    left -= Math.min(at + size, value.at + value.size) - from;
  }
  return left === 0;
}
const hasContent = (act: Act): act is Extract<Act, { do: 'insert' }> =>
  act.do === 'insert' &&
  act.pieces.some((piece) => !isOpen(piece) && !isClose(piece));
const NOTHING = Object.freeze({});
type Insert = Extract<Act, { do: 'insert' }>;
/** An operation with other insertions of a single text. */
const withTexts = (op: Op, change: (act: Insert) => Insert): Op => {
  const acts = op.acts.map((act) =>
    act.do === 'insert' &&
    act.pieces.length === 1 &&
    isTextPiece(must(act.pieces[0]))
      ? change(act)
      : act
  );
  return acts.every((act, i) => act === op.acts[i])
    ? op
    : ownOp({ ...op, acts });
};
export class Fold implements Run {
  readonly schema;
  base;
  readonly floor;
  readonly ops: Map<string, Sorted<OpRecord>>;
  readonly moves: Core['moves'];
  id: string;
  readonly seen: number;
  readonly #known: readonly string[];
  readonly #mine = new Set<string>();
  readonly #looms = new Map<RootId, Loom>();
  readonly #patches = new Map<RootId, Array<readonly Edit[]>>();
  #lines: Core['lines'];
  inserted: Core['inserted'];
  made: Core['made'];
  #records: Names<RecordLine>;
  values: Doc['records'];
  proposals: Core['proposals'];
  readonly suggested: Map<string, Sorted<Suggested>>;
  readonly #stuck: Set<string>;
  readonly #turned = new Set<string>();
  /** The ids that operations give deleted elements, because their own go to new ones. */
  readonly #aliases = new Map<string, string>();
  #isApart = false;
  readonly #core: Core;
  readonly #outer: Op;
  readonly #order;
  /**
   * What happens when a suggestion does not find what its author saw. An operation comes with an order when a room has
   * taken it already, or when it is only a view. Nobody has to check it then.
   */
  readonly #lose: (() => void) | undefined;
  constructor(core: Core, outer: Op, order?: number, lose?: () => void) {
    this.#core = core;
    this.#outer = outer;
    this.#order = order ?? core.order + 1;
    this.#lose = order === undefined ? refuseChanged : lose;

    ({ schema: this.schema, base: this.base, floor: this.floor } = core);
    ({ id: this.id, seen: this.seen, saw: this.#known = [] } = outer);
    this.proposals = core.proposals;
    this.suggested = new Map(core.suggested);
    this.ops = new Map(core.ops);
    this.moves = core.moves.fork();
    this.#lines = core.lines;
    this.inserted = core.inserted;
    this.made = core.made;
    this.#records = core.records;
    this.values = core.doc.records;
    this.#stuck = new Set(core.stuck);
    this.#enter(outer);
  }
  #enter(op: Op): void {
    const order = this.#order;
    const [extra, moves] = [NOTHING, NOTHING];
    this.save({ op, order, on: true, turned: null, extra, moves });
  }
  saw({ op, proposal, order }: Suggested): boolean {
    const [writer] = partsOf(op.id);
    const inTime = order <= this.seen || writer === partsOf(this.#outer.id)[0];
    return inTime && this.#known.includes(proposal);
  }
  /** Whether a suggestion is still there and nobody has accepted it. */
  waits(suggested: Suggested): boolean {
    const { status } = this.proposals.get(suggested.proposal) ?? {};
    return status === 'pending' && isOn(this, suggested);
  }
  suggestionAt([writer, at]: Token): Suggested | null {
    return proposalAt(this.suggested, writer, at);
  }
  isNews(name: string, order: number): boolean {
    const [writer, clock] = partsOf(this.#outer.id);
    if (order <= this.seen || order === this.#order) return false;
    if (partsOf(name)[0] === writer) return false;
    // Its author also knows what an earlier edit of their own brought in, as when they accepted a suggestion.
    const event = this.#core.log.get(order);
    const [by, at] = event ? partsOf(event.id) : [writer, clock];
    if (by === writer && at < clock) return false;
    const suggested = this.suggestionAt(partsOf(name));
    const isNew = !suggested || !this.saw(suggested);
    if (isNew) this.#news = Math.min(this.#news, order);
    return isNew;
  }
  hasChanged({ op, order, turned }: OpRecord): boolean {
    return (
      this.isNews(op.id, order) ||
      (turned !== null && this.isNews(turned.id, turned.order))
    );
  }
  save(record: OpRecord): void {
    const [writer, clock] = partsOf(record.op.id);
    this.#recordsOf(writer).set(clock, record);
  }
  #recordsOf(writer: string): Sorted<OpRecord> {
    if (!this.#mine.has(writer)) {
      this.ops.set(writer, this.ops.get(writer)?.fork() ?? ordered());
      this.#mine.add(writer);
    }
    return must(this.ops.get(writer));
  }
  loom(root: RootId): Loom {
    let loom = this.#looms.get(root);
    if (!loom) {
      const line = this.#lines[root];
      if (!line) throw new RefusedError('missing', `No root "${root}"`);
      loom = new Loom(this, root, line.tree, line.weave, this.made);
      this.#looms.set(root, loom);
    }
    return loom;
  }
  contested = false;
  #news = Infinity;
  patchesOf(root: RootId): ReadonlyArray<readonly Edit[]> {
    const now = this.#looms.get(root)?.patches ?? [];
    return [...(this.#patches.get(root) ?? []), ...now];
  }
  #settle(repair?: Repair): void {
    this.#arrange();
    for (const [root, loom] of this.#looms) {
      loom.made = this.made;
      loom.finish(repair);
      const { made, tree, weave } = loom;
      this.made = made;
      this.contested ||= loom.contested;
      this.#lines = {
        ...this.#lines,
        [root]: { ...must(this.#lines[root]), tree, weave },
      };
      const all = this.#patches.get(root) ?? [];
      this.#patches.set(root, all);
      all.push(...loom.patches);
    }
    this.#looms.clear();
  }
  perform(act: Act, index: number): void {
    switch (act.do) {
      case 'switch': {
        this.#flip(act.ops, act.on);
        return;
      }
      case 'record': {
        this.#setRecord(act.id);
        return;
      }
      case 'root': {
        this.#setRoot(act);
        return;
      }
      case 'propose': {
        this.#propose(act.proposal, act.ops);
        return;
      }
      case 'decide': {
        this.#decide(act.proposals, act.verdict);
        return;
      }
      case 'guard': {
        return;
      }
      default:
    }
    if (act.do === 'insert') {
      const [writer, clock] = partsOf(this.id);
      this.#remember(act.root, contentOfAct(act), [writer, clock + act.at]);
    }
    if (act.do === 'delete' || act.do === 'write') {
      for (const run of act.runs) this.#demand(run);
    }
    if (act.do === 'write' && act.node) {
      const { id } = act.writes;
      const [run] = act.runs;
      if (run && id && 'to' in id) {
        const home = { root: act.root, token: [run[0], run[1]] as const };
        this.#aliases.set(this.#aliasKey(home), id.to as string);
      }
    }
    if (act.do === 'keep' && act.lost) this.#putBack(act.root, act.lost);
    this.loom(act.root).perform(act, index);
    if (hasContent(act)) this.#arrive(act.root, [this.id]);
    if (act.do !== 'move') return;
    const { moves, id } = this;
    const order = this.#order;
    const own = moves.get(order) ?? [];
    if (!own.includes(id)) moves.set(order, [...own, id]);
    this.#turned.add(`${id}#${index}`);
    this.#arrange();
  }
  /** Puts back what a checkpoint can have dropped, hidden as it was. The base counts it as known from then on. */
  #putBack(root: RootId, lost: readonly Lost[]): void {
    const spans = this.loom(root).putBack(lost);
    if (!spans.length) return;
    const { weaves } = this.base;
    let { homes } = this.base;
    const facts = new Map(this.base.facts);
    const told = new Map(this.base.told);
    const weave = weaves[root]?.fork() ?? Weave.of('', 0, 0);
    const note = <T>(
      lists: Map<string, Sorted<T>>,
      [writer, at]: Token,
      value: T
    ) => {
      const list = lists.get(writer)?.fork() ?? ordered<T>();
      list.set(at, value);
      lists.set(writer, list);
    };
    for (const [init, isNew] of spans) {
      if (isNew) weave.insert(weave.spans.last()?.key ?? null, init);
      const { writer, hidden } = init;
      let { at } = init;
      for (const piece of hidden ?? []) {
        const { fact } = piece as { fact?: Fact };
        if (!isNew) note(told, [writer, at], piece);
        else if (fact) note(facts, [writer, at], fact);
        at += pieceSize(piece);
      }
      for (const [id, first] of elementsIn(init.hidden ?? [], init.at)) {
        const { root: other, token } = homeOf(this, id) ?? {};
        const line = other && this.#lines[other];
        if (line && token && line.weave.positionOf(token)?.shown) {
          throw new RefusedError('taken', `Id "${id}" is in use`);
        }
        homes = homes.with([[id, { root, token: [writer, first] }]]);
      }
    }
    this.base = {
      ...this.base,
      facts,
      homes,
      told,
      weaves: { ...weaves, [root]: weave },
    };
  }
  /**
   * Refuses work on suggested content that was never accepted. Its author had counted on an acceptance that failed.
   * What they knew to be over does not count, and a checkpoint forgets it.
   */
  #demand(run: TokenRun): void {
    for (const by of suggestedIn(this.suggested, run)) {
      const { op, proposal } = by;
      if (!this.#isApplied(op) && !this.#isOver(by)) {
        throw new RefusedError('requires', `It works on "${proposal}"`, [
          proposal,
        ]);
      }
    }
  }
  /** Whether a suggested operation was accepted, now or before. A checkpoint keeps its content, but no record of it. */
  #isApplied({ id, size }: Op): boolean {
    if (recordOf(this.ops, id)) return true;
    const run = [...partsOf(id), size] as const;
    const lines = Object.values(this.#lines);
    return lines.some(({ weave }) => !weave.within(run).next().done);
  }
  /** Turns operations on or off. */
  #flip(names: readonly string[], on: boolean): void {
    const found: OpRecord[] = [];
    /** Whether they are in order, each of them once, and change nothing but text. Typing that is undone looks so. */
    let isText = true;
    let last = 0;
    for (const name of carriersOf(this.suggested, names)) {
      const record = recordOf(this.ops, name);
      if (!record || record.on === on) continue;
      const { op, order } = record;
      isText &&= last < order && op.acts.every((act) => this.#isPlain(act));
      last = order;
      found.push(record);
    }
    if (isText) this.#turn(found, on);
    else this.#flipInOrder(found, on);
  }
  /**
   * Operations that change more than text take effect one at a time, in the order in which they were made or against
   * it, because a repair can depend on what came before. The others take effect together with the next one of these.
   * Proposals follow at the end, because only the final state has to make sense.
   */
  #flipInOrder(found: OpRecord[], on: boolean): void {
    const step = on ? 1 : -1;
    found.sort((a, b) => (a.order - b.order) * step);
    let waiting: OpRecord[] = [];
    let isStale = false;
    /** Proposals that one of them brought something to, or decided. */
    const changed = new Set<string>();
    let withdraws = false;
    let last: OpRecord | null = null;
    for (const record of found) {
      // One that is named twice stands next to itself now.
      if (record === last) continue;
      last = record;
      const { id, acts } = record.op;
      // Settling can write down where moved content is now.
      waiting.push(isStale ? must(recordOf(this.ops, id)) : record);
      if (acts.every((act) => this.#isPlain(act))) continue;
      this.#turn(waiting, on);
      this.#settle();
      waiting = [];
      isStale = true;
      for (const act of acts) {
        const isPart = act.do === 'propose';
        if (!isPart && act.do !== 'decide') continue;
        withdraws ||= isPart && !on;
        for (const proposal of isPart ? [act.proposal] : act.proposals) {
          changed.add(proposal);
        }
      }
    }
    this.#turn(waiting, on);
    if (changed.size) this.#revise([...changed], null, withdraws);
  }
  /** True for an act that changes nothing but text and its marks. */
  #isPlain(act: Act): boolean {
    if (act.do === 'insert') return act.pieces.every(isTextPiece);
    if (act.do === 'write') return !act.node;
    if (act.do !== 'delete' || act.joins) return false;
    const loom = this.loom(act.root);
    return act.runs.every((run) => loom.holdsText(run));
  }
  /** Turns operations on or off together, in any order, but no proposals. Each of them is the other way round so far. */
  #turn(records: readonly OpRecord[], on: boolean): void {
    const turned = { id: this.id, order: this.#order };
    const lists = new Map<string, Array<readonly [number, OpRecord]>>();
    for (const record of records) {
      const [writer, clock] = partsOf(record.op.id);
      const list = lists.get(writer) ?? [];
      if (!list.length) lists.set(writer, list);
      list.push([clock, { ...record, on, turned }]);
    }
    // Every record has to say how it is before any of them takes effect.
    for (const [writer, list] of lists) this.#recordsOf(writer).setAll(list);
    /** What operations inserted side by side comes and goes as one. */
    const inserted = new Map<RootId, TokenRun[]>();
    /** What shows from now on, by root. */
    const arrivals = new Map<RootId, string[]>();
    for (const [writer, list] of lists) {
      for (const [clock, record] of list) {
        const { id, size, acts } = record.op;
        for (let i = 0; i < acts.length; i += 1) {
          const act = must(acts[i]);
          const isBack = on ? hasContent(act) : act.do === 'delete';
          if (isBack && 'root' in act) {
            const names = arrivals.get(act.root) ?? [];
            if (!names.length) arrivals.set(act.root, names);
            names.push(on ? id : `${UNDONE}${id}`);
          }
          if (act.do === 'insert') {
            const runs = inserted.get(act.root) ?? [];
            if (!runs.length) inserted.set(act.root, runs);
            // The tokens of its other acts in this root went along, and those of other roots are not found here.
            const last = runs.at(-1);
            const isIn =
              last?.[0] === writer &&
              last[1] <= clock &&
              clock < last[1] + last[2];
            if (!isIn) addRun(runs, [writer, clock, size]);
          } else if (act.do === 'record') this.#setRecord(act.id);
          else if (act.do === 'root') this.#setRoot(act, record);
          else if (act.do === 'move') this.#turned.add(`${id}#${i}`);
          else if ('root' in act && act.do !== 'guard') {
            this.loom(act.root).toggle(record, act, i);
          }
        }
      }
    }
    for (const [root, runs] of inserted) {
      this.loom(root).claim(runs, UNDONE, !on);
    }
    for (const [root, names] of arrivals) this.#arrive(root, names);
  }
  // Proposals
  #propose(id: string, sent: readonly Op[]): void {
    const { suggested, id: by } = this;
    const order = this.#order;
    const ops: Op[] = [];
    for (const each of sent) {
      const op = this.#placed(each);
      ops.push(op);
      const [writer, clock] = partsOf(op.id);
      const list = suggested.get(writer)?.fork() ?? ordered();
      list.set(clock, { op, proposal: id, order, by });
      suggested.set(writer, list);
    }
    if (!ops.every(({ acts }) => acts.every((act) => this.#knows(act)))) {
      throw new RefusedError('missing', 'It names something unknown');
    }
    if (this.base.closed.get(id)) throw this.#unknown(id);
    const old = this.proposals.get(id) ?? {
      id,
      author: partsOf(by)[0],
      parts: Rows.of<Part>(),
      decisions: Rows.of<Decision>(),
      status: 'pending' as const,
    };
    if (old.status !== 'pending') {
      throw new RefusedError('decided', `Proposal "${id}" was decided`);
    }
    const isFree = (op: Op, named: Named) => this.#isFree(op, named);
    const part = { by, order, ops, needs: needsOf(suggested, ops, isFree) };
    const next = { ...old, parts: old.parts.with(part) };
    this.proposals = this.proposals.with([id], () => next);
    // Only the new part can lack something. Typing does not get slower while a proposal grows.
    const lack = lackOf(this, next, [part]);
    if (lack) throw lack;
  }
  /**
   * Whether an operation can do without a proposal that it names something of. Its author says so, but what counts is
   * the document: nobody has accepted that proposal, and what is named shows all the same.
   */
  #isFree({ loose }: Op, { by, root, run }: Named): boolean {
    const { proposal } = by;
    if (this.#isOver(by)) return true;
    if (!loose?.includes(proposal)) return false;
    if (this.proposals.get(proposal)?.status === 'accepted') return false;
    const line = this.#lines[root];
    return line !== undefined && (run ? shows(line, run) : this.#isShown(line));
  }
  /** Whether the author of this operation knew that a suggestion was rejected or taken back. */
  #isOver({ by, proposal }: Suggested): boolean {
    const turned = recordOf(this.ops, by);
    if (turned?.on === false) return !this.hasChanged(turned);
    const known = this.proposals.get(proposal);
    const last = known?.status === 'rejected' && known.decisions.at(-1);
    return !!last && !this.isNews(last.by, last.order);
  }
  /** Whether everything that a suggested act has to find exists, in the document or in a proposal. */
  #knows(act: Act): boolean {
    if (act.do !== 'insert' && act.do !== 'move') return true;
    const has = (token: Token): boolean =>
      proposalAt(this.suggested, ...token) !== null ||
      this.#lines[act.root]?.weave.find(...token) != null;
    const sides = [act.gap.after, act.gap.before].filter(
      (side) => side !== null
    );
    if (sides.length && !sides.some(has)) return false;
    return act.do === 'insert' || act.units.flat().every(has);
  }
  #sidesAt(root: RootId, ends: readonly [Token | null, Token | null]) {
    const { weave } = this.#looms.get(root) ?? this.#lines[root] ?? {};
    return sidesOf(this, root, weave, ends);
  }
  /** A suggestion that says what stands around its text. Text that goes on another suggested one has the same around it. */
  #placed(op: Op): Op {
    const ofPending = (root: RootId, token: Token | null) => {
      if (!token || this.#lines[root]?.weave.find(...token)) return undefined;
      const other = this.suggestionAt(token)?.op;
      const at = other ? token[1] - partsOf(other.id)[1] : 0;
      // An edit that lost its place keeps its numbers, but it has not inserted anything any more.
      const act = other?.acts.find(
        (each): each is Insert =>
          each.do === 'insert' &&
          each.at <= at &&
          at < each.at + piecesSize(each.pieces)
      );
      return act?.sides;
    };
    return withTexts(op, (act) => {
      const { root, gap } = act;
      const { after, before } = gap;
      const sides =
        ofPending(root, after) ??
        ofPending(root, before) ??
        this.#sidesAt(root, [after, before]);
      return { ...act, sides };
    });
  }
  /** A suggestion whose text has the marks that the text around it has got since. */
  #fitted(op: Op): Op {
    return withTexts(op, (act) => {
      const { root, pieces, sides } = act;
      if (!sides) return act;
      const ends = sides.map((side) => side?.[0] ?? null) as [Token, Token];
      const text = must(pieces[0]) as Props;
      const now = this.#sidesAt(root, ends);
      const attrs = takenOver(this.schema, text, sides, now);
      return { ...act, pieces: patchedWith(pieces, attrs) };
    });
  }
  #decide(ids: readonly string[], verdict: Verdict): void {
    const { id: by } = this;
    const order = this.#order;
    this.#revise(ids, (proposal) => {
      const { id, status, parts, decisions } = proposal;
      if (status === verdict) {
        throw new RefusedError('decided', `"${id}" is ${verdict}`, [id]);
      }
      const unseen: string[] = [];
      let used = 0;
      for (const part of parts) {
        const isUsed = isOn(this, part);
        if (isUsed) used += 1;
        if (isUsed && this.#hasSeen(part)) continue;
        unseen.push(part.by);
        // A verdict is about what its author has read. A part that came and went since then was never part of that.
        const isKnown = isUsed || !this.isNews(part.by, part.order);
        if (verdict !== 'pending' && isKnown && !this.#hasSeen(part)) {
          throw new RefusedError('grown', `"${id}" has changed since then`, [
            id,
          ]);
        }
      }
      if (!used) {
        throw new RefusedError('missing', `"${id}" was withdrawn`, [id]);
      }
      const decision = { by, order, verdict, unseen };
      return { ...proposal, decisions: decisions.with(decision) };
    });
  }
  /** Whether the author of this operation knew a part as it is now. */
  #hasSeen({ by, order, turned }: Part): boolean {
    const last = recordOf(this.ops, by)?.turned ?? turned;
    // When a checkpoint lost a decision on top of a settled part again, that one can say what happened after both.
    const isBack = last && last.order < this.#order;
    if (isBack && this.isNews(last.id, last.order)) return false;
    return !this.isNews(by, order);
  }
  #unknown(proposal: string): RefusedError {
    return this.base.closed.get(proposal)
      ? new RefusedError('expired', `Proposal "${proposal}" is settled`)
      : new RefusedError('missing', `No proposal "${proposal}"`);
  }
  /**
   * Changes proposals together, checks what builds on what, and brings the document in line. Without a `change` some of
   * their parts or decisions went or came back.
   */
  #revise(
    ids: readonly string[],
    change: ((proposal: Proposal) => Proposal) | null,
    withdraws = false
  ): void {
    const changed: Proposal[] = [];
    /** Parts whose operations are in the document from now on, and records of those that leave it. */
    const comes: Array<Part & { readonly id: string }> = [];
    const goes: OpRecord[] = [];
    this.proposals = this.proposals.with(ids, (old, id) => {
      if (!old) throw this.#unknown(id);
      const next = this.#judged(change?.(old) ?? old);
      changed.push(next);
      const isAccepted = next.status === 'accepted';
      if (isAccepted || old.status === 'accepted') {
        for (const part of next.parts) {
          if (isAccepted && isOn(this, part)) comes.push({ ...part, id });
          else {
            for (const op of part.ops) {
              const record = recordOf(this.ops, op.id);
              if (record?.on) goes.push(record);
            }
          }
        }
      }
      return next;
    });
    checkStates(this, changed, withdraws);
    const wrote: Setters = {};
    this.#turn(goes, false);
    this.#settle();
    // In the order in which their authors made them. A repair can depend on what came before, so what changes more than
    // text is settled at once.
    for (const { id, ops } of comes.sort((a, b) => a.order - b.order)) {
      try {
        for (const op of ops) {
          for (const act of op.acts) if (act.do === 'guard') this.#guard(act);
          const record = recordOf(this.ops, op.id);
          if (record && !record.on && !change) {
            // It comes back as it was, after a fresh decision about it would work on a copy.
            this.#settle();
            if (this.#lose) {
              const copy = new Fold(this.preview(), this.#outer);
              copy.#forget(record);
              copy.#within(record.op, id, wrote, true);
            }
            this.#turn([record], true);
          } else if (!record?.on) {
            // A new decision goes for the document of now. What an old one did may be forgotten already.
            if (record) this.#forget(record);
            this.#within(record?.op ?? this.#fitted(op), id, wrote);
          }
          if (!op.acts.every((act) => this.#isPlain(act))) this.#settle();
        }
      } catch (error) {
        if (!(error instanceof RefusedError)) throw error;
        throw new RefusedError(error.code, error.message, [id]);
      }
    }
    this.#settle();
  }
  /** A proposal with the status that its decisions give it. */
  #judged(proposal: Proposal): Proposal {
    const { id, parts, decisions } = proposal;
    const last = decisions.findLast((decision) => isOn(this, decision));
    const status = last?.verdict ?? 'pending';
    if (last && status === 'accepted') {
      const unseen = new Set(last.unseen);
      const isNew = (part: Part) =>
        (part.order > last.order || unseen.has(part.by)) && isOn(this, part);
      if ([...parts].some(isNew)) {
        throw new RefusedError('grown', `"${id}" has grown since then`, [id]);
      }
    }
    return { ...proposal, status };
  }
  /**
   * Applies a suggestion as part of the outer operation. It goes into the document that its reviewer knew, so nothing
   * has to remember what its author had seen.
   */
  #within(op: Op, by: string, wrote: Setters, isBack?: boolean): void {
    this.id = op.id;
    this.#enter(op);
    // All records that it sets show with its first act.
    const { values } = this;
    op.acts.forEach((act, i) => {
      if (this.#lose && !this.#finds(act, by, values, wrote)) this.#lose();
      // After an undo the root that it made is still there without showing, and nobody else can have its name.
      if (isBack && act.do === 'root' && act.children) {
        this.#lines = withKey(this.#lines, act.root, undefined);
      }
      this.perform(act, i);
    });
    this.id = this.#outer.id;
  }
  /**
   * Whether an act finds what its author saw: the text that it covers reads the same from end to end, and nothing came
   * into its gap. It compares names with what shows now and not who did what, so a checkpoint makes no difference.
   */
  #finds(
    act: Act,
    by: string,
    values: Doc['records'],
    wrote: Setters
  ): boolean {
    if (act.do === 'record') {
      const { id, value, was } = act;
      const now = values[id];
      const mine = wrote[id] ?? {};
      wrote[id] = mine;
      const isMeta = id === META_RECORD_KEY;
      const found = metaPatch(
        isMeta ? patched(now as Props, value as MetaPatch) : value,
        now
      );
      // Each field that it would change has to be as its author saw it, or from an earlier edit of the same suggestion.
      return Object.entries(found).every(([name, held]) => {
        const last = mine[name];
        mine[name] = by;
        // An earlier version did not say what its author saw in the document's own fields. That is not an absent field.
        return (
          last === by || ((!isMeta || !!was) && same(held, was?.[name] ?? null))
        );
      });
    }
    if (!('root' in act) || act.do === 'guard') return true;
    if (act.do === 'root' && act.children) return true;
    // A checkpoint forgets a root that somebody took away.
    const line = this.#lines[act.root];
    if (!line || !this.#isShown(line)) return false;
    const { weave } = this.loom(act.root);
    if (act.do === 'root') {
      // One from an earlier version does not say what it takes away.
      return same(shownIn({ weave }), act.held);
    }
    if ('runs' in act) {
      if (act.do === 'keep') {
        return act.runs.every((run) => shows({ weave }, run));
      }
      // The new name of an element that lost its own does not touch any text.
      if (act.do === 'write' && act.writes.id) return true;
      let from: number | undefined;
      let to = 0;
      for (const run of act.runs) {
        for (const { start, value } of weave.within(run)) {
          if (!value.shown || value.forced) return false;
          const at = Math.max(run[1], value.at);
          const end = Math.min(run[1] + run[2], value.at + value.size);
          from ??= start + at - value.at;
          to = start + end - value.at;
          if (
            act.do === 'write' &&
            !writtenOf(this, act.root, { ...value, at, size: end - at }).every(
              isAsSeen(act.writes)
            )
          ) {
            return false;
          }
        }
      }
      return same(weave.runsIn(from ?? 0, to), act.runs);
    }
    const ends = [act.gap.after, act.gap.before];
    const sides = ends.map((end) => end && weave.find(...end));
    // Text in suggested text that never came has no place to compare.
    const lost = ends.find((end, i) => end && !sides[i]);
    if (lost) return !!this.suggestionAt(lost);
    // The end of a block that somebody deleted can still close the one that it was joined with.
    const [left, right] = sides.map(
      (side) => !side || (side.value.shown && !side.value.forced)
    ) as [boolean, boolean];
    const [from, to] = ends.map((end, i) =>
      end
        ? must(weave.positionOf(end)).pos + Number(!i && left)
        : i * weave.spans.weight
    ) as [number, number];
    const lead = act.do === 'insert' && leadOf(this.schema, act.pieces);
    /**
     * Whether each close between two places has its open there, and each open its close unless a close goes there. Text
     * beside one that goes there would end up on the wrong side of it.
     */
    const isEven = (low: number, high: number, half?: Lead) => {
      let depth = 0;
      return (
        weave.runsIn(low, high).every((run) => {
          const pieces = birthOf(this, act.root, run);
          const [net, least] = dip(pieces);
          const isBeside =
            half && !depth && leadOf(this.schema, pieces) === 'text';
          const isPaired = depth + least >= 0;
          depth += net;
          return isPaired && !isBeside;
        }) &&
        (half === 'close' || !depth)
      );
    };
    this.#isApart ||= !left || !right || from !== to;
    // Half of an element goes around a block. A half that came in since would take it for another element.
    if (lead === 'open' || lead === 'close') {
      return (lead === 'open' ? right : left) && isEven(from, to, lead);
    }
    if (!left && !right) return false;
    // A block goes between two others. When one of them is gone, the other has to stand at that place.
    const isPlace = (left && right) || from === to;
    if (act.do === 'move') {
      // An element that was split has an end of its own in the middle.
      return (
        isPlace &&
        act.units.every((unit) => {
          const first = weave.positionOf(must(unit[0]));
          const last = weave.positionOf(must(unit.at(-1)));
          return (
            first?.shown &&
            last?.shown &&
            first.pos <= last.pos &&
            isEven(first.pos + 1, last.pos)
          );
        })
      );
    }
    if (lead === 'whole') return isPlace;
    // The start or the end of a block that was joined with the next one is no place for text any more.
    const isJoined = (end: Token | null, i: number) =>
      sides[i]?.value.gone.some((claim) => mateOf(this, claim, must(end)));
    return !ends.some(isJoined) && from <= to && !weave.runsIn(from, to).length;
  }
  /** Takes out what an operation that is off has left behind, so that it can be applied again. */
  #forget({ op, order, extra, moves }: OpRecord): void {
    op.acts.forEach((act, i) => {
      if (act.do === 'write' || act.do === 'keep') {
        const runs = [...act.runs, ...(extra[i] ?? [])];
        this.loom(act.root).forget(runs, `${op.id}#`);
      } else if (act.do === 'move') {
        this.loom(act.root).unbracket(must(moves[i]).parts.flat());
      }
    });
    const ids = this.moves.get(order)?.filter((id) => id !== op.id);
    if (ids) this.moves.set(order, ids);
  }
  /** Lets a rule of the schema compare a plan with the document as it is now. */
  #guard({ root, element, plan }: Extract<Act, { do: 'guard' }>): void {
    const loom = this.loom(root);
    loom.advance();
    const home = homeOf(this, element);
    const { corrections } = this.schema;
    const nodes = home ? loom.elementsAt(home.token) : [];
    const node = findLast(nodes, ({ type }) =>
      corrections.some((rule) => rule.type === type)
    );
    const rule = corrections.find(({ type }) => type === node?.type);
    if (!node || !rule?.isCurrent?.(node, plan)) {
      throw new RefusedError('stale-plan', `"${element}" has changed`);
    }
  }
  /** Puts moved content where it belongs now. */
  #arrange(): void {
    const turned = this.#turned;
    const stuck = this.#stuck;
    if (!turned.size) return;
    const roots = new Set<RootId>();
    let since = Infinity;
    for (const name of turned) {
      const [id, index] = name.split('#') as [string, string];
      const { op, order } = must(recordOf(this.ops, id));
      roots.add((op.acts[Number(index)] as Extract<Act, { do: 'move' }>).root);
      since = Math.min(since, order);
    }
    for (const root of roots) {
      for (const id of this.loom(root).arrange(turned, since)) {
        const { on, moves } = must(recordOf(this.ops, id));
        if (on && Object.values(moves).some(({ away }) => !away)) stuck.add(id);
        else stuck.delete(id);
      }
    }
    turned.clear();
  }
  #setRecord(id: string): void {
    const old = this.#records.get(id) ?? {
      first: this.base.doc.records[id] ?? null,
      writes: [],
    };
    const isMeta = id === META_RECORD_KEY;
    const own = must(recordOf(this.ops, this.id)).op.acts.flatMap((act) =>
      act.do === 'record' && act.id === id ? [act.value] : []
    );
    const others = old.writes.filter(([op]) => op !== this.id);
    const value = isMeta ? joined(own as MetaPatch[]) : own.at(-1);
    const writes = own.length ? [...others, [this.id, value] as const] : others;
    this.#records = this.#records.with(id, { ...old, writes });
    const live = writes.filter(([op]) => must(recordOf(this.ops, op)).on);
    const shown = isMeta
      ? patched(
          old.first as Props,
          joined(live.map(([, it]) => it as MetaPatch))
        )
      : live.length
        ? live.at(-1)?.[1]
        : old.first;
    this.values = withKey(this.values, id, shown ?? undefined);
  }
  #setRoot(act: Extract<Act, { do: 'root' }>, turned?: OpRecord): void {
    const { root, at, children } = act;
    const [writer, clock] = partsOf(turned?.op.id ?? this.id);
    const name = `${children ? '+' : ''}${turned?.op.id ?? this.id}`;
    const old = this.#lines[root];
    let line: Line;
    if (!turned && children && old) {
      throw new RefusedError('taken', `Root "${root}" exists`);
    }
    if (!children && !old) {
      throw new RefusedError('missing', `No root "${root}"`);
    }
    if (children && !turned) {
      const tree = treeOf(children.map(adopt));
      checkDoc(this.schema, { roots: { [root]: tree }, records: {} });
      const weave = Weave.of(writer, clock + at, tree.size);
      line = { weave, tree, gone: [], kept: [], arrivals: Rows.of() };
      this.#remember(root, children, [writer, clock + at]);
    } else {
      const gone = must(old).gone.filter((item) => item !== name);
      const hides = turned ? turned.on !== (children !== null) : true;
      const news = hides
        ? must(old)
            .arrivals.tail(({ order }) => order > this.seen)
            .filter(({ by, order }) => this.isNews(by, order))
        : [];
      line = {
        ...must(old),
        gone: hides ? [...gone, name] : gone,
        kept: [
          ...must(old).kept,
          ...news.map((item) => `${item.name}#${name}`),
        ],
      };
    }
    this.#lines = withKey(this.#lines, root, line);
  }
  /**
   * Notes what comes to show in a root. It keeps the root from every removal whose author had not seen it, and from
   * those that its own author had not seen.
   */
  #arrive(root: RootId, names: readonly string[]): void {
    if (root === MAIN) return;
    const line = must(this.#lines[root]);
    const { id: by } = this;
    const order = this.#order;
    const news = line.gone.filter((claim) =>
      this.hasChanged(must(namedBy(this.ops, claim)))
    );
    let { arrivals } = line;
    for (const name of names) arrivals = arrivals.with({ name, by, order });
    const pairs = news.flatMap((claim) => names.map((it) => `${it}#${claim}`));
    const kept = pairs.length ? [...line.kept, ...pairs] : line.kept;
    this.#lines = withKey(this.#lines, root, { ...line, arrivals, kept });
  }
  #isShown(line: Line): boolean {
    return !claimsOf(this.ops, line).length;
  }
  #remember(
    root: RootId,
    pieces: readonly Piece[],
    [writer, start]: Token
  ): void {
    for (const [id, at] of elementsIn(pieces, start)) {
      const token: Token = [writer, at];
      const was =
        this.inserted.get(id) ??
        (id.startsWith(`${this.id}.`) ? undefined : homeOf(this, id));
      if (was && same(was.token, token)) continue;
      for (let old = was; old; old = old.was) {
        const alias = this.#aliases.get(this.#aliasKey(old));
        if (alias) this.inserted = this.inserted.with(alias, old);
        // Two proposals can bring one id. Only the first one that is accepted gets it.
        // A generated one leaves with the next repair.
        else if (
          old.token[0] !== REPAIR &&
          this.#lines[old.root]?.weave.find(...old.token)
        ) {
          throw new RefusedError('taken', `Id "${id}" is in use`);
        }
      }
      this.inserted = this.inserted.with(id, {
        root,
        token,
        ...(was && { was }),
      });
    }
  }
  #aliasKey({ root, token }: Pick<Home, 'root' | 'token'>): string {
    return [this.id, root, ...token].join('\0');
  }
  /** Read the in-flight operation without running repairs or advancing the log. */
  preview(): Core {
    const lines = { ...this.#lines };
    const roots = { ...this.#core.doc.roots };
    for (const [root, loom] of this.#looms) {
      lines[root] = {
        ...must(lines[root]),
        tree: loom.tree,
        weave: loom.settled,
      };
    }
    for (const [root, line] of Object.entries(lines)) {
      if (this.#isShown(line)) roots[root] = line.tree;
      else delete roots[root];
    }
    return {
      ...this.#core,
      base: this.base,
      doc: { roots, records: this.values },
      inserted: this.inserted,
      lines,
      made: this.made,
      ops: this.ops,
      proposals: this.proposals,
      records: this.#records,
    };
  }
  /** `repair` takes grammar repairs when they are to be part of the operation. */
  finish(repair?: Repair): Folded {
    this.#settle(repair);
    const roots = this.#lines;
    const patches = this.#patches;
    let shown = this.#core.doc.roots;
    for (const [root, line] of Object.entries(roots)) {
      if (line === this.#core.lines[root]) continue;
      line.weave.ends = null;
      const tree = this.#isShown(line) ? line.tree : undefined;
      if (shown[root] !== tree) shown = withKey(shown, root, tree);
    }
    const { roots: was, records } = this.#core.doc;
    const isSame = shown === was && records === this.values;
    const log = this.#core.log.fork();
    const record = must(recordOf(this.ops, this.#outer.id));
    log.set(this.#order, record.op);
    if (this.#news < Infinity) this.save({ ...record, news: this.#news });
    return {
      patches,
      isApart: this.#isApart,
      core: {
        ...this.#core,
        base: this.base,
        doc: isSame
          ? this.#core.doc
          : Object.freeze({ roots: shown, records: this.values }),
        lines: roots,
        ops: this.ops,
        order: this.#order,
        log,
        moves: this.moves,
        proposals: this.proposals,
        suggested: this.suggested,
        inserted: this.inserted,
        made: this.made,
        records: this.#records,
        stuck: [...this.#stuck],
      },
    };
  }
}
/** What an operation does to the fields of `meta`. An array holds a new value, and null takes a field away. */
type MetaPatch = Readonly<Record<string, readonly [unknown] | null>>;
export function metaPatch(was: unknown, next: unknown): MetaPatch {
  const [a, b] = [was ?? {}, next ?? {}] as [Props, Props];
  return Object.fromEntries(
    Object.keys({ ...a, ...b })
      .filter((name) => !same(a[name], b[name]))
      .map((name) => [name, Object.hasOwn(b, name) ? [b[name]] : null])
  );
}
const joined = (patches: readonly MetaPatch[]): MetaPatch =>
  Object.fromEntries(patches.flatMap(Object.entries));
function patched(meta: Props | null, patch: MetaPatch): Props | null {
  const fields = new Map(Object.entries(meta ?? {}));
  for (const [name, held] of Object.entries(patch)) {
    if (held) fields.set(name, held[0]);
    else fields.delete(name);
  }
  return fields.size ? Object.freeze(Object.fromEntries(fields)) : null;
}
/**
 * Runs `work` again with more room when the ranks between two spans have run out. The last round starts from the same
 * ranks for everyone, so the answer is the same everywhere too.
 */
export function withRoom<T>(core: Core, work: (core: Core) => T): T {
  let from = core;
  const space = (change: (weave: Weave) => Weave): void => {
    const lines = Object.entries(from.lines).map(([root, line]) => [
      root,
      { ...line, weave: change(line.weave) },
    ]);
    from = { ...from, lines: Object.fromEntries(lines) };
  };
  for (let round = 0; ; round += 1) {
    try {
      return work(from);
    } catch (error) {
      if (!(error instanceof CrowdedError)) throw error;
      if (round > LOCAL_ROUNDS) {
        throw new RefusedError('crowded', 'Too much for one operation');
      }
      const isLocal = round < LOCAL_ROUNDS;
      space((weave) => (isLocal ? weave.spacedAt(error.rank) : weave.spaced()));
    }
  }
}
/** An operation can run out of room in several places. After these it gets new ranks everywhere. */
const LOCAL_ROUNDS = 4;
export function applyOp(
  core: Core,
  op: Op,
  order?: number,
  lose?: () => void
): Folded {
  const own = ownOp(op);
  return withRoom(core, (from) => {
    const fold = new Fold(from, own, order, lose);
    own.acts.forEach((act, i) => fold.perform(act, i));
    return fold.finish();
  });
}
