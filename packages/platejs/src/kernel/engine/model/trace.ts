import { META_RECORD_KEY } from './bridge';
import {
  type Core,
  type OpRecord,
  birthOf,
  claimsOf,
  factOf,
  homeOf,
  isOver,
  lineAt,
  mateOf,
  namesOf,
  recordAt,
  recordOf,
  writeOf,
} from './core';
import { submittedAt } from './dependencies';
import {
  type Piece,
  type RootId,
  boundariesIn,
  isClose,
  isOpen,
  isTextPiece,
  pieceSize,
  piecesSize,
  rangeError,
  same,
  slicePieces,
  sliceTree,
} from './doc';
import { homeAt, lineOf, must, partnerOf } from './loom-helpers';
import {
  type Act,
  type Gap,
  type Join,
  type Lost,
  type Token,
  type TokenRun,
  type Write,
  addRun,
  idOf,
  partsOf,
} from './op';
import type { Props } from './tree';
import {
  type Place,
  type Span,
  type Weave,
  BRACKET,
  REPAIR,
  SETTLED,
  UNDONE,
  nextTo,
} from './weave';

/** The part of a run that one span holds. */
export function meet(
  [, first, size]: TokenRun,
  { writer, at, size: length }: Span
): TokenRun {
  const from = Math.max(first, at);
  return [writer, from, Math.min(first + size, at + length) - from];
}
/** The token of a span that comes first on the way there. */
export const tipOf = ({ writer, at, size }: Span, step: -1 | 1): Token => [
  writer,
  step < 0 ? at + size - 1 : at,
];

type ActOf<K extends Act['do']> = Extract<Act, { do: K }>;
/** When an operation came to be on or off as it is. */
const turnedAt = ({ order, turned }: OpRecord): number =>
  turned?.order ?? order;
/** Content that can come back, and what it stood next to when it went. That can be back before it is. */
interface Kept extends Lost {
  readonly beside?: Gap;
}
/** One step that switches an operation without the log. It names tokens, so it outlasts a checkpoint. */
export interface Trace {
  readonly act: Act;
  /** For a value: what has to stand there still. Somebody's later value stays. */
  readonly was?: unknown;
}
type Counts = (token: Token, span: Span) => boolean;
/** Whether an edit on a state can name a token. */
const isNamed =
  (core: Core, root: RootId): Counts =>
  (token) => {
    const found = core.lines[root]?.weave.find(...token);
    return found != null && !isOver(core, root, found.value);
  };
/**
 * The next token from a place on that counts. What a move brought there does not, because it can go again. `isOutside`
 * says that the way there leaves a moved element.
 */
function nearest(
  weave: Weave,
  start: Place | null,
  step: -1 | 1,
  counts: Counts
): readonly [token: Token | null, isOutside: boolean] {
  let isOutside = false;
  for (let place = start; place; place = nextTo(weave, place.key, step)) {
    const { bracket, writer, at } = place.value;
    if (bracket?.side === 'away') {
      const other = must(weave.find(writer, partnerOf(at)));
      if (bracket.end === step > 0) isOutside = true;
      // Another move can have taken the far end along, and then it is behind.
      else if (other.key > place.key === step > 0) place = other;
    } else if (!bracket && writer !== REPAIR) {
      const token = tipOf(place.value, step);
      if (counts(token, place.value)) return [token, isOutside];
    }
  }
  return [null, true];
}
/** A gap between two tokens. One that is outside a moved element only counts when both are. */
const gapOf = (...ends: ReadonlyArray<ReturnType<typeof nearest>>): Gap => {
  const isInside = ends.some(([, isOutside]) => !isOutside);
  const [after = null, before = null] = ends.map(([token, isOutside]) =>
    isInside && isOutside ? null : token
  );
  return { after, before };
};
/** A gap as an edit on another state can name it. */
function regap(
  from: Core,
  to: Core,
  root: RootId,
  { after, before }: Gap
): Gap {
  const weave = from.lines[root]?.weave;
  const counts = isNamed(to, root);
  const end = (token: Token | null, step: -1 | 1) => {
    let place = (token && weave?.find(...token)) ?? null;
    if (!token || !weave || !place) return [null, true] as const;
    let isMoved = false;
    for (;;) {
      const near = nextTo(weave, place.key, step < 0 ? 1 : -1);
      const bracket = near?.value.bracket;
      if (bracket?.side !== 'away' || bracket.end !== step < 0) break;
      // It has gone there from this gap, which stays where it was.
      place = must(weave.find(BRACKET, homeAt(must(near).value.at)));
      isMoved = true;
    }
    if (!isMoved && counts(token, place.value)) return [token, false] as const;
    return nearest(weave, place, step, counts);
  };
  return gapOf(end(after, -1), end(before, 1));
}
/**
 * Hidden runs with the other halves of splits that they have only one half of. A checkpoint drops both, and neither
 * says anything alone.
 */
export function withHalves(
  core: Core,
  root: RootId,
  runs: readonly TokenRun[]
): readonly TokenRun[] {
  const { weave } = must(core.lines[root]);
  const out = [...runs];
  for (const run of runs) {
    for (const place of weave.within(run)) {
      const { value } = place;
      if (value.shown) continue;
      const part = meet(run, value);
      const [writer] = part;
      let [, next] = part;
      for (const piece of contentAt(core, root, place, part)) {
        const token = [writer, next] as const;
        next += pieceSize(piece);
        if (!isOpen(piece) && !isClose(piece)) continue;
        const names = namesOf(core, claimsOf(core.ops, value), token);
        for (const name of names) {
          const mate = mateOf(core, name, token);
          if (!mate) continue;
          const other = partsOf(mate);
          const half = weave.find(...other)?.value;
          if (!half || half.shown) continue;
          // What somebody else deleted too stays deleted.
          const isOwn = namesOf(core, claimsOf(core.ops, half), other).every(
            (each) => names.includes(each)
          );
          const isSplit = lineOf(piece) === lineAt(core, root, other);
          if (isOwn && isSplit && !includes(out, other)) {
            out.push([...other, 1]);
          }
        }
      }
    }
  }
  return out;
}
export const includes = (
  runs: readonly TokenRun[],
  [writer, at]: Token
): boolean =>
  runs.some(
    ([name, first, size]) => name === writer && at >= first && at < first + size
  );
/** What is left of units that move. What was hidden at an end inside one can be gone, and the rest stands together then. */
export const unitsHere = (
  units: ReadonlyArray<readonly Token[]>,
  isHere: (token: Token) => boolean
): ReadonlyArray<readonly Token[]> =>
  units
    .map((unit) =>
      unit.every(isHere) ? unit : [must(unit[0]), must(unit.at(-1))]
    )
    .filter((unit) => unit.every(isHere));
/** The content of some runs, one part for each place, between tokens that an edit on the state `to` can name. */
export function lostOf(
  core: Core,
  root: RootId,
  runs: readonly TokenRun[],
  to = core,
  since = Infinity
): readonly Kept[] {
  const { ops } = core;
  const weave = must(core.lines[root]).weave.fork();
  for (const run of runs) weave.isolate(run);
  const isHere = isNamed(to, root);
  /** Whether a token showed when the content went. */
  const showed: Counts = (token, { shown, gone }) =>
    shown ||
    gone.every((claim) => {
      const record =
        claim === UNDONE ? recordAt(ops, token) : recordOf(ops, claim);
      return record !== null && turnedAt(record) > since;
    });
  const parts: Array<{
    first: Place;
    last: Place;
    runs: TokenRun[];
    pieces: Piece[];
  }> = [];
  for (const place of runs
    .flatMap((run) => [...weave.within(run)])
    .sort((a, b) => a.key - b.key)) {
    const { writer, at, size } = place.value;
    if (writer === REPAIR) continue;
    let part = parts.at(-1);
    for (
      let near = part && nextTo(weave, part.last.key, 1);
      near && near.key !== place.key;
      near = nextTo(weave, near.key, 1)
    ) {
      const { value } = near;
      const token = tipOf(value, 1);
      if (value.bracket || isHere(token, value) || showed(token, value)) {
        part = undefined;
        break;
      }
    }
    if (!part) {
      parts.push((part = { first: place, last: place, runs: [], pieces: [] }));
    }
    part.last = place;
    addRun(part.runs, [writer, at, size]);
    part.pieces.push(...contentAt(core, root, place, [writer, at, size]));
  }
  return parts.map(({ first, last, ...part }) => {
    const [left, right] = [
      nextTo(weave, first.key, -1),
      nextTo(weave, last.key, 1),
    ];
    const between = (counts: Counts) =>
      gapOf(nearest(weave, left, -1, counts), nearest(weave, right, 1, counts));
    return { ...part, gap: between(isHere), beside: between(showed) };
  });
}
export const sizeIn = (runs: readonly TokenRun[]): number =>
  runs.reduce((sum, run) => sum + run[2], 0);
/** The last state that says what some content was, if there is one. */
type Source = (root: RootId, runs: readonly TokenRun[]) => Core | undefined;
/** Whether every token of some runs is in a state, also hidden. */
export const holdsAll = (
  { lines }: Core,
  root: RootId,
  runs: readonly TokenRun[]
): boolean =>
  runs.every(([writer, at, size]) => {
    const found = [...(lines[root]?.weave.within([writer, at, size]) ?? [])];
    let end = at;
    for (const { value } of found) {
      if (value.at > end) return false;
      end = value.at + value.size;
    }
    return end >= at + size;
  });
/** What nobody but one writer has deleted. What somebody else deleted too stays deleted. */
const ownIn = (
  core: Core,
  root: RootId,
  runs: readonly TokenRun[],
  owner: string
): TokenRun[] => {
  const out: TokenRun[] = [];
  for (const run of runs) {
    for (const { value } of must(core.lines[root]).weave.within(run)) {
      const [writer, at, size] = meet(run, value);
      const names = namesOf(core, claimsOf(core.ops, value), [writer, at]);
      const isOwn = names.every((name) => {
        const id = name.startsWith(UNDONE) ? name.slice(1) : name;
        return SETTLED.includes(id) || partsOf(id)[0] === owner;
      });
      if (isOwn) addRun(out, [writer, at, size]);
    }
  }
  return out;
};
/** The same steps of one writer for another state. The places they name can be gone there. */
export const carried = (
  trace: Trace,
  writer: string,
  from: Core,
  to: Core,
  sourceOf: Source = () => from
): Trace => {
  const { act } = trace;
  if (!('root' in act)) return trace;
  const { root } = act;
  if ('gap' in act) {
    return { ...trace, act: { ...act, gap: regap(from, to, root, act.gap) } };
  }
  if (act.do !== 'keep' || !act.lost) return trace;
  const lost = act.lost.flatMap((part): readonly Kept[] => {
    const source = sourceOf(root, part.runs);
    if (!source || !holdsAll(source, root, part.runs)) {
      return [{ ...part, gap: regap(from, to, root, part.gap) }];
    }
    const own = ownIn(source, root, part.runs, writer);
    const now = lostOf(source, root, own, to);
    const [first, last] = [now[0], now.at(-1)];
    if (!first || !last) return [];
    const gap =
      source === from
        ? { after: first.gap.after, before: last.gap.before }
        : regap(from, to, root, part.gap);
    const runs = now.flatMap((each) => each.runs);
    return [
      { ...part, gap, runs, pieces: now.flatMap(({ pieces }) => pieces) },
    ];
  });
  const runs = lost.flatMap((part) => part.runs);
  return { ...trace, act: { ...act, runs, lost } };
};
/** Where content goes back: beside what it stood next to when it went, once that is back, and else into its gap. */
function placeOf(
  core: Core,
  root: RootId,
  { gap, beside }: Kept,
  isBack: (token: Token) => boolean
): Gap {
  const { weave } = must(core.lines[root]);
  const { after, before } = regap(core, core, root, gap);
  const posOf = (token: Token | null) => token && weave.positionOf(token);
  const [low, high] = [posOf(after)?.pos ?? 0, posOf(before)?.pos ?? Infinity];
  const isNear = (token: Token | null | undefined): token is Token => {
    if (!token) return false;
    const { shown, pos } = posOf(token) ?? { shown: false, pos: 0 };
    return (shown && low <= pos && pos <= high) || isBack(token);
  };
  if (isNear(beside?.before)) return { after: null, before: beside.before };
  if (isNear(beside?.after)) return { after: beside.after, before: null };
  return before ? { after: null, before } : { after, before };
}

/** What the tokens of a run are now, with the line of each lone open and close. */
function contentAt(
  core: Core,
  root: RootId,
  { value, start }: Place,
  [writer, at, size]: TokenRun
) {
  const from = at - value.at;
  const pieces = value.shown
    ? sliceTree(must(core.lines[root]).tree, start + from, start + from + size)
    : slicePieces(must(value.hidden), from, from + size);
  let next = at;
  return pieces.map((piece): Piece => {
    const token: Token = [writer, next];
    next += pieceSize(piece);
    if (!isOpen(piece) && !isClose(piece)) return piece;
    const line = lineAt(core, root, token);
    const claims = namesOf(core, claimsOf(core.ops, value), token);
    const { mates = {}, ...rest } = factOf(core, token, line, claims);
    // Whatever hid it, a checkpoint has settled that when it comes back.
    const [mate] = Object.values(mates);
    const fact = {
      ...rest,
      ...(mate && { mates: { [must(SETTLED[0])]: mate } }),
    };
    const more = Object.keys(fact).length > 0 && { fact };
    if (isClose(piece)) return { close: true, line, ...more };
    const { open } = piece;
    return { open, ...(line !== open.id && { line }), ...more };
  });
}
/** Boundaries inside a run of tokens, by name. */
function joinsIn(runs: readonly TokenRun[], pieces: readonly Piece[]): Join[] {
  const nameOf = (offset: number): Token => {
    let rest = offset;
    for (const [writer, at, size] of runs) {
      if (rest < size) return [writer, at + rest];
      rest -= size;
    }
    return rangeError('There is no such token');
  };
  return boundariesIn(pieces).map(([close, open]) => [
    nameOf(close),
    nameOf(open),
  ]);
}
class Tracer {
  readonly #core: Core;
  readonly #record: OpRecord;
  constructor(core: Core, record: OpRecord) {
    [this.#core, this.#record] = [core, record];
  }
  /** Parts of some runs that `isOwn` picks, and what they are. */
  #take(
    root: RootId,
    runs: readonly TokenRun[],
    isOwn: (span: Span) => boolean
  ) {
    const found: TokenRun[] = [];
    const pieces: Piece[] = [];
    const { weave } = must(this.#core.lines[root]);
    for (const whole of runs) {
      for (const place of weave.within(whole)) {
        const { value } = place;
        if (value.writer === REPAIR || !isOwn(value)) continue;
        const run = meet(whole, value);
        pieces.push(...contentAt(this.#core, root, place, run));
        addRun(found, run);
      }
    }
    return { runs: found, pieces };
  }
  hide(
    root: RootId,
    runs: readonly TokenRun[],
    isOwn = (_: Span) => true
  ): Trace[] {
    const taken = this.#take(root, runs, isOwn);
    if (!taken.runs.length) return [];
    const joins = joinsIn(taken.runs, taken.pieces);
    return [
      {
        act: {
          do: 'delete',
          root,
          runs: taken.runs,
          ...(joins.length && { joins }),
        },
      },
    ];
  }
  /** Tokens that only one claim hides, or would hide. What somebody else deleted too stays deleted. */
  show(root: RootId, runs: readonly TokenRun[], claim?: string): Trace[] {
    const core = this.#core;
    const record = this.#record;
    const { ops } = core;
    const isOwn = (span: Span) =>
      claim === undefined ||
      claimsOf(ops, span).every((name) => name === claim);
    const { runs: kept } = this.#take(root, runs, isOwn);
    if (!kept.length) return [];
    const all = withHalves(core, root, kept);
    const lost = lostOf(core, root, all, core, turnedAt(record));
    return [{ act: { do: 'keep', root, runs: kept, lost } }];
  }
  /** Values that the operation wrote, and those from before it where its own still count. */
  write(act: ActOf<'write'>, index: number, on: boolean): Trace[] {
    const core = this.#core;
    const record = this.#record;
    const { ops, suggested } = core;
    const { weave } = must(core.lines[act.root]);
    const own = `${record.op.id}#${index}`;
    const out: Trace[] = [];
    for (const run of [...act.runs, ...(record.extra[index] ?? [])]) {
      for (const { value } of weave.within(run)) {
        if (value.writer === REPAIR) continue;
        const part = meet(run, value);
        for (const [name, write] of Object.entries(act.writes)) {
          if (!('to' in write)) return out;
          const others = value.writes
            .flatMap((each) => {
              const found = each === own ? null : writeOf(ops, each);
              const other = found?.act.writes[name];
              if (!found?.record.on || !other || found.act.node !== act.node) {
                return [];
              }
              return [
                { order: submittedAt(suggested, found.record), write: other },
              ];
            })
            .sort((a, b) => a.order - b.order);
          const mine = submittedAt(suggested, record);
          if (others.some(({ order }) => order > mine)) continue;
          const last: Write | undefined = others.at(-1)?.write;
          const [birth] = birthOf(core, act.root, part);
          const props = (birth && isOpen(birth) ? birth.open : birth) as Props;
          const before = last && 'to' in last ? last.to : props[name];
          const [to, was] = on ? [write.to, before] : [before, write.to];
          const next = {
            ...act,
            runs: [part],
            writes: { [name]: { to: to ?? null } },
          };
          out.push({ act: next, was: was ?? null });
        }
      }
    }
    return out;
  }
  move(act: ActOf<'move'>, index: number, on: boolean): Trace[] {
    if (on) return [{ act }];
    const { weave } = must(this.#core.lines[act.root]);
    const move = this.#record.moves[index];
    if (!move) return [];
    const near = (number: number, step: -1 | 1): Token | null => {
      let place = weave.find(BRACKET, number);
      while (place && (place.value.bracket || place.value.writer === REPAIR)) {
        place = nextTo(weave, place.key, step);
      }
      return place && tipOf(place.value, step);
    };
    const [first, last] = [must(move.parts[0]), must(move.parts.at(-1))];
    const gap: Gap = { after: near(first[0], -1), before: near(last[1], 1) };
    return [{ act: { ...act, gap } }];
  }
  setRecord(act: ActOf<'record'>, on: boolean): Trace[] {
    if (on) return [{ act }];
    const { base, records } = this.#core;
    const line = records.get(act.id);
    const { id } = this.#record.op;
    const at = line?.writes.findIndex(([op]) => op === id) ?? -1;
    if (!line || at < 0) return [];
    const live = line.writes
      .slice(0, at)
      .filter(([op]) => recordOf(this.#core.ops, op)?.on);
    const first = base.doc.records[act.id] ?? null;
    if (act.id !== META_RECORD_KEY) {
      return [
        {
          act: { ...act, value: live.length ? must(live.at(-1))[1] : first },
          was: act.value,
        },
      ];
    }
    const past: Record<string, unknown> = Object.fromEntries(
      Object.entries((first ?? {}) as Props).map(([name, value]) => [
        name,
        [value],
      ])
    );
    for (const [, patch] of live) Object.assign(past, patch);
    return Object.entries(act.value as Props).map(([name, value]) => ({
      act: { ...act, value: { [name]: past[name] ?? null } },
      was: { [name]: value },
    }));
  }
}
/**
 * Steps that switch an operation on or off by the names of its tokens, for when a checkpoint has forgotten it. Null when
 * only the log could do it: a decision, a suggestion, or a whole root.
 */
export function traceOf(
  core: Core,
  id: string,
  on: boolean
): readonly Trace[] | null {
  const record = recordOf(core.ops, id);
  if (!record) return null;
  const { op } = record;
  const [writer, clock] = partsOf(op.id);
  const tracer = new Tracer(core, record);
  const out: Trace[] = [];
  for (const [index, act] of on
    ? op.acts.entries()
    : [...op.acts.entries()].reverse()) {
    if (act.do === 'guard') continue;
    if (
      act.do === 'propose' ||
      act.do === 'decide' ||
      act.do === 'switch' ||
      act.do === 'root'
    ) {
      return null;
    }
    if (act.do === 'record') out.push(...tracer.setRecord(act, on));
    else if (!core.lines[act.root]) return null;
    else if (act.do === 'insert') {
      const runs = [[writer, clock + act.at, piecesSize(act.pieces)] as const];
      out.push(
        ...(on
          ? tracer.show(act.root, runs, UNDONE)
          : tracer.hide(act.root, runs))
      );
    } else if (act.do === 'delete') {
      out.push(
        ...(on
          ? tracer.hide(act.root, act.runs)
          : tracer.show(act.root, act.runs, op.id))
      );
    } else if (act.do === 'keep') {
      const isHeld = ({ gone }: Span) => gone.length > 0;
      out.push(
        ...(on
          ? tracer.show(act.root, act.runs)
          : tracer.hide(act.root, act.runs, isHeld))
      );
    } else if (act.do === 'write') out.push(...tracer.write(act, index, on));
    else out.push(...tracer.move(act, index, on));
  }
  return out;
}
/** Content to put back, with new ids where others have the old ones now. */
function renamed(core: Core, { pieces }: Lost, id: string): readonly Piece[] {
  let count = 0;
  const rename = <T extends Props>(node: T): T => {
    const children = node.children as readonly Props[] | undefined;
    const next = children ? { ...node, children: children.map(rename) } : node;
    const home =
      typeof node.id === 'string' ? homeOf(core, node.id) : undefined;
    if (!home || !core.lines[home.root]?.weave.positionOf(home.token)?.shown) {
      return next;
    }
    count += 1;
    return { ...next, id: `${id}.was${count}` };
  };
  return pieces.map((piece): Piece => {
    if (isClose(piece)) return piece;
    if (!isOpen(piece)) return rename(piece as Props) as unknown as Piece;
    const open = rename(piece.open);
    return open === piece.open
      ? piece
      : { line: piece.open.id as string, ...piece, open };
  });
}
/** The steps as acts for the document as it is now, in the operation `id`. */
export function actsOf(
  core: Core,
  traces: readonly Trace[],
  id: string
): Act[] {
  const canName = (root: RootId, { value }: Place) =>
    !isOver(core, root, value);
  /** What this operation has put back so far. */
  const back: TokenRun[] = [];
  const isBack = (token: Token) => includes(back, token);
  return traces.flatMap(({ act, was }): Act[] => {
    if (act.do === 'record') {
      const now = core.doc.records[act.id] as Props | undefined;
      if (act.id !== META_RECORD_KEY) {
        return same(now ?? null, was ?? null) ? [act] : [];
      }
      return Object.entries((was ?? {}) as Props).every(([name, held]) =>
        same(now?.[name] ?? null, Array.isArray(held) ? held[0] : null)
      )
        ? [act]
        : [];
    }
    if (!('root' in act) || !core.lines[act.root]) return [];
    const { weave, tree } = must(core.lines[act.root]);
    if (act.do === 'write') {
      const [name] = Object.keys(act.writes) as [string];
      const runs = act.runs.flatMap((run) =>
        [...weave.within(run)].flatMap(({ value, start }): TokenRun[] => {
          const [, at, size] = meet(run, value);
          if (!value.shown) return [];
          const from = start + at - value.at;
          const pieces = sliceTree(tree, from, from + size);
          let next = at;
          return pieces.flatMap((piece): TokenRun[] => {
            const first = next;
            next += pieceSize(piece);
            const props = (isOpen(piece) ? piece.open : piece) as Props;
            const fits =
              !isClose(piece) && isTextPiece(piece) !== (act.node === true);
            return fits && same(props[name] ?? null, was)
              ? [[value.writer, first, act.node ? 1 : next - first]]
              : [];
          });
        })
      );
      return runs.length ? [{ ...act, runs }] : [];
    }
    if (act.do === 'delete') {
      const runs = act.runs.flatMap((run) =>
        [...weave.within(run)].flatMap((place) =>
          canName(act.root, place) ? [meet(run, place.value)] : []
        )
      );
      return runs.length ? [{ ...act, runs }] : [];
    }
    if (act.do === 'keep') {
      if (!act.runs.length) return [];
      if (!act.lost) return [act];
      /** The last token behind each gap so far. What goes into the same gap comes after it. */
      const tips = new Map<string, Token>();
      const lost = act.lost.map((part) => {
        const place = placeOf(core, act.root, part, isBack);
        const name = place.after && idOf(...place.after);
        const gap = name
          ? { ...place, after: tips.get(name) ?? place.after }
          : place;
        const [writer, at, size] = must(part.runs.at(-1));
        if (name) tips.set(name, [writer, at + size - 1]);
        back.push(...part.runs);
        return { runs: part.runs, gap, pieces: renamed(core, part, id) };
      });
      return [{ ...act, lost }];
    }
    if (act.do === 'move') {
      const isHere = (token: Token): boolean => {
        const place = weave.find(...token);
        return place !== null && canName(act.root, place);
      };
      const units = unitsHere(act.units, isHere);
      return units.length ? [{ ...act, units }] : [];
    }
    return [act];
  });
}
