// The stacks of a history. A log forgets its edits after a while, and what keeps a history going without them comes along
// with the log.
import type { DocumentSession } from '../../model/types';
import { type Core, recordOf } from './core';
import type { Items } from './local-history';
import { partsOf } from './op';
import { resume, type Retained } from './retained';
import { getInternalSession, isOwn, type Session } from './session';
import { type Trace, carried, traceOf } from './trace';

/** Edits that one undo or redo takes, by their names. */
export interface Named {
  operations: string[];
}
export interface Stacks<G extends Named = Named> {
  undo: G[];
  redo: G[];
  /** Whether groups are gone that nobody has taken back. */
  readonly lost: { undo: boolean; redo: boolean };
  readonly items: Items;
  /** How to switch edits that the log has forgotten. */
  readonly traces: Map<string, readonly Trace[]>;
}
/** The name of an edit in the history. In front of one that took another edit back stands this. */
export const COUNTER = '-';
/** The edit behind a name in the history. */
export const idIn = (name: string): string =>
  name.startsWith(COUNTER) ? name.slice(1) : name;
export const idsOf = (groups: readonly Named[]) =>
  groups.flatMap(({ operations }) => operations);
export const without = <G extends Named>(
  groups: readonly G[],
  ids: readonly string[]
) =>
  groups.flatMap((group) => {
    const operations = group.operations.filter((id) => !ids.includes(id));
    return operations.length ? { ...group, operations } : [];
  });
/** Puts shorter stacks in place of those that were there. */
function left<G extends Named>(own: Stacks<G>, undo: G[], redo: G[]) {
  own.lost.undo ||= undo.length < own.undo.length;
  own.lost.redo ||= redo.length < own.redo.length;
  Object.assign(own, { undo, redo });
}

/** Lets go of entries from the last one on that nothing can switch any more. */
function forget(own: Stacks, { ops }: Core) {
  const { items, redo, traces, undo } = own;
  const isKnown = (name: string) =>
    traces.has(name) ||
    recordOf(ops, idIn(name)) !== null ||
    (items.get(name)?.change.effects.length ?? 0) > 0;
  const cut = (groups: readonly Named[]) =>
    groups.slice(
      groups.findLastIndex(({ operations }) => !operations.every(isKnown)) + 1
    );
  left(own, cut(undo), cut(redo));
  const held = new Set(idsOf([...own.undo, ...own.redo]));
  for (const name of traces.keys()) if (!held.has(name)) traces.delete(name);
}
/** Writes down how to switch the edits that only the last state knows. */
function trace(
  { redo, traces, undo }: Stacks,
  { writer }: Session,
  last: Core,
  next: Core
) {
  for (const [groups, on] of [
    [undo, false],
    [redo, true],
  ] as const) {
    for (const name of idsOf(groups)) {
      const id = idIn(name);
      if (traces.has(name) || recordOf(next.ops, id)) continue;
      const steps = traceOf(last, id, on !== name.startsWith(COUNTER));
      if (steps) {
        traces.set(
          name,
          steps.map((step) => carried(step, writer, last, next))
        );
      }
    }
  }
}
/** Goes on when a checkpoint forgets confirmed edits, with the confirmed state before and after. */
export function settle(rec: Session, last: Core, next: Core) {
  for (const own of rec.stacks) {
    for (const [name, steps] of own.traces) {
      own.traces.set(
        name,
        steps.map((step) => carried(step, rec.writer, last, next))
      );
    }
    trace(own, rec, last, next);
  }
}
/**
 * Goes on before the document forgets edits, with the last state that knows them and the next one, and without the edits
 * that have no place in the next one. Null: another document.
 */
export function keep(
  rec: Session,
  last: Core,
  next: Core | null,
  refused: readonly string[] = []
) {
  for (const own of rec.stacks) {
    if (next) {
      const { redo, undo } = own;
      if (refused.length) {
        left(own, without(undo, refused), without(redo, refused));
      }
      trace(own, rec, last, next);
      forget(own, next);
    } else {
      own.items.clear();
      own.traces.clear();
      left(own, [], []);
    }
  }
}
/** Goes on when a room has edits one by one that were joined without it, with the names of each. */
export function split(
  { stacks }: Session,
  names: ReadonlyMap<string, readonly string[]>
) {
  for (const { items, redo, undo } of stacks) {
    for (const group of [...undo, ...redo]) {
      group.operations = group.operations.flatMap((id) => names.get(id) ?? id);
    }
    for (const id of names.keys()) items.delete(id);
  }
}
/** Goes on when edits come from the room. */
export function arrive({ clock, stacks }: Session) {
  for (const own of stacks) {
    own.items.clear();
    const { redo, undo } = own;
    // The authority refused operations of this writer, and their numbers are free again.
    const isGone = (id: string) => partsOf(id)[1] >= clock;
    const gone = idsOf([...undo, ...redo]).filter(isGone);
    if (gone.length) left(own, without(undo, gone), without(redo, gone));
  }
}
/** The names that edits go by once an undo or a redo has switched them. */
export function named(
  { traces }: Stacks,
  names: readonly string[],
  on: boolean,
  id: string
) {
  const known = names.filter((name) => !traces.has(name));
  for (const name of names) traces.delete(name);
  // This one did what the log could not, so switching it off takes that back.
  if (known.length < names.length) known.push(`${on ? '' : COUNTER}${id}`);
  return known;
}
/** Goes on with a history that was saved with a log. */
export function takeUp(session: DocumentSession, own: Stacks, data: Retained) {
  const rec = getInternalSession(session);
  const isShared = rec.seen !== undefined;
  if (isShared && rec.room === data.room && isOwn(rec, data)) {
    // The replica has brought the edits back, and the history only names them.
    for (const [name, steps] of Object.entries(data.traces ?? {})) {
      own.traces.set(name, steps);
    }
  } else resume(session, data);
  if (isShared) forget(own, rec.core);
}
