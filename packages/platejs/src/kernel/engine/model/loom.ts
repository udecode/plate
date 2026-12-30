import {
  type Home,
  type OpRecord,
  actAt,
  birthOf,
  claimsOf,
  contentOfAct,
  homeOf,
  keepsOf,
  recordAt,
  recordOf,
  sourceOf,
  writeOf,
} from './core';
import {
  addPieces,
  type Frame,
  type Piece,
  type Pos,
  type RootId,
  endOf,
  frameAt,
  isClose,
  isOpen,
  isTextPiece,
  pieceSize,
  piecesSize,
  resolve,
  sliceTree,
} from './doc';
import {
  type Edit,
  type Taken,
  applyEdits,
  changedRanges,
  dip,
  inOrder,
  mapEdits,
} from './edit';
import { type Ranges, mergeRanges } from './fit';
import { inlineGaps } from './inline-gaps';
import {
  must,
  type ActOf,
  type Lead,
  type Put,
  type Range,
  type Repair,
  type Run,
  type Stroke,
  type Walls,
  hidesText,
  isInline,
  leadOf,
  lineOf,
  partnerOf,
} from './loom-helpers';
import {
  type LoomMoveHost,
  type PutBack,
  arrangeMoves,
  performMove,
  putBack,
} from './loom-moves';
import { type LoomRepairHost, checkLoomGrammar, pairLoom } from './loom-repair';
import {
  type Act,
  type Gap,
  type Lost,
  type Token,
  type TokenRun,
  RefusedError,
  follows,
  partsOf,
} from './op';
import type { Names } from './persistent';
import { holds, type Schema, isGenerated } from './schema';
import type { Setting } from './sorted';
import {
  type ElementJSON,
  type NodeJSON,
  type Props,
  type Tree,
  childBy,
  typeOf,
} from './tree';
import { joinedAt, strays } from './untyped';
import {
  type Bracket,
  type Place,
  type Span,
  type Weave,
  REPAIR,
  UNDONE,
} from './weave';
import { attrsOf, writtenOf } from './written';

export type { Repair, Run } from './loom-helpers';
export class Loom {
  static near = 1000;
  private before: Weave;
  weave: Weave;
  readonly patches: Array<readonly Edit[]> = [];
  private readonly dirty = new Set<number>();
  private readonly moved = new Set<number>();
  private readonly rewritten = new Set<number>();
  private removed: Range[] = [];
  private readonly cut = new Set<number>();
  private unchecked: Ranges = [];
  disputed = false;
  private structural = false;
  private unpaired = false;
  private checking = false;
  private readonly first: { readonly tree: Tree; readonly weave: Weave };
  readonly run: Run;
  readonly root: RootId;
  public tree: Tree;
  public made: Names<Home>;
  constructor(
    run: Run,
    root: RootId,
    tree: Tree,
    weave: Weave,
    made: Names<Home>
  ) {
    this.run = run;
    this.root = root;
    this.tree = tree;
    this.made = made;

    this.first = { tree, weave };
    this.before = weave;
    this.weave = this.ahead(weave);
  }
  get settled(): Weave {
    return this.before;
  }
  get contested(): boolean {
    const owed = this.first.weave.debts.size + this.weave.debts.size > 0;
    return this.structural && (this.disputed || owed);
  }
  get schema(): Schema {
    return this.run.schema;
  }
  private ahead(weave: Weave): Weave {
    const next = weave.fork();
    weave.onSplit = null;
    next.onSplit = (rank, right) => {
      for (const set of [this.dirty, this.moved, this.rewritten]) {
        if (set.has(rank)) set.add(right);
      }
      this.cut.add(rank).add(right);
    };
    return next;
  }
  perform(act: Act, index: number): void {
    if (act.do === 'insert') this.insert(act);
    else if (act.do === 'delete') {
      this.claim(act.runs, this.run.id, true);
    } else if (act.do === 'keep') this.keep(act.runs, this.run.id);
    else if (act.do === 'write') this.write(act, index);
    else if (act.do === 'move') this.move(act, index);
  }
  toggle({ op, on, extra }: OpRecord, act: Act, index: number): void {
    if (act.do === 'delete') this.claim(act.runs, op.id, on);
    else if (act.do === 'keep') this.keep(act.runs);
    else if (act.do === 'write') {
      for (const run of [...act.runs, ...(extra[index] ?? [])]) {
        for (const { key } of [...this.weave.within(run)]) this.refresh(key);
      }
    }
  }
  holdsText([writer, at, size]: TokenRun): boolean {
    for (const { value } of this.weave.within([writer, at, size])) {
      const from = Math.max(at, value.at);
      const to = Math.min(at + size, value.at + value.size);
      const run = [writer, from, to - from] as const;
      if (!birthOf(this.run, this.root, run).every(isTextPiece)) return false;
    }
    return true;
  }
  private homeOf(id: string): Home | undefined {
    const { inserted, base, ops } = this.run;
    return homeOf({ inserted, made: this.made, base, ops }, id);
  }
  private insert({ gap, at, pieces }: ActOf<'insert'>): void {
    const { weave, run } = this;
    const [writer, clock] = partsOf(run.id);
    // oxlint-disable-next-line unicorn/prefer-array-some -- weave.find is a B-tree lookup, not Array.prototype.find
    if (weave.find(writer, clock + at)) {
      const own = [writer, clock + at, piecesSize(pieces)] as const;
      this.claim([own], UNDONE, false);
      return;
    }
    const lead = leadOf(this.schema, pieces);
    let after = this.along(gap, pieces, lead) ?? this.slot(gap, lead);
    const joined = lead === 'text' ? joinedAt(this, gap) : undefined;
    after = joined?.after ?? after;
    const rank = weave.insert(after, {
      writer,
      at: clock + at,
      size: piecesSize(pieces),
      hidden: pieces,
      ...(joined?.gone.length && { gone: joined.gone, shown: false }),
    });
    this.dirty.add(rank);
    this.cut.add(rank);
    if (pieces.length === 1 && isTextPiece(must(pieces[0]))) {
      this.adoptWrites(rank);
    }
  }
  private adoptWrites(rank: number): void {
    const { weave } = this;
    const [left, right] = [this.nextTo(rank, -1), this.nextTo(rank, 1)];
    const text = must(weave.spans.get(rank));
    const taken = (left?.writes ?? []).filter((name) => {
      const found = writeOf(this.run.ops, name);
      if (!found || found.act.node || !this.isNew(found.record)) return false;
      const both = right?.writes.includes(name);
      return both || follows(found.act.writes, must(text.hidden)[0] as Props);
    });
    if (!taken.length) return;
    weave.put(rank, { ...text, writes: taken });
    for (const name of taken) this.noteExtra(name, text);
    this.refresh(rank);
  }
  private noteExtra(name: string, { writer, at, size }: Span): void {
    const { record, index } = must(writeOf(this.run.ops, name));
    const runs = [...(record.extra[index] ?? []), [writer, at, size] as const];
    this.run.save({ ...record, extra: { ...record.extra, [index]: runs } });
  }
  claim(runs: readonly TokenRun[], name: string, on: boolean): void {
    const extra = strays(this, runs, name, on);
    const known = new Map<readonly string[], readonly string[]>();
    const ranks = this.weave.change(
      extra.length ? [...runs, ...extra] : runs,
      (span) => {
        let gone = known.get(span.gone);
        if (!gone) {
          const others = span.gone.filter((item) => item !== name);
          gone = on ? [...others, name] : others;
          known.set(span.gone, gone);
        }
        const next = { ...span, gone, forced: false };
        return { ...next, shown: !this.claimsOf(next).length };
      }
    );
    for (const rank of ranks) {
      this.dirty.add(rank);
      this.cut.add(rank);
    }
  }
  putBack(lost: readonly Lost[]): PutBack {
    return putBack(this.moveHost(), lost);
  }
  /** Takes the writes and keeps of an operation that is off from its tokens. */
  forget(runs: readonly TokenRun[], prefix: string): void {
    const isOther = (name: string) => !name.startsWith(prefix);
    for (const run of runs) {
      for (const { key, value } of [...this.weave.within(run)]) {
        const [writes, kept] = [value.writes, value.kept].map((names) =>
          names.filter(isOther)
        ) as [string[], string[]];
        this.weave.put(key, { ...value, writes, kept });
        this.cut.add(key);
      }
    }
  }
  /** Takes out the brackets of a move that is off. */
  unbracket(numbers: readonly number[]): void {
    for (const number of numbers) this.weave.remove(this.bracket(number));
  }
  private keep(runs: readonly TokenRun[], name?: string): void {
    for (const rank of runs.flatMap((run) => this.weave.isolate(run))) {
      const span = must(this.weave.spans.get(rank));
      const own = name
        ? ['', ...span.gone].map((claim) => `${name}#${claim}`)
        : [];
      this.show({ ...span, kept: [...span.kept, ...own], forced: false }, rank);
      const old = this.old(span);
      if (old?.shown) {
        this.unchecked = mergeRanges([...this.unchecked, [old.from, old.to]]);
      }
    }
  }
  private claimsOf(span: Span): readonly string[] {
    return claimsOf(this.run.ops, span);
  }
  private show(
    span: Span,
    rank: number,
    shown = !this.claimsOf(span).length
  ): void {
    this.weave.put(rank, { ...span, shown });
    this.dirty.add(rank);
    this.cut.add(rank);
  }
  private write(act: ActOf<'write'>, index: number): void {
    const { weave } = this;
    const name = `${this.run.id}#${index}`;
    const add = (rank: number): void => {
      const span = must(weave.spans.get(rank));
      if (span.writes.includes(name)) return;
      weave.put(rank, { ...span, writes: [...span.writes, name] });
      this.refresh(rank);
    };
    this.checkTargets(act);
    const own = act.runs.flatMap((run) => weave.isolate(run));
    own.forEach(add);
    if (act.node) return;
    const mine = new Set(own);
    for (const rank of own) {
      const passed: Span[] = [];
      let next = weave.spans.above(rank);
      let stopped = false;
      for (
        ;
        !stopped && next && !mine.has(next.key);
        next = weave.spans.above(next.key)
      ) {
        if (next.value.bracket || this.isMade(next.value)) continue;
        for (const stroke of this.strokes(next.value)) {
          if (this.isPast(stroke)) continue;
          const first = [stroke.writer, stroke.at, 1] as const;
          const [piece] = birthOf(this.run, this.root, first);
          if (!this.isUnseen(stroke) || !isTextPiece(must(piece))) {
            stopped = true;
            break;
          }
          passed.push(stroke);
        }
      }
      const inside = !stopped && next !== null && mine.has(next.key);
      for (const stroke of passed) {
        const { writer, at, size } = stroke;
        const props = this.written(stroke)[0] as Props;
        if (!inside && !follows(act.writes, props)) break;
        weave.isolate([writer, at, size]).forEach(add);
        this.noteExtra(name, stroke);
      }
    }
  }
  private checkTargets({ runs, writes, node }: ActOf<'write'>): void {
    const type = writes.type && 'to' in writes.type ? writes.type.to : null;
    const spec = this.schema.types.get(type as string)?.spec;
    const fits = (piece: Piece): boolean => {
      if (!node) return isInline(this.schema, piece);
      if (isClose(piece) || isTextPiece(piece)) return false;
      if (!isOpen(piece) && pieceSize(piece) > 1) return false;
      if (type === null) return true;
      return (
        spec !== undefined && isOpen(piece) === (spec.content !== undefined)
      );
    };
    for (const [writer, at, size] of runs) {
      for (const { value } of this.weave.within([writer, at, size])) {
        const from = Math.max(at, value.at);
        const to = Math.min(at + size, value.at + value.size);
        const run = [writer, from, to - from] as const;
        if (!birthOf(this.run, this.root, run).every(fits)) {
          throw new RefusedError(
            'malformed',
            'This cannot have such attributes'
          );
        }
      }
    }
  }
  private refresh(rank: number): void {
    const span = must(this.weave.spans.get(rank));
    this.dirty.add(rank);
    this.cut.add(rank);
    if (span.hidden) {
      this.weave.put(rank, { ...span, hidden: this.written(span) });
    } else this.rewritten.add(rank);
  }
  private written(span: Span): readonly Piece[] {
    return writtenOf(this.run, this.root, span);
  }
  isNew({ op, order }: OpRecord): boolean {
    return this.run.isNews(op.id, order);
  }
  private isMade({ writer }: Span): boolean {
    return writer === REPAIR;
  }
  private isUnseen(span: Span): boolean {
    const { writer, at, shown } = span;
    if (this.isMade(span)) return true;
    const suggested = shown ? null : this.run.suggestionAt([writer, at]);
    if (suggested && this.run.waits(suggested) && !this.run.saw(suggested)) {
      return true;
    }
    const record = recordAt(this.run.ops, [writer, at]);
    return record !== null && this.isNew(record);
  }
  private isForeign({ move }: Bracket): boolean {
    return this.run.hasChanged(must(recordOf(this.run.ops, move)));
  }
  isPast(stroke: Stroke): boolean {
    const { writer, at, shown, gone } = stroke;
    if (shown || this.isUnseen(stroke)) return false;
    const { ops } = this.run;
    const isKnown = (claim: string) => {
      const record =
        claim === UNDONE ? recordAt(ops, [writer, at]) : recordOf(ops, claim);
      return !record || !this.run.hasChanged(record);
    };
    return !gone.length || gone.some(isKnown);
  }
  private nextTo(rank: number, step: -1 | 1): Stroke | null {
    const { spans } = this.weave;
    const next = (key: number) =>
      step > 0 ? spans.above(key) : spans.below(key);
    for (let place = next(rank); place; place = next(place.key)) {
      const { bracket } = place.value;
      for (const stroke of this.strokes(place.value, step)) {
        if (bracket ? this.isForeign(bracket) : !this.isPast(stroke)) {
          return stroke;
        }
      }
    }
    return null;
  }
  private partAt([writer, at]: Token): { act?: Act; from: number; to: number } {
    const source = sourceOf(this.run, [writer, at]);
    if (source) {
      const { act, offset } = actAt(source, at);
      const from = at - offset;
      return { act, from, to: from + piecesSize(contentOfAct(act)) };
    }
    let [from, to] = [-Infinity, Infinity];
    for (const names of [this.run.ops, this.run.suggested]) {
      const before = names.get(writer)?.floor(at)?.value.op;
      if (before) from = Math.max(from, partsOf(before.id)[1] + before.size);
      to = Math.min(to, names.get(writer)?.above(at)?.key ?? Infinity);
    }
    return { from, to };
  }
  *strokes(span: Span, step: -1 | 1 = 1): Generator<Stroke> {
    const { writer, at, size, bracket } = span;
    if (bracket) yield span;
    let [low, high] = [at, at + size];
    while (low < high) {
      const part = this.partAt([writer, step > 0 ? low : high - 1]);
      const [from, to] = [Math.max(low, part.from), Math.min(high, part.to)];
      yield {
        ...span,
        at: from,
        size: to - from,
        ...(part.act && { act: part.act }),
      };
      if (step > 0) low = to;
      else high = from;
    }
  }
  private slot({ after, before }: Gap, lead: Lead): number | null {
    const { weave } = this;
    const { spans } = weave;
    // The start first, because its span keeps its rank when a cut behind it follows.
    const right = before && weave.startAt(before);
    const left = after && weave.endAt(after);
    if (after && left === null) {
      if (before && right === null) {
        throw new RefusedError('missing', 'Both neighbors are unknown');
      }
      return (right === null ? spans.last() : spans.below(right))?.key ?? null;
    }
    if (before && right === null) return left;
    interface Slot {
      readonly last: Token | null;
      readonly inside: number;
      readonly depth: number;
      readonly act?: Act | undefined;
      readonly edges: number[];
    }
    const slots: Slot[] = [{ last: null, inside: 0, depth: 0, edges: [] }];
    let [inside, depth] = [0, 0];
    let foreign = 0;
    let isTorn = false;
    let hasPassed = false;
    let next = left === null ? spans.first() : spans.above(left);
    let stopped = false;
    for (
      ;
      !stopped && next && next.key !== right;
      next = spans.above(next.key)
    ) {
      if (this.isMade(next.value)) continue;
      for (const stroke of this.strokes(next.value)) {
        const { writer, at, size, bracket, act } = stroke;
        const last = [writer, bracket ? at : at + size - 1] as const;
        if (bracket && !this.isForeign(bracket)) {
          if (!hasPassed) must(slots.at(-1)).edges.push(at);
          continue;
        }
        if (bracket) {
          if (this.isInner(next.key)) continue;
          const step = bracket.end ? -1 : 1;
          inside += step;
          foreign = Math.max(0, foreign + step);
          isTorn = true;
        } else if (foreign) continue;
        else if (this.isUnseen(stroke)) {
          depth += dip(birthOf(this.run, this.root, [writer, at, size]))[0];
        } else if (!isTorn || this.isPast(stroke)) {
          hasPassed = true;
          continue;
        } else {
          stopped = true;
          break;
        }
        hasPassed = false;
        const previous = must(slots.at(-1));
        if (act && previous.act === act && must(previous.last)[1] === at - 1) {
          slots.pop();
        }
        slots.push({ last, inside, depth, act, edges: [] });
      }
    }
    if (stopped || (next?.key ?? null) !== right) {
      return right !== null &&
        this.carrierOf(left) !== null &&
        this.carrierOf(right) === null
        ? (spans.below(right)?.key ?? null)
        : left;
    }
    const outer = Math.min(...slots.map((slot) => slot.inside));
    const open = slots.filter((slot) => slot.inside === outer);
    const low = Math.min(...open.map((slot) => slot.depth));
    const { last, edges } =
      lead === 'text'
        ? must(open[0])
        : must(
            open
              .filter((slot) => slot.depth === low)
              .at(lead === 'open' || lead === 'break' ? -1 : 0)
          );
    return this.outside(edges) ?? (last ? weave.endAt(last) : left);
  }
  private outside(edges: readonly number[]): number | null {
    let [low, high] = [0, edges.length];
    for (const number of [...edges].sort((a, b) => b - a)) {
      const at = edges.indexOf(number);
      if (at < low || at >= high) continue;
      const { key, value } = must(this.weave.find('[', number));
      if (!must(value.bracket).end || this.isInner(key)) high = at;
      else if (edges.indexOf(partnerOf(number)) < low) low = at + 1;
    }
    return low ? this.bracket(must(edges[low - 1])) : null;
  }
  private isInner(rank: number): boolean {
    const { spans, brackets } = this.weave;
    const { move, side, end } = must(must(spans.get(rank)).bracket);
    const next = end ? brackets.above(rank) : brackets.below(rank);
    const other = next && must(must(spans.get(next.key)).bracket);
    return (
      other !== null &&
      other.end !== end &&
      other.move === move &&
      other.side === side
    );
  }
  private along({ after, before }: Gap, pieces: readonly Piece[], lead: Lead) {
    const near = lead === 'open' ? before : lead === 'close' ? after : null;
    if (!near) return null;
    const { weave } = this;
    const carrierOf = (token: Token | null): number | null =>
      this.carrierOf((token && weave.find(...token)?.key) ?? null);
    const move = carrierOf(near);
    if (move === null) return null;
    const other = lead === 'open' ? after : before;
    const { acts } = must(recordOf(this.run.ops, this.run.id)).op;
    const line = lineOf(
      lead === 'open' ? must(pieces[0]) : must(pieces.at(-1))
    );
    const mate = acts.find(
      (act): act is ActOf<'insert'> =>
        act.do === 'insert' &&
        act.pieces !== pieces &&
        act.pieces.some((piece) => lineOf(piece) === line)
    );
    const far = lead === 'open' ? mate?.gap.after : mate?.gap.before;
    if (!far || move !== carrierOf(far)) return null;
    if (move === carrierOf(other)) return null;
    return lead === 'close'
      ? weave.endAt(near)
      : must(weave.spans.below(must(weave.startAt(near)))).key;
  }
  private carrierOf(rank: number | null): number | null {
    if (rank === null) return null;
    const later = [...this.run.moves.from(this.run.seen + 1)];
    for (const id of later.flatMap(({ value }) => value)) {
      const record = must(recordOf(this.run.ops, id));
      if (!this.isNew(record)) continue;
      for (const { parts, away } of Object.values(record.moves)) {
        for (const part of away ? parts : []) {
          const start = part[2];
          const end = part[3];
          if (this.bracket(start) < rank && rank < this.bracket(end)) {
            return start;
          }
        }
      }
    }
    return null;
  }
  private moveHost(): LoomMoveHost {
    // oxlint-disable-next-line unicorn/no-this-assignment, typescript/no-this-alias -- exposes live Loom fields via getters on host interface
    const self = this;
    return {
      get run() {
        return self.run;
      },
      get root() {
        return self.root;
      },
      get schema() {
        return self.schema;
      },
      get weave() {
        return self.weave;
      },
      get dirty() {
        return self.dirty;
      },
      get moved() {
        return self.moved;
      },
      get rewritten() {
        return self.rewritten;
      },
      get cut() {
        return self.cut;
      },
      isMade: (span) => self.isMade(span),
      isUnseen: (span) => self.isUnseen(span),
      isForeign: (bracket) => self.isForeign(bracket),
      isPast: (stroke) => self.isPast(stroke),
      nextTo: (rank, step) => self.nextTo(rank, step),
      strokes: (span, step) => self.strokes(span, step),
      slot: (gap, lead) => self.slot(gap, lead),
      bracket: (number) => self.bracket(number),
    };
  }
  private bracket(number: number): number {
    return must(this.weave.find('[', number)).key;
  }
  private move(act: ActOf<'move'>, index: number): void {
    performMove(this.moveHost(), act, index);
  }
  arrange(changed: ReadonlySet<string>, since: number): readonly string[] {
    return arrangeMoves(this.moveHost(), changed, since);
  }
  private old(
    span: Span
  ): { from: Pos; to: Pos; shown: boolean; owed: boolean } | null {
    const place = this.before.find(span.writer, span.at);
    if (!place || span.bracket) return null;
    const { start, value } = place;
    const from = start + (value.shown ? span.at - value.at : 0);
    const { shown, forced, refit } = value;
    const owed = forced || refit !== null;
    return { from, to: shown ? from + span.size : from, shown, owed };
  }
  private gapAt(rank: number, known?: { rank: number; pos: Pos }): Pos {
    const { spans } = this.weave;
    for (let p = spans.below(rank); p; p = spans.below(p.key)) {
      if (p.key === known?.rank) return known.pos;
      if (p.value.bracket || this.moved.has(p.key)) continue;
      const old = this.old(p.value);
      if (old) return old.to;
    }
    return 0;
  }
  private commit(): void {
    const { weave } = this;
    const edits: Edit[] = this.removed.map(([from, to]) => ({ from, to }));
    const puts: Put[] = [];
    const filled: Array<Setting<Span>> = [];
    let known: { rank: number; pos: Pos } | undefined;
    for (const rank of [...this.dirty].sort((a, b) => a - b)) {
      const span = weave.spans.get(rank);
      if (!span || span.bracket) continue;
      const old = this.old(span);
      const was = old?.shown ? old : null;
      const carried = this.moved.has(rank);
      const written = this.rewritten.has(rank);
      if (was && span.shown && !carried) {
        known = { rank, pos: was.to };
        if (written) edits.push(...this.attrEdits(span, was.from));
        continue;
      }
      const pos = old && !carried ? old.from : this.gapAt(rank, known);
      known = { rank, pos: old && !carried ? old.to : pos };
      if (was) edits.push({ from: was.from, to: was.to });
      if (!span.shown) {
        if (!was) continue;
        const hidden = written
          ? this.written(span)
          : sliceTree(this.tree, was.from, was.to);
        filled.push([rank, { ...span, hidden }]);
        continue;
      }
      let put = puts.at(-1);
      if (put?.pos !== pos) puts.push((put = { pos, parts: [] }));
      const last = put.parts.at(-1);
      const pieces =
        was && !written ? null : (span.hidden ?? this.written(span));
      if (
        was &&
        !pieces &&
        last?.from &&
        !last.pieces &&
        last.to === was.from
      ) {
        last.to = was.to;
      } else {
        put.parts.push({
          pieces,
          from: was?.from ?? null,
          to: was?.to ?? span.size,
        });
      }
      if (span.hidden) filled.push([rank, { ...span, hidden: null }]);
    }
    // oxlint-disable-next-line unicorn/no-array-fill-with-reference-type -- weave.fill updates B-tree spans, not Array.prototype.fill
    weave.fill(filled);
    for (const { pos, parts } of puts) {
      const insert: Piece[] = [];
      const taken: Taken[] = [];
      let at = 0;
      for (const { pieces, from, to } of parts) {
        const size = to - (from ?? 0);
        const run = pieces ?? sliceTree(this.tree, must(from), to);
        // How a run is cut depends on past checkpoints, so its first text joins the one before either way.
        addPieces(insert, run.slice(0, 1));
        insert.push(...run.slice(1));
        if (from !== null) taken.push({ at, from, size });
        at += size;
      }
      edits.push({ from: pos, to: pos, insert, taken });
    }
    const ordered = inOrder(edits);
    if (ordered.length) {
      this.tree = applyEdits(this.tree, ordered, inlineGaps(this.schema));
      this.patches.push(ordered);
      const moved = this.unchecked.map(([from, to]) => {
        const ends = [mapEdits(ordered, from, -1), mapEdits(ordered, to, 1)];
        return [Math.min(...ends), Math.max(...ends)] as const;
      });
      this.unchecked = mergeRanges([...moved, ...changedRanges(ordered)]);
      this.structural ||= this.unchecked.some(([pos]) => this.emptied(pos));
    }
    this.before = weave;
    this.weave = this.ahead(weave);
    this.dirty.clear();
    this.moved.clear();
    this.rewritten.clear();
    this.removed = [];
  }
  private emptied(pos: Pos): boolean {
    const { node, content } = frameAt(this.tree, pos);
    if (content.size || !this.schema.isTextblock(node)) return false;
    const path = resolve(this.tree, pos).slice(0, -1);
    return path.some(({ node: outer }) => outer && isGenerated(outer.id));
  }
  private attrEdits(span: Span, start: Pos): Edit[] {
    const { writer, at, size } = span;
    const { refit } = must(this.before.find(writer, at)).value;
    const out: Edit[] = [];
    let from = start;
    for (const piece of birthOf(this.run, this.root, [writer, at, size])) {
      const to = from + pieceSize(piece);
      const attrs = attrsOf(this.run, span, piece, refit);
      if (attrs) {
        out.push({
          from,
          to,
          attrs,
          ...(!isTextPiece(piece) && { node: true }),
        });
      }
      from = to;
    }
    return out;
  }
  private repairHost(): LoomRepairHost {
    // oxlint-disable-next-line unicorn/no-this-assignment, typescript/no-this-alias -- exposes live Loom fields via getters on host interface
    const self = this;
    return {
      get run() {
        return self.run;
      },
      get root() {
        return self.root;
      },
      get schema() {
        return self.schema;
      },
      get near() {
        return Loom.near;
      },
      get first() {
        return self.first.weave;
      },
      get before() {
        return self.before;
      },
      get weave() {
        return self.weave;
      },
      get tree() {
        return self.tree;
      },
      get made() {
        return self.made;
      },
      set made(value) {
        self.made = value;
      },
      get dirty() {
        return self.dirty;
      },
      get moved() {
        return self.moved;
      },
      get rewritten() {
        return self.rewritten;
      },
      get removed() {
        return self.removed;
      },
      get cut() {
        return self.cut;
      },
      get unchecked() {
        return self.unchecked;
      },
      set unchecked(value) {
        self.unchecked = value;
      },
      get disputed() {
        return self.disputed;
      },
      set disputed(value) {
        self.disputed = value;
      },
      get unpaired() {
        return self.unpaired;
      },
      set unpaired(value) {
        self.unpaired = value;
      },
      get checking() {
        return self.checking;
      },
      set checking(value) {
        self.checking = value;
      },
      homeOf: (id) => self.homeOf(id),
      claimsOf: (span) => self.claimsOf(span),
      show: (span, rank, shown) => self.show(span, rank, shown),
      refresh: (rank) => self.refresh(rank),
      written: (span) => self.written(span),
      old: (span) => self.old(span),
      gapAt: (rank) => self.gapAt(rank),
      isOwed: (frame) => self.isOwed(frame),
      unmake: (rank) => self.unmake(rank),
      commit: () => self.commit(),
      isPast: (stroke) => self.isPast(stroke),
      isKept: (start) => self.isKept(start),
      isRevived: (start) => self.isRevived(start),
      was: (start) => self.was(start),
    };
  }
  finish(repair?: Repair): void {
    this.advance();
    if (this.structural) checkLoomGrammar(this.repairHost(), repair);
    this.unchecked = [];
    const { weave } = this;
    const old = this.run.floor?.lines[this.root]?.weave;
    const ownerOf = (writer: string, at: number) =>
      this.run.suggestionAt([writer, at])?.proposal;
    weave.join(
      [...this.cut].sort((a, b) => a - b),
      ({ writer, at }) =>
        old?.find(writer, at)?.value.at === at ||
        ownerOf(writer, at) !== ownerOf(writer, at - 1)
    );
    this.cut.clear();
    this.before = weave;
  }
  advance(): void {
    this.take();
    if (this.unpaired && !this.checking) pairLoom(this.repairHost());
    this.commit();
  }
  step(): void {
    this.take();
    this.commit();
  }
  private take(): void {
    const [walls, owing] = [0, 1].map((): Walls => ({
      below: new Map(),
      above: new Map(),
    })) as [Walls, Walls];
    const structural = [...this.dirty].some(
      (rank) => !this.isPrecise(rank, walls, owing)
    );
    this.structural ||= structural;
    this.unpaired ||= structural && !this.checking && !this.leavesPairs(walls);
  }
  private leavesPairs(walls: Walls): boolean {
    const { weave, before, tree } = this;
    const { spans } = weave;
    if (weave.debts.size || before.debts.size) return false;
    if (this.moved.size || this.removed.length) return false;
    const gone: Array<[Pos, Pos]> = [];
    let comes = false;
    let read = -Infinity;
    for (const rank of [...this.dirty].sort((a, b) => a - b)) {
      const span = spans.get(rank);
      if (!span || rank <= read) continue;
      const old = this.old(span);
      if (span.bracket) return false;
      if (span.shown === (old?.shown === true)) {
        const isText = span.hidden
          ? hidesText(span)
          : this.schema.isTextblock(frameAt(tree, must(old).from).node);
        if (!isText) return false;
      } else if (span.shown) {
        comes = true;
        const last = this.wholeFrom({ key: rank, value: span, start: 0 });
        if (last === null) return false;
        read = last;
        const isWithin = (key: number, side: keyof Walls) =>
          this.meetsWall(key, side, walls);
        if (isWithin(rank, 'below') && isWithin(last, 'above')) return false;
      } else if (gone.at(-1)?.[1] === must(old).from) {
        must(gone.at(-1))[1] = must(old).to;
      } else gone.push([must(old).from, must(old).to]);
    }
    return !(comes && gone.length) && this.keepsShells(gone);
  }
  private keepsShells(gone: readonly Range[]): boolean {
    const lost = new Map<Pos, number>();
    return gone.every(([from, to]) => {
      const { start, index, node, content } = frameAt(this.tree, from);
      const end = frameAt(this.tree, to);
      if (end.start !== start) return false;
      if (this.schema.isTextblock(node)) return true;
      const count = (lost.get(start) ?? 0) + end.index - index;
      lost.set(start, count);
      return count < content.count;
    });
  }
  private wholeFrom(first: Place): number | null {
    const old = this.old(first.value);
    const pos = old ? old.from : this.gapAt(first.key);
    const parent = frameAt(this.tree, pos).node?.type ?? null;
    const { writer } = first.value;
    let next = first.value.at;
    let depth = 0;
    for (const { key, value } of this.weave.spans.from(first.key)) {
      const { hidden, bracket, shown, at, size } = value;
      if (!hidden || bracket) return null;
      const contiguous = value.writer === writer && at === next;
      if (contiguous) next = at + size;
      else if (!hidesText(value)) return null;
      if (!shown && !hidesText(value)) return null;
      for (const piece of shown ? hidden : []) {
        const opens = isOpen(piece);
        if (isClose(piece)) depth -= 1;
        else if (depth === 0) {
          const type = opens ? piece.open.type : typeOf(piece);
          if (!holds(this.schema, parent, type as string)) return null;
        }
        if (opens) depth += 1;
        if (depth < 0) return null;
      }
      if (depth === 0) return key;
    }
    return null;
  }
  private isPrecise(rank: number, walls: Walls, owing: Walls): boolean {
    const span = this.weave.spans.get(rank);
    if (!span) return true;
    if (span.bracket || this.moved.has(rank)) return false;
    const old = this.old(span);
    if (old?.owed) return false;
    if (!span.shown && !old?.shown) {
      return hidesText(span);
    }
    const { debts } = this.weave;
    const isOwing = (side: keyof Walls) =>
      this.meets(rank, side, owing, ({ key }) => debts.get(key));
    if (debts.size && (isOwing('below') || isOwing('above'))) return false;
    const isWithin = (side: keyof Walls) => this.meetsWall(rank, side, walls);
    if (span.shown && isWithin('below') && isWithin('above')) return false;
    const pos = old ? old.from : this.gapAt(rank);
    const path = resolve(this.tree, pos);
    const frame = must(path.at(-1));
    const { node } = frame;
    if (!this.schema.isTextblock(node) || this.isOwed(frame)) return false;
    if (
      this.schema.corrections.some(
        ({ type, ignoresText }) =>
          !ignoresText && path.some((f) => f.node?.type === type)
      )
    ) {
      return false;
    }
    // Where blocks and text mix, a lone shell can stand in a text block too.
    if (old && frameAt(this.tree, old.to).start !== frame.start) return false;
    if (debts.size && this.isEmptied(frame)) return false;
    const { loop } = this.schema.matchOf(node);
    const types = this.schema.matchOf(node).next;
    return (
      loop !== 0 &&
      (span.hidden ?? []).every(
        (piece) =>
          isInline(this.schema, piece) && types.has(typeOf(piece as NodeJSON))
      )
    );
  }
  /** Whether a hidden shell is between this span and the next one that shows. */
  private meetsWall(rank: number, side: keyof Walls, walls: Walls): boolean {
    return this.meets(rank, side, walls, ({ value: { hidden } }) =>
      hidden?.some((piece) => isOpen(piece) || isClose(piece))
    );
  }
  /** Whether one of the spans up to the next one that shows, that one included, is what somebody looks for. */
  private meets(
    rank: number,
    side: keyof Walls,
    walls: Walls,
    isOne: (place: Place) => boolean | undefined
  ): boolean {
    const known = walls[side];
    const { spans } = this.weave;
    const passed = [rank];
    let answer = false;
    for (let at = spans[side](rank); at; at = spans[side](at.key)) {
      const { hidden, bracket } = at.value;
      answer = isOne(at) === true || known.get(at.key) === true;
      if (answer || known.has(at.key) || (!hidden && !bracket)) break;
      passed.push(at.key);
    }
    for (const key of passed) known.set(key, answer);
    return answer;
  }
  private isEmptied(frame: Frame): boolean {
    const [open, close] = [frame.start - 1, endOf(frame) - 1].map(
      (pos) => must(this.weave.positionOf(must(this.before.tokenAt(pos)))).pos
    );
    return (must(close) - must(open) === 1) !== (frame.content.size === 0);
  }
  private isOwed(frame: Frame): boolean {
    return [frame.start - 1, endOf(frame) - 1].some((pos) => {
      const { writer, forced } = must(this.before.spans.at(pos)).value;
      return writer === REPAIR || forced;
    });
  }
  drop(run: TokenRun): void {
    for (const rank of this.weave.isolate(run)) this.unmake(rank);
    this.structural = true;
    this.unpaired = true;
    this.disputed = true;
  }
  private unmake(rank: number): void {
    const old = this.old(must(this.weave.spans.get(rank)));
    if (old) this.removed.push([old.from, old.to]);
    this.weave.remove(rank);
    for (const set of [this.dirty, this.moved, this.cut]) set.delete(rank);
  }
  isKept(start: Pos): boolean {
    return (
      keepsOf(this.run.ops, must(this.before.spans.at(start)).value).length > 0
    );
  }
  isRevived(start: Pos): boolean {
    return this.claimsOf(must(this.before.spans.at(start)).value).length > 0;
  }
  was(start: Pos): ElementJSON | null {
    const token = must(this.before.tokenAt(start));
    const was = this.first.weave.positionOf(token);
    if (!was?.shown) return null;
    const frame = frameAt(this.first.tree, was.pos);
    return childBy(frame.content, frame.index).node as ElementJSON;
  }
  elementsAt(token: Token): readonly ElementJSON[] {
    const found = this.before.positionOf(token);
    if (!found?.shown) return [];
    return resolve(this.tree, found.pos + 1).flatMap(({ node }) => node ?? []);
  }
}
