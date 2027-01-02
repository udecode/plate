import { recall } from '../../model/types';
import {
  type Core,
  type OpRecord,
  type Suggested,
  ordered,
  writeOf,
} from './core';
import {
  type Decision,
  type Part,
  type Proposal,
  isOn,
  proposalAt,
  submittedAt,
} from './dependencies';
import { type RootId, isTextPiece, same } from './doc';
import type { Attrs } from './edit';
import { must } from './loom-helpers';
import {
  type Act,
  type Beside,
  type Op,
  type Sides,
  type Token,
  type Write,
  foldWrites,
  ownOp,
  partsOf,
} from './op';
import { Roster, Rows } from './persistent';
import type { Schema } from './schema';
import type { Sorted } from './sorted';
import { type Props, deepFreeze } from './tree';
import { type Span, type Weave, REPAIR } from './weave';
import { writtenOf } from './written';

/** What a proposal is after a checkpoint, or null when it is over. */
export function reopened(proposal: Proposal, floor: Core): Proposal | null {
  const { id, author, decisions, status } = proposal;
  if (status !== 'pending') return null;
  const parts = [...proposal.parts].flatMap((part): readonly Part[] => {
    if (!isOn(floor, part)) return [];
    const ops = part.ops.map((op) => narrowed(op, part.order, floor));
    return [ops.every((op, i) => op === part.ops[i]) ? part : { ...part, ops }];
  });
  if (!parts.length) return null;
  const isSame =
    !decisions.length &&
    parts.length === proposal.parts.length &&
    parts.every((part, i) => part === proposal.parts.at(i));
  return isSame
    ? proposal
    : {
        id,
        author,
        status,
        parts: Rows.of(parts),
        decisions: Rows.of<Decision>(),
      };
}
/** Who suggested what, and only needs that somebody still waits for. */
export function suggestions(proposals: Iterable<Proposal>) {
  const suggested = new Map<string, Sorted<Suggested>>();
  const all = [...proposals];
  for (const { id: proposal, parts } of all) {
    for (const { ops, order, by } of parts) {
      for (const op of ops) {
        const [writer, clock] = partsOf(op.id);
        recall(suggested, writer, ordered).set(clock, {
          op,
          proposal,
          order,
          by,
        });
      }
    }
  }
  const waits = (op: string) => proposalAt(suggested, ...partsOf(op)) !== null;
  const roster = all.map((proposal): Proposal => {
    if ([...proposal.parts].every(({ needs }) => needs.every(waits))) {
      return proposal;
    }
    const rows = [...proposal.parts].map((part) => ({
      ...part,
      needs: part.needs.filter(waits),
    }));
    return { ...proposal, parts: Rows.of(rows) };
  });
  return { proposals: Roster.of(roster), suggested };
}
/**
 * A suggestion without what later writes have taken out of a set again. The checkpoint forgets those writes, so
 * accepting the suggestion must not bring it back.
 */
function narrowed(op: Op, order: number, { ops, lines, suggested }: Core): Op {
  const isOver = (name: string, member: string, { writes }: Span): boolean =>
    writes.some((each) => {
      const { act, record } = must(writeOf(ops, each));
      const write = act.writes[name];
      const sets =
        write && 'members' in write && Object.hasOwn(write.members, member);
      return sets && record.on && submittedAt(suggested, record) > order;
    });
  let isWhole = true;
  const acts = op.acts.flatMap((act): readonly Act[] => {
    const isSet = (write: Write) => 'members' in write;
    if (act.do !== 'write' || !Object.values(act.writes).some(isSet)) {
      return [act];
    }
    const weave = lines[act.root]?.weave;
    return act.runs.flatMap(([writer, first, size]): Act[] =>
      [...(weave?.within([writer, first, size]) ?? [])].map(({ value }) => {
        const from = Math.max(first, value.at);
        const to = Math.min(first + size, value.at + value.size);
        const writes = Object.entries(act.writes).map(([name, write]) => {
          if (!('members' in write)) return [name, write];
          const members = Object.entries(write.members).filter(
            ([member]) => !isOver(name, member, value)
          );
          isWhole &&= members.length === Object.keys(write.members).length;
          return [name, { members: Object.fromEntries(members) }];
        });
        const runs = [[writer, from, to - from] as const];
        return { ...act, runs, writes: Object.fromEntries(writes) };
      })
    );
  });
  return isWhole ? op : ownOp({ ...op, acts });
}
interface Reader extends Pick<Core, 'base' | 'ops' | 'suggested' | 'schema'> {
  isNews(name: string, order: number): boolean;
}
/**
 * The text that shows on both sides of a place, from these tokens on. Marks that the author of the running operation
 * had not seen do not count, because text that comes in next to them takes them over by itself.
 */
export function sidesOf(
  run: Reader,
  root: RootId,
  weave: Weave | undefined,
  ends: readonly [Token | null, Token | null]
): Sides {
  const [left, right] = ends.map((token, i): Beside => {
    const { spans } = weave ?? {};
    let place = token && weave?.find(...token);
    while (place && (place.value.bracket || !place.value.shown)) {
      place = i ? spans?.above(place.key) : spans?.below(place.key);
    }
    if (!token || !place || place.value.writer === REPAIR) return null;
    const { value: span } = place;
    const { writer, at, size } = span;
    const isIn = writer === token[0] && at <= token[1] && token[1] < at + size;
    const next = isIn ? token[1] : i ? at : at + size - 1;
    const writes = span.writes.filter((name) => {
      const { record } = must(writeOf(run.ops, name)) as { record: OpRecord };
      return !run.isNews(record.op.id, record.order);
    });
    const one = { ...span, at: next, size: 1, writes };
    const [piece] = writtenOf(run, root, one);
    if (!piece || !isTextPiece(piece)) return null;
    const { text: _, ...marks } = piece as Props;
    return deepFreeze([[writer, next], marks]) as Beside;
  });
  return Object.freeze([must(left), must(right)]) as Sides;
}
/**
 * The marks that suggested text takes over from the text around it. It gets what changed in the same way on both
 * sides, and it follows the text before it when that replaces a value they shared, as for a link.
 */
export function takenOver(
  { marks }: Schema,
  text: Props,
  [was, were]: Sides,
  [left, right]: Sides
): Attrs {
  const attrs: Record<string, unknown> = {};
  if (!left) return attrs;
  const isSame = same(was?.[0], left[0]);
  for (const key of Object.keys({ ...was?.[1], ...left[1] })) {
    const [a, b, c, d] = [was, left, were, right].map(
      (side) => side?.[1][key] ?? null
    );
    if (marks[key] === 'set') {
      const [old, now, before, after] = [a, b, c, d].map(
        (list) => new Set(list as readonly string[] | null)
      ) as [Set<string>, Set<string>, Set<string>, Set<string>];
      const members = [...old, ...now].flatMap((member) => {
        const on = now.has(member);
        const isBoth = after.has(member) === on && before.has(member) !== on;
        return isBoth && old.has(member) !== on ? [[member, on] as const] : [];
      });
      if (!members.length) continue;
      const write = { members: Object.fromEntries(members) };
      attrs[key] = foldWrites(text[key], [write]);
    } else if (!same(a, b)) {
      const isBoth = right !== null && same(b, d) && !same(c, d);
      const follows = isSame && a !== null && same(text[key], a);
      if (isBoth || follows) attrs[key] = b;
    }
  }
  return attrs;
}
