import { type Part, birthOf, lineAt, recordOf, sourceOf } from './core';
import {
  type Piece,
  type RootId,
  addPieces,
  isClose,
  isOpen,
  isTextPiece,
  pieceSize,
  slicePieces,
} from './doc';
import {
  must,
  type ActOf,
  type Lead,
  type MoveName,
  type Range,
  type Run,
  type Stroke,
  homeAt,
  isInline,
  overlap,
  partnerOf,
  reads,
} from './loom-helpers';
import { type Gap, type Lost, type Token, RefusedError, partsOf } from './op';
import type { Schema } from './schema';
import type { ElementJSON } from './tree';
import {
  type Bracket,
  type Place,
  type Span,
  type Weave,
  NONE,
  SETTLED,
  span as spanOf,
} from './weave';

export interface LoomMoveHost {
  readonly run: Run;
  readonly root: RootId;
  readonly schema: Schema;
  readonly weave: Weave;
  readonly dirty: Set<number>;
  readonly moved: Set<number>;
  readonly rewritten: Set<number>;
  readonly cut: Set<number>;
  isMade(span: Span): boolean;
  isUnseen(span: Span): boolean;
  isForeign(bracket: Bracket): boolean;
  isPast(stroke: Stroke): boolean;
  nextTo(rank: number, step: -1 | 1): Stroke | null;
  strokes(span: Span, step?: -1 | 1): Generator<Stroke>;
  slot(gap: ActOf<'move'>['gap'], lead: Lead): number | null;
  bracket(number: number): number;
}
export function performMove(
  host: LoomMoveHost,
  { units, gap }: ActOf<'move'>,
  index: number
): void {
  const { weave } = host;
  const sources = sourcesOf(host, units);
  const [writer, first] = must(must(units[0])[0]);
  const head = must(birthOf(host.run, host.root, [writer, first, 1])[0]);
  const { type } = (isOpen(head) ? head.open : head) as ElementJSON;
  // An inline element lands beside text, also when someone split the line there.
  const lead = host.schema.type(type).spec.inline ? 'text' : 'whole';
  const at = host.slot(gap, lead);
  const add = (after: number | null, side: Bracket['side'], end: boolean) => {
    const move = host.run.id;
    const rank = weave.insertBracket(after, { move, side, end });
    return [rank, must(weave.spans.get(rank)).at] as const;
  };
  let last = at;
  const parts = sources.map(([start, end]): Part => {
    const [awayRank, awayStart] = add(last, 'away', false);
    const [awayLast, awayEnd] = add(awayRank, 'away', true);
    last = awayLast;
    const front = weave.spans.below(start)?.key ?? null;
    const [, homeEnd] = add(end, 'home', true);
    const [, homeStart] = add(front, 'home', false);
    return [homeStart, homeEnd, awayStart, awayEnd];
  });
  const record = must(recordOf(host.run.ops, host.run.id));
  const moves = { ...record.moves, [index]: { parts, away: false } };
  host.run.save({ ...record, moves });
}
function sourcesOf(
  host: LoomMoveHost,
  units: ActOf<'move'>['units']
): Array<[number, number]> {
  const { weave } = host;
  const { spans } = weave;
  const out: Array<[number, number]> = [];
  for (const unit of units) {
    if (!unit.every((token) => weave.find(...token))) {
      throw new RefusedError('missing', 'A moved element is unknown');
    }
    const [head, tail] = [must(unit[0]), must(unit.at(-1))].map(
      ([writer, at]) => must(birthOf(host.run, host.root, [writer, at, 1])[0])
    );
    const whole = isOpen(must(head))
      ? isClose(must(tail))
      : head === tail &&
        !isClose(must(head)) &&
        !isInline(host.schema, must(head));
    if (!whole) throw new RefusedError('malformed', 'Only elements move');
    let last: number | null = null;
    for (let i = 0; i < unit.length; i += 2) {
      let start = must(weave.startAt(must(unit[i])));
      let end = must(weave.endAt(must(unit[i + 1])));
      if (last !== null) {
        const reached = reach(host, [start, end], -1);
        start =
          start > last
            ? Math.max(reached, must(spans.above(last)).key)
            : reached;
      }
      if (i + 2 < unit.length) end = reach(host, [start, end], 1);
      const together = start <= end && isWhole(host, start, end);
      last = together ? end : closing(host, start);
      const range = together ? [start, last] : trimmed(host, start, last);
      if (range) out.push(range as [number, number]);
    }
  }
  const joined: Array<[number, number]> = [];
  for (const [start, end] of out) {
    const last = joined.at(-1);
    let next = last && spans.above(last[1]);
    const isFree = (span: Span) =>
      span.bracket ||
      [...host.strokes(span)].every(
        (stroke) => host.isPast(stroke) || host.isUnseen(stroke)
      );
    while (next && next.key !== start && isFree(next.value)) {
      next = spans.above(next.key);
    }
    if (next?.key === start && isWhole(host, must(last)[0], end)) {
      must(last)[1] = end;
    } else joined.push([start, end]);
  }
  for (const range of joined) {
    for (;;) {
      const [low, high] = [host.nextTo(range[0], -1), host.nextTo(range[1], 1)];
      const isOwn = (stroke: Stroke | null): stroke is Stroke =>
        stroke !== null &&
        !stroke.bracket &&
        !host.isMade(stroke) &&
        host.isUnseen(stroke);
      if (!isOwn(low) || !isOwn(high)) break;
      const open: Token = [low.writer, low.at + low.size - 1];
      const close: Token = [high.writer, high.at];
      const [head, tail] = [open, close].map((token) =>
        must(birthOf(host.run, host.root, [...token, 1])[0])
      );
      if (!isOpen(must(head)) || !isClose(must(tail))) break;
      const lines = [open, close].map((token) =>
        lineAt(host.run, host.root, token)
      );
      if (lines[0] !== lines[1]) break;
      [range[0], range[1]] = [
        must(weave.startAt(open)),
        must(weave.endAt(close)),
      ];
    }
  }
  return joined;
}
function reach(
  host: LoomMoveHost,
  [low, high]: readonly [number, number],
  step: -1 | 1
): number {
  const { spans, brackets } = host.weave;
  const inside: boolean[] = [];
  for (const bracket of foreignIn(host, low, high)) {
    inside.push(bracket.end === step < 0);
  }
  const enter = (depth: number, enters: boolean) => depth + (enters ? 1 : -1);
  if (step < 0) inside.reverse();
  let depth = inside.reduce((d, enters) => Math.max(0, enter(d, enters)), 0);
  let isInside = depth > 0;
  let reached = step > 0 ? high : low;
  for (let at = reached; ;) {
    const list = isInside ? brackets : spans;
    const next = step > 0 ? list.above(at) : list.below(at);
    const bracket = next && must(spans.get(next.key)).bracket;
    if (!bracket) return reached;
    at = next.key;
    if (!host.isForeign(bracket)) continue;
    depth = enter(depth, bracket.end === step < 0);
    if (depth < 0) return reached;
    if (depth > 0) continue;
    reached = at;
    isInside = false;
  }
}
function* foreignIn(host: LoomMoveHost, start: number, end: number) {
  const { spans, brackets } = host.weave;
  for (const { key } of brackets.from(start)) {
    if (key > end) return;
    const bracket = must(must(spans.get(key)).bracket);
    if (host.isForeign(bracket)) yield bracket;
  }
}
function isWhole(host: LoomMoveHost, start: number, end: number): boolean {
  let depth = 0;
  for (const bracket of foreignIn(host, start, end)) {
    depth += bracket.end ? -1 : 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}
function trimmed(
  host: LoomMoveHost,
  start: number,
  end: number
): [number, number] | null {
  const { spans } = host.weave;
  const isHalf = (rank: number): boolean => {
    const { bracket, at } = must(spans.get(rank));
    if (!bracket) return false;
    const partner = host.bracket(partnerOf(at));
    return partner < start || partner > end;
  };
  let [low, high] = [start, end];
  while (low <= high && isHalf(low)) low = spans.above(low)?.key ?? Infinity;
  while (low <= high && isHalf(high)) high = must(spans.below(high)).key;
  return low <= high ? [low, high] : null;
}
function closing(host: LoomMoveHost, start: number): number {
  const { spans } = host.weave;
  let depth = 0;
  let last = start;
  /** Moves by others that began after the element did. */
  let inside = 0;
  for (const { key, value } of spans.from(start)) {
    const { bracket } = value;
    if (bracket) {
      if (!host.isForeign(bracket)) continue;
      inside += bracket.end ? -1 : 1;
      if (inside < 0) break;
      continue;
    }
    for (const stroke of host.strokes(value)) {
      if (host.isPast(stroke)) continue;
      last = key;
      if (host.isMade(stroke)) continue;
      const { writer, at, size } = stroke;
      let end = at - value.at;
      for (const piece of birthOf(host.run, host.root, [writer, at, size])) {
        end += pieceSize(piece);
        if (isOpen(piece)) {
          depth += 1;
          continue;
        }
        if (isClose(piece)) depth -= 1;
        // An element can also come in one piece.
        if (depth === 0 && !isTextPiece(piece)) {
          if (end < value.size) host.weave.split(key, end);
          return key;
        }
      }
    }
  }
  return last;
}
export function arrangeMoves(
  host: LoomMoveHost,
  changed: ReadonlySet<string>,
  since: number
): readonly string[] {
  const later: MoveName[] = [];
  for (const { value } of host.run.moves.from(since)) {
    for (const id of value) {
      const { op, moves } = must(recordOf(host.run.ops, id));
      for (const key of Object.keys(moves)) {
        const index = Number(key);
        if ((op.acts[index] as ActOf<'move'>).root === host.root) {
          later.push({ id, index });
        }
      }
    }
  }
  let found = later.filter(({ id, index }) => changed.has(`${id}#${index}`));
  if (found.length === 0) return [];
  const places = new Map(later.map((name) => [name, placesOf(host, name)]));
  const met = new Set(found);
  while (found.length > 0) {
    const near = found.flatMap((name) => must(places.get(name)));
    found = later.filter(
      (name) => !met.has(name) && overlap(must(places.get(name)), near)
    );
    for (const name of found) met.add(name);
  }
  const group = later.filter((name) => met.has(name));
  for (let i = group.length - 1; i >= 0; i -= 1) {
    sendMove(host, must(group[i]), false);
  }
  for (const name of group) {
    if (must(recordOf(host.run.ops, name.id)).on) sendMove(host, name, true);
  }
  return group.map(({ id }) => id);
}
function rangesOf(
  host: LoomMoveHost,
  { id, index }: MoveName
): Array<readonly [Range, Range]> {
  const { parts } = must(must(recordOf(host.run.ops, id)).moves[index]);
  return parts.map((part) => {
    const [a, b, c, d] = part.map((number) => host.bracket(number));
    return [[must(a), must(b)] as const, [must(c), must(d)] as const];
  });
}
function placesOf(host: LoomMoveHost, name: MoveName): Range[] {
  return rangesOf(host, name)
    .flat()
    .map((range) => [Math.min(...range), Math.max(...range)]);
}
function sendMove(host: LoomMoveHost, { id, index }: MoveName, away: boolean) {
  const record = must(recordOf(host.run.ops, id));
  const move = must(record.moves[index]);
  if (move.away === away) return;
  const ranges = rangesOf(host, { id, index });
  const blocked = ranges.some(([home]) =>
    ranges.some(([, far]) => home[0] < far[0] && far[0] < home[1])
  );
  if (away && blocked) return;
  const parts = [...ranges.keys()];
  for (const i of away ? parts : parts.reverse()) {
    const [home, far] = must(rangesOf(host, { id, index })[i]);
    if (away) carrySpans(host, home, far);
    else carrySpans(host, far, home);
  }
  const moves = { ...record.moves, [index]: { ...move, away } };
  host.run.save({ ...record, moves });
}
function carrySpans(
  host: LoomMoveHost,
  [start, end]: Range,
  [target]: Range
): void {
  const { weave } = host;
  const places: Place[] = [];
  for (const place of weave.spans.from(start)) {
    if (place.key >= end) break;
    if (place.key > start) places.push(place);
  }
  const ranks = weave.carry(places, target);
  const all = [host.dirty, host.moved, host.rewritten, host.cut];
  const hits = all.map((set) => places.map(({ key }) => set.delete(key)));
  ranks.forEach((rank, i) => {
    all.forEach((set, k) => must(hits[k])[i] && set.add(rank));
    host.dirty.add(rank);
    host.moved.add(rank);
    host.cut.add(rank);
  });
}
/** Spans that were missing, and those that were something else. */
export type PutBack = ReadonlyArray<readonly [value: Span, isNew: boolean]>;
/**
 * Puts content where its author wants it back, hidden as it was. Where it stood before does not count, because a
 * checkpoint can have dropped it. What it is now does not count either, because its author can have missed that. Says
 * what was missing, and what was something else.
 */
export function putBack(host: LoomMoveHost, lost: readonly Lost[]): PutBack {
  const { weave, dirty, moved, rewritten, cut, run } = host;
  const { spans } = weave;
  const out: Array<readonly [Span, boolean]> = [];
  for (const { runs, gap, pieces } of lost) {
    let items: Array<readonly [value: Span, isRewritten: boolean]> = [];
    const place = (after: number | null): void => {
      weave.room(after, items.length).forEach((rank, i) => {
        const [value, isRewritten] = must(items[i]);
        weave.put(rank, value);
        for (const set of [dirty, moved, cut]) set.add(rank);
        if (isRewritten) rewritten.add(rank);
      });
      items = [];
    };
    let start = 0;
    let shown: number | null = null;
    for (const [writer, first, size] of runs) {
      let at = first;
      const content = (from: number, to: number): readonly Piece[] => {
        const [low, high] = [from, to].map((n) => start + n - first);
        const hidden: Piece[] = [];
        addPieces(hidden, slicePieces(pieces, must(low), must(high)));
        return hidden;
      };
      const add = (to: number): void => {
        while (at < to) {
          const token = [writer, at] as const;
          const op = sourceOf(run, token)?.op;
          const end = op
            ? partsOf(op.id)[1] + op.size
            : (run.ops.get(writer)?.above(at)?.key ?? to);
          const next = Math.min(to, end);
          // An edit in the log would have brought it, had it ever been here.
          if (!op) {
            const value = spanOf({
              writer,
              at,
              size: next - at,
              shown: false,
              gone: SETTLED,
              hidden: content(at, next),
            });
            items.push([value, false]);
            out.push([value, true]);
          }
          at = next;
        }
      };
      const atOf = (rank: number) => must(spans.get(rank)).at;
      const ranks = weave.isolate([writer, first, size]);
      for (const rank of ranks.sort((a, b) => atOf(a) - atOf(b))) {
        const value = must(spans.get(rank));
        add(value.at);
        at += value.size;
        if (value.shown) {
          place(spans.below(rank)?.key ?? null);
          shown = rank;
        } else {
          weave.remove(rank);
          for (const set of [dirty, moved, cut]) set.delete(rank);
          const isRewritten = rewritten.delete(rank);
          const hidden = content(value.at, value.at + value.size);
          if (reads(hidden, must(value.hidden))) {
            items.push([value, isRewritten]);
          } else {
            const next = { ...value, hidden, writes: NONE, refit: null };
            items.push([next, true]);
            out.push([next, false]);
          }
        }
      }
      add(first + size);
      start += size;
    }
    if (items.length) place(shown ?? frontOf(host, gap));
  }
  return out;
}
/** The span in front of a gap. Where others have moved what stands behind it, the place that they took it from. */
function frontOf(host: LoomMoveHost, { after, before }: Gap): number | null {
  const { weave } = host;
  const { spans } = weave;
  let rank = before && weave.startAt(before);
  if (rank === null) {
    const left = after && weave.endAt(after);
    if (left === null && (after || before)) {
      throw new RefusedError('missing', 'Its place is unknown');
    }
    return left ?? spans.last()?.key ?? null;
  }
  for (;;) {
    const place = spans.below(rank);
    const bracket = place?.value.bracket;
    if (!bracket || bracket.end || !host.isForeign(bracket)) {
      return place?.key ?? null;
    }
    rank =
      bracket.side === 'home'
        ? place.key
        : host.bracket(homeAt(place.value.at));
  }
}
