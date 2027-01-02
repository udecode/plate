import type {
  Change,
  Doc,
  DocumentSession,
  Program,
  Result,
  Selection,
  Step as Edit,
} from '../../model/types';
import type { Indexed } from './anchor';
import { Author, authoring } from './author';
import {
  type FinishArgs,
  META_RECORD_KEY,
  keepBlocks,
  piecesToSlice,
  stepRecord,
  writeOn,
} from './bridge';
import { refuse, sameJson } from './canonical';
import { changeFor } from './change';
import { type Core, coreOf, recordOf } from './core';
import { isSameDoc } from './dirty';
import {
  type DocumentJSON,
  type Piece,
  frameAt,
  fromJSON,
  isClose,
  isOpen,
  slicePieces,
  toJSON,
} from './doc';
import { applyOp, metaPatch, withRoom } from './fold';
import { indexed } from './lineage';
import type { Repaired } from './local';
import { must } from './loom-helpers';
import { type Act, type Op, idOf, ownOp, partsOf } from './op';
import { retained } from './retained';
import {
  getInternalSession,
  type LocalChange,
  refused,
  type Replay,
  replayEdits,
  type Session,
  toRefusal,
} from './session';
import { COUNTER, idIn, named, split, type Stacks, takeUp } from './stacks';
import { actsOf } from './trace';
import { childBy, sizeOf } from './tree';
import { isUntyped } from './untyped';

interface Suggestion {
  saw: readonly string[];
  propose(op: Op): { core: Core; op: Op };
  admit(viewed: Shared, prev: Shared, ...args: FinishArgs): Program['admit'];
}
type SharedFinish = {
  admit?: Program['admit'] | undefined;
  frame: Shared;
  op: Op | null;
  repairs?: readonly Repaired[] | undefined;
};
export interface Shared extends Indexed {
  core: Core;
  index: typeof shared;
  begin(
    id: string,
    seen: number,
    suggest?: Suggestion
  ): ReturnType<typeof writeOn<Shared, SharedFinish>>;
  replay: typeof replay;
  /** The same session from its first document and its log. */
  restore(seed: DocumentJSON, ops: readonly Op[]): Shared;
  retained: typeof retained;
  takeUp: typeof takeUp;
  named: typeof named;
  /** Whether an edit applies, and what it switched. Null for one that the log does not know. */
  status(id: string): {
    readonly on: boolean;
    readonly turn: Extract<Act, { do: 'switch' }> | undefined;
  } | null;
}
export function shared(core: Core): Shared {
  return {
    ...indexed(core),
    core,
    index: shared,
    replay,
    restore(seed, ops) {
      let from = coreOf(core.schema, fromJSON(seed));
      for (const op of ops) {
        ({ core: from } = applyOp(from, op, from.order + 1));
      }
      return shared(from);
    },
    retained,
    takeUp,
    named,
    status(id) {
      const record = recordOf(core.ops, id);
      return (
        record && {
          on: record.on,
          turn: record.op.acts.find((act) => act.do === 'switch'),
        }
      );
    },
    begin(id, seen, suggest) {
      const run = authoring(
        core,
        (from) => new Author(from, id, seen, false, suggest?.saw)
      );
      const draft = writeOn<Shared, SharedFinish>(this, id, {
        step: (step, root, fit) =>
          shared(
            run((author) => {
              author.repairs ||= fit;
              author.step(step, root);
              return author.fold.preview();
            })
          ),
        finish(...args): SharedFinish {
          if (args[0]?.some((e) => /^(?:decide|propose|switch)$/.test(e.key))) {
            refuse('reserved-effect');
          }
          const finished = run((author) => author.finish());
          let { op, core: next } = finished;
          const settled =
            finished.repairs || (suggest && op) ? shared(next) : undefined;
          const repairs =
            finished.repairs && settled
              ? finished.repairs.map((r, i, a) => ({
                  ...r,
                  now: a[i + 1] ? shared(must(a[i + 1]).was) : settled,
                  was: shared(r.was),
                }))
              : undefined;
          const admit =
            suggest && op && settled && args[1]
              ? suggest.admit(settled, draft.frame, ...args)
              : undefined;
          if (suggest && op) ({ op, core: next } = suggest.propose(op));
          return { frame: shared(next), op, admit, repairs };
        },
      });
      return draft;
    },
  };
}
function simulate(rec: Session, source: Core, acts: Op['acts'], offset = 0) {
  const op = ownOp({
    id: idOf(rec.writer, rec.clock + offset),
    size: 1,
    seen: rec.seen ?? rec.core.order,
    acts,
  });
  return { ...applyOp(source, op), op };
}
export function control(
  rec: Session,
  acts: Op['acts'],
  origin: Change['origin'],
  bookmark?: (doc: Doc) => Selection | null | undefined,
  linear?: Pick<Change, 'steps' | 'inverse'>
): Result<void> {
  if (rec.detached) return refused('session-closed');
  try {
    const folded = simulate(rec, rec.core, acts);
    const { core, op } = folded;
    const { steps, inverse, effects } = changeFor(rec.core, folded, op, origin);
    const receipt = rec.publish({
      frame: shared(core),
      op,
      origin,
      steps,
      inverse,
      effects,
      ...linear,
      ...(bookmark && { selection: bookmark(rec.wrap(indexed(core))) }),
    });
    return { status: 'committed', value: undefined, receipt };
  } catch (error) {
    return toRefusal(error);
  }
}
/** Acts that switch some edits. Those that the log has forgotten come from their traces. */
function turning(
  core: Core,
  id: string,
  names: readonly string[],
  on: boolean,
  traces: Stacks['traces']
): Array<Op['acts'][number]> {
  const known: [string[], string[]] = [[], []];
  const acts: Array<Op['acts'][number]> = [];
  for (const name of names) {
    const trace = traces.get(name);
    if (trace) acts.push(...actsOf(core, trace, id));
    else must(known[name.startsWith(COUNTER) ? 1 : 0]).push(idIn(name));
  }
  known.forEach((ops, i) => {
    if (ops.length) acts.push({ do: 'switch', ops, on: on !== (i === 1) });
  });
  return acts;
}
/** Joins the halves of a split block before the split is undone. */
function rejoin(rec: Session, ops: readonly string[]): Op['acts'] {
  const acts: Array<Op['acts'][number]> = [];
  if (!isUntyped(rec.core.schema)) return acts;
  for (const id of ops) {
    const old = recordOf(rec.core.ops, id);
    if (!old) continue;
    const [writer, clock] = partsOf(id);
    for (const act of old.op.acts) {
      if (
        act.do !== 'insert' ||
        !act.pieces[0] ||
        !isClose(act.pieces[0]) ||
        !act.pieces[1] ||
        !isOpen(act.pieces[1])
      ) {
        continue;
      }
      const line = rec.core.lines[act.root];
      if (!line) continue;
      const a = line.weave.positionOf([writer, clock + act.at]);
      const b = line.weave.positionOf([writer, clock + act.at + 1]);
      if (!a?.shown || !b?.shown || a.pos + 1 >= b.pos) continue;
      const right = frameAt(line.tree, b.pos);
      const { op } = withRoom(rec.core, (from) => {
        const author = new Author(
          from,
          idOf(rec.writer, rec.clock),
          rec.seen ?? rec.core.order,
          false
        );
        author.move(
          act.root,
          a.pos + 1,
          b.pos,
          b.pos + sizeOf(childBy(right.content, right.index).node)
        );
        return author.finish();
      });
      acts.push(...(op?.acts ?? []));
    }
  }
  return acts;
}
/** Undoes or redoes the first group that makes a difference. Null when the log knows no edit of one that did `isMore`. */
function replay(
  rec: Session,
  { traces }: Stacks,
  groups: ReadonlyArray<readonly string[]>,
  on: boolean,
  isMore: boolean,
  bookmark: (doc: Doc, count: number) => Selection | null | undefined,
  repairs: (frame: Indexed) => readonly Edit[],
  linear?: Pick<Change, 'steps' | 'inverse'>
) {
  const isKnown = (name: string) => !!recordOf(rec.core.ops, idIn(name));
  if (isMore && !groups[0]?.some(isKnown)) return null;
  let count = 1;
  let probe = rec.core;
  for (const [i, ops] of groups.entries()) {
    const id = idOf(rec.writer, rec.clock + i);
    const acts = turning(probe, id, ops, on, traces);
    probe = simulate(rec, probe, acts, i).core;
    if (
      !isSameDoc(probe.doc, rec.core.doc) ||
      probe.proposals !== rec.core.proposals ||
      ops.some((name) =>
        recordOf(rec.core.ops, idIn(name))?.op.acts.some(
          (a) => a.do === 'propose' || a.do === 'decide'
        )
      )
    ) {
      count = i + 1;
      break;
    }
  }
  const ops = groups.slice(0, count).reverse().flat();
  const acts: Array<Op['acts'][number]> = [];
  if (!on) acts.push(...rejoin(rec, ops));
  const id = idOf(rec.writer, rec.clock);
  acts.push(...turning(rec.core, id, ops, on, traces));
  for (const edit of repairs(indexed(probe))) {
    if (edit.kind === 'record' || edit.kind === 'meta') {
      const name = stepRecord(edit);
      const { value } = edit;
      const was = probe.doc.records[name];
      const patch = name === META_RECORD_KEY ? metaPatch(was, value) : value;
      acts.push({ do: 'record', id: name, value: patch });
    }
  }
  return control(
    rec,
    acts,
    on ? 'redo' : 'undo',
    (doc) => bookmark(doc, count),
    count === 1 ? linear : undefined
  );
}
/** The edits that a change consists of, each under the name that its receipt gave it. */
function editsIn(
  change: LocalChange
): ReadonlyArray<Replay & Pick<Change, 'id'>> {
  const { id, parts, steps } = change;
  const [step] = steps;
  if (!parts || step?.kind !== 'replace') return [change];
  const [writer, clock] = partsOf(id);
  const { anchor, focus } = step.range;
  const pieces = step.insert.value.children as readonly Piece[];
  const isPut = pieces.length > 0;
  let pos = Math.min(anchor.pos, focus.pos);
  let end = Math.max(anchor.pos, focus.pos);
  // What was deleted before the caret went from the last letter on.
  if (!isPut) for (const n of parts) pos -= Math.min(0, n);
  let at = 0;
  return parts.map((n) => {
    if (!isPut) {
      if (n < 0) pos += n;
      end = pos + Math.abs(n);
    }
    const edit: Edit = {
      ...step,
      range: { anchor: { ...anchor, pos }, focus: { ...focus, pos: end } },
      insert: piecesToSlice(slicePieces(pieces, at, at + n)),
    };
    const name = idOf(writer, clock + at);
    // Each edit takes the numbers of its letters, and a deletion takes one.
    at += isPut ? n : 1;
    if (isPut) {
      pos += n;
      end = pos;
    }
    return { id: name, steps: [edit] };
  });
}
// Re-author the local prefix exactly once. No user hook, subscription or
// capability reducer runs again while the new lineage is being assembled.
export function promote(session: DocumentSession) {
  const rec = getInternalSession(session);
  const local = rec.engine;
  if ('core' in local) return rec;
  // The other copies of the room need every id. Views keep the nodes that they hold.
  const seed = fromJSON(toJSON(local.seed));
  keepBlocks(local.seed, seed);
  let core = coreOf(local.schema, seed);
  const names = new Map<string, readonly string[]>();
  for (const change of rec.changes) {
    const { id, origin, effects } = change;
    if (origin === 'undo' || origin === 'redo') {
      const { ops, on } = must(effects[0]).value as {
        ops: string[];
        on: boolean;
      };
      ({ core } = applyOp(
        core,
        ownOp({
          id,
          size: 1,
          seen: 0,
          acts: [
            { do: 'switch', ops: ops.flatMap((op) => names.get(op) ?? op), on },
          ],
        })
      ));
      continue;
    }
    const edits = editsIn(change);
    for (const edit of edits) {
      const draft = shared(core).begin(edit.id, 0);
      replayEdits(draft, edit);
      ({ core } = draft.finish().frame);
    }
    if (change.parts) {
      names.set(
        id,
        edits.map((edit) => edit.id)
      );
    }
  }
  const frame = shared(core);
  if (
    rec.changes.length &&
    !sameJson(rec.wrap(frame).toJSON(), rec.state.doc.toJSON())
  ) {
    refuse(
      'wrong-session',
      'Local prefix does not reproduce the live document'
    );
  }
  rec.engine = frame;
  rec.changes.length = 0;
  split(rec, names);
  rec.connect(rec.room);
  return rec;
}
