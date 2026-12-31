import { admitOp } from '../engine/model/admit';
import { type Core, isOver, lineAt, recordOf } from '../engine/model/core';
import { isOn, proposalAt } from '../engine/model/dependencies';
import {
  type Piece,
  type RootId,
  isClose,
  isOpen,
  pieceSize,
  piecesSize,
  resolve,
} from '../engine/model/doc';
import { applyOp, refuseChanged } from '../engine/model/fold';
import { must } from '../engine/model/loom-helpers';
import {
  type Act,
  type Gap,
  type Op,
  type Token,
  type TokenRun,
  RefusedError,
  addRun,
  ownOp,
  partsOf,
} from '../engine/model/op';
import {
  type Trace,
  actsOf,
  carried,
  holdsAll,
  lostOf,
  nextTo,
  sizeIn,
  tipOf,
  traceOf,
  withHalves,
} from '../engine/model/trace';
import { REPAIR, type Span } from '../engine/model/weave';

/** The edits that a proposal holds. */
const heldBy = (core: Core, id: string): Set<string> =>
  new Set(
    [...(core.proposals.get(id)?.parts ?? [])].flatMap((part) =>
      isOn(core, part) ? [part.by] : []
    )
  );
/** Whether a span shows, and not only because a repair needs it. */
const isThere = ({ writer, bracket, shown, gone }: Span): boolean =>
  shown && !bracket && !gone.length && writer !== REPAIR;
/** An edit that could not be applied any more, so its author can decide about it. */
export interface Kept {
  readonly id: string;
  readonly code: string;
  /** The text it would have written. */
  readonly text: string;
  readonly op: Op;
}
const textIn = (piece: Piece): string => {
  if (isClose(piece)) return '';
  const { text, children } = (isOpen(piece) ? piece.open : piece) as {
    text?: string;
    children?: readonly Piece[];
  };
  return text ?? children?.map(textIn).join('') ?? '';
};
export const textOf = ({ acts }: Op): string =>
  acts
    .map((act) => {
      if (act.do === 'propose') return act.ops.map(textOf).join('');
      if (act.do === 'insert') return act.pieces.map(textIn).join('');
      return act.do === 'root'
        ? (act.children ?? []).map((node) => textIn(node as Piece)).join('')
        : '';
    })
    .join('');
/** Takes the numbers of an edit without its content, so later edits of the author keep theirs. */
export const emptied = ({ id, size }: Op, seen: number): Op =>
  ownOp({ id, size, seen, acts: [] });

/**
 * An edit for a document that went on without it. Settled content keeps its place under the name it always had, so the
 * edit mostly stays as it is. But it counts as made now, so it only names what an edit of now would. `from` is the
 * state it was made on, or a later one of its author. `passed` are the confirmed states that checkpoints have replaced
 * since, the last one at the end. They know what is gone without the edits that were on their way.
 */
export function relocate(
  op: Op,
  from: Core,
  to: Core,
  seen: number,
  passed: readonly Core[] = []
): Op {
  const place = new Relocation(from, to, op, seen, passed);
  const acts = op.acts.flatMap((act) => place.act(act));
  const known = (names: readonly string[] | undefined) =>
    names?.filter(
      (id) => place.ids.has(id) || to.proposals.get(id)?.status === 'pending'
    );
  const [saw, loose] = [known(op.saw), known(op.loose)];
  return ownOp({
    id: op.id,
    size: op.size,
    seen,
    ...(saw?.length && { saw }),
    ...(loose?.length && { loose }),
    acts,
  });
}
class Relocation {
  /** Proposals that this edit makes itself. */
  readonly ids = new Set<string>();
  readonly #from: Core;
  readonly #to: Core;
  readonly #op: Op;
  readonly #seen: number;
  readonly #passed: readonly Core[];
  /** Elements that this edit makes. */
  readonly #own: ReadonlySet<string>;
  readonly #roots = new Set<RootId>();
  constructor(
    from: Core,
    to: Core,
    op: Op,
    seen: number,
    passed: readonly Core[]
  ) {
    [this.#from, this.#to, this.#op, this.#seen] = [from, to, op, seen];
    this.#passed = passed;
    const pieces = op.acts.flatMap((act) =>
      act.do === 'insert' ? act.pieces : []
    );
    this.#own = new Set(
      pieces.flatMap((piece) =>
        isOpen(piece) ? [piece.open.id as string] : []
      )
    );
  }
  act(act: Act): readonly Act[] {
    const from = this.#from;
    const to = this.#to;
    const seen = this.#seen;
    switch (act.do) {
      case 'record': {
        return [act];
      }
      case 'switch': {
        const here = act.ops.filter((id) => recordOf(to.ops, id));
        const settled = act.ops.filter((id) => !recordOf(to.ops, id));
        const acts = settled.flatMap((id) => {
          const source = this.#last((core) => recordOf(core.ops, id) !== null);
          const trace = traceOf(source ?? from, id, act.on);
          if (!trace) throw new RefusedError('expired', `"${id}" is settled`);
          return this.#steps(trace);
        });
        return here.length ? [...acts, { ...act, ops: here }] : acts;
      }
      case 'propose': {
        this.ids.add(act.proposal);
        const ops = act.ops.map((inner) => {
          const next = relocate(inner, from, to, seen, this.#passed);
          const saw = inner.saw?.filter(
            (id) => id === act.proposal || next.saw?.includes(id)
          );
          return saw?.length ? ownOp({ ...next, saw }) : next;
        });
        return [{ ...act, ops }];
      }
      case 'decide': {
        for (const id of act.proposals) {
          const now = to.proposals.get(id);
          if (!now) {
            throw new RefusedError('expired', `Proposal "${id}" is settled`, [
              id,
            ]);
          }
          // The decision was about what its author had read. A checkpoint may have forgotten what was taken back since.
          const [was, is] = [from, to].map((core) => heldBy(core, id)) as [
            Set<string>,
            Set<string>,
          ];
          if (was.size !== is.size || [...was].some((part) => !is.has(part))) {
            throw new RefusedError('grown', `"${id}" has changed since then`, [
              id,
            ]);
          }
        }
        return [act];
      }
      case 'root': {
        if (act.children) this.#roots.add(act.root);
        else if (!Object.hasOwn(to.doc.roots, act.root)) {
          this.#lose();
          return [];
        }
        return [act];
      }
      default:
    }
    const { root } = act;
    if (this.#roots.has(root)) return [act];
    const line = to.lines[root];
    if (!line || !Object.hasOwn(to.doc.roots, root)) {
      throw new RefusedError('missing', `No root "${root}"`);
    }
    if (act.do === 'guard') return [act];
    if (act.do === 'insert') return this.#insert(act);
    if (act.do === 'move') {
      // What was hidden at an end inside one can be gone, and the rest stands together then.
      const units = act.units
        .map((unit) =>
          unit.every((token) => this.#isHere(root, token))
            ? unit
            : [must(unit[0]), must(unit.at(-1))]
        )
        .filter((unit) => unit.every((token) => this.#isHere(root, token)));
      if (units.length !== act.units.length) this.#lose();
      if (!units.length) return [];
      return [{ ...act, units, gap: this.#gap(root, act.gap) }];
    }
    if (act.do === 'keep') {
      if (act.lost) return this.#steps([{ act }]);
      const source = this.#sourceOf(root, act.runs);
      const runs = act.runs.flatMap((run) => this.#here(root, run));
      if (!source || sizeIn(runs) === sizeIn(act.runs)) {
        return runs.length ? [{ ...act, runs }] : [];
      }
      const lost = lostOf(source, root, withHalves(source, root, act.runs));
      return this.#steps([{ act: { ...act, lost } }]);
    }
    const runs = act.runs.flatMap((run) => this.#here(root, run));
    const isName = act.do === 'write' && act.writes.id;
    if (!isName && sizeIn(runs) !== sizeIn(act.runs)) this.#lose();
    if (act.do === 'write') {
      return runs.length ? [{ ...act, runs }] : [];
    }
    const joins = act.joins?.filter((pair) =>
      pair.every((token) => this.#isHere(root, token))
    );
    const { joins: _, ...rest } = act;
    return runs.length
      ? [{ ...rest, runs, ...(joins?.length && { joins }) }]
      : [];
  }
  /** Part of what the edit is about is gone. For a suggestion that is the end of it, because the rest means something else. */
  #lose(): void {
    if (this.#op.saw) refuseChanged();
  }
  readonly #steps = (traces: readonly Trace[]): readonly Act[] =>
    actsOf(
      this.#to,
      traces.map((trace) =>
        carried(
          trace,
          partsOf(this.#op.id)[0],
          this.#from,
          this.#to,
          this.#sourceOf
        )
      ),
      this.#op.id
    );
  /** The last confirmed state that still knew something. */
  #last(knows: (core: Core) => boolean): Core | undefined {
    return [...this.#passed, this.#to].findLast(knows);
  }
  readonly #sourceOf = (root: RootId, runs: readonly TokenRun[]) =>
    this.#last((core) => holdsAll(core, root, runs));
  #isOwn(token: Token): boolean {
    const [writer, clock] = partsOf(this.#op.id);
    return (
      token[0] === writer &&
      token[1] >= clock &&
      token[1] < clock + this.#op.size
    );
  }
  #isWaiting(token: Token): boolean {
    return (
      this.#isOwn(token) || proposalAt(this.#to.suggested, ...token) !== null
    );
  }
  #isHere(root: RootId, token: Token): boolean {
    const found = this.#to.lines[root]?.weave.find(...token);
    return (
      this.#isWaiting(token) ||
      (found != null && !isOver(this.#to, root, found.value))
    );
  }
  /** The parts of a run that are somewhere in this document. */
  #here(root: RootId, [writer, first, size]: TokenRun): TokenRun[] {
    const out: TokenRun[] = [];
    const { weave } = must(this.#to.lines[root]);
    for (let at = first; at < first + size;) {
      const found = weave.find(writer, at);
      if (!found) {
        if (this.#isWaiting([writer, at])) addRun(out, [writer, at, 1]);
        at += 1;
        continue;
      }
      const end = Math.min(first + size, found.value.at + found.value.size);
      if (!isOver(this.#to, root, found.value)) {
        addRun(out, [writer, at, end - at]);
      }
      at = end;
    }
    return out;
  }
  /** Half of a split says nothing without the block that it split, so it goes when that block is gone. */
  #insert(act: Extract<Act, { do: 'insert' }>): Act[] {
    const { root, pieces } = act;
    const gap = this.#gap(root, act.gap);
    const isLost = (piece: Piece) => {
      const line = isOpen(piece) || isClose(piece) ? piece.line : undefined;
      return line !== undefined && !this.#own.has(line);
    };
    if (!pieces.some(isLost)) return [{ ...act, gap }];
    const around = this.#around(root, gap.after);
    if (
      !around ||
      pieces.every(
        (piece) =>
          !isLost(piece) || around.has((piece as { line: string }).line)
      )
    ) {
      return [{ ...act, gap }];
    }
    const out: Act[] = [];
    let kept: Piece[] = [];
    let { at } = act;
    for (const piece of [...pieces, null]) {
      if (piece && !isLost(piece)) kept.push(piece);
      else if (kept.length) {
        out.push({ ...act, gap, at: at - piecesSize(kept), pieces: kept });
        kept = [];
      }
      at += piece ? pieceSize(piece) : 0;
    }
    return out;
  }
  /** Lines of the elements around a place, or null when this edit makes the place itself. */
  #around(root: RootId, after: Token | null): ReadonlySet<string> | null {
    if (after && (this.#isWaiting(after) || this.#isKept(root, after))) {
      return null;
    }
    const { tree, weave } = must(this.#to.lines[root]);
    const place = after && weave.positionOf(after);
    const out = new Set<string>();
    for (const { node, content, start } of resolve(
      tree,
      place ? place.pos + Number(place.shown) : 0
    )) {
      if (!node) continue;
      for (const pos of [start - 1, start + content.size]) {
        const token = weave.tokenAt(pos);
        if (token && token[0] !== REPAIR) {
          out.add(lineAt(this.#to, root, token));
        }
      }
    }
    return out;
  }
  /** The place of a gap, as an edit names it that is made today: next to something that shows. */
  #gap(root: RootId, was: Gap): Gap {
    const [after, before] = [
      this.#end(root, was.after, -1),
      this.#end(root, was.before, 1),
    ];
    const isLeft = after !== null && this.#isLive(root, after);
    if (this.#op.saw && (after || before)) {
      // Whatever came into the gap has to stay in it, so that the decision finds it.
      if (!isLeft && !(before && this.#isLive(root, before))) this.#lose();
      return { after, before };
    }
    if (
      (!after && !before) ||
      (isLeft &&
        (this.#isWaiting(after) || (before && this.#isLive(root, before))))
    ) {
      return { after, before };
    }
    if (isLeft) return { after, before: this.#beside(root, after, 1) };
    if (before && this.#isWaiting(before)) return { after, before };
    const { weave } = must(this.#to.lines[root]);
    const isRight = before !== null && this.#isLive(root, before);
    const from = must(isRight ? before : (after ?? before));
    let place = weave.spans.below(must(weave.find(...from)).key);
    while (place && !isThere(place.value)) place = weave.spans.below(place.key);
    const next = place && tipOf(place.value, -1);
    return { after: next, before: this.#beside(root, next, 1) };
  }
  #isLive(root: RootId, token: Token): boolean {
    if (this.#isWaiting(token)) return true;
    const found = must(this.#to.lines[root]).weave.find(...token);
    return (
      found !== null && (isThere(found.value) || this.#isKept(root, token))
    );
  }
  /** Whether this edit itself brings a token back. */
  #isKept(root: RootId, [writer, at]: Token): boolean {
    return this.#op.acts.some(
      (act) =>
        act.do === 'keep' &&
        act.root === root &&
        act.runs.some(
          ([name, first, size]) =>
            name === writer && at >= first && at < first + size
        )
    );
  }
  /** The next token that has a lasting place. */
  #beside(root: RootId, token: Token | null, step: -1 | 1): Token | null {
    const { weave } = must(this.#to.lines[root]);
    const place = token && weave.find(...token);
    if (token && place) {
      const at = token[1] + step;
      if (at >= place.value.at && at < place.value.at + place.value.size) {
        return this.#lasting(root, [token[0], at], step);
      }
    }
    const next = place ? nextTo(weave, place.key, step) : weave.spans.first();
    return next && this.#lasting(root, tipOf(next.value, step), step);
  }
  /** One end of a gap, at the closest place that this document still names. */
  #end(root: RootId, token: Token | null, step: -1 | 1): Token | null {
    if (!token || this.#isWaiting(token)) return token;
    const now = must(this.#to.lines[root]).weave;
    if (now.find(...token) !== null) return this.#lasting(root, token, step);
    // It came from an edit that was given up. The state of its author knows what stood next to it.
    const then = this.#from.lines[root]?.weave;
    if (!then) return null;
    let place = then.find(...token);
    while (place) {
      place = nextTo(then, place.key, step);
      if (!place || place.value.bracket || place.value.writer === REPAIR) {
        continue;
      }
      const near = tipOf(place.value, step);
      if (now.find(...near) !== null) return this.#lasting(root, near, step);
    }
    return null;
  }
  /** The closest token from here on that an edit can name. */
  #lasting(root: RootId, token: Token, step: -1 | 1): Token | null {
    const { weave } = must(this.#to.lines[root]);
    let place = weave.find(...token);
    let near = token;
    while (
      place &&
      (place.value.bracket ||
        place.value.writer === REPAIR ||
        isOver(this.#to, root, place.value))
    ) {
      place = nextTo(weave, place.key, step);
      if (place) near = tipOf(place.value, step);
    }
    return place && near;
  }
}
/** Checks and applies an edit the way the authority does. */
export function admitted(core: Core, op: Op): Core {
  admitOp(core, op);
  return applyOp(core, op).core;
}
