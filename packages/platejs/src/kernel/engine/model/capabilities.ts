import type {
  Anchor,
  Doc,
  EditorState,
  NodeKey,
  Point,
  Step,
  DocumentSession,
  History,
  Receipt,
  Result,
  Selection,
  Turn,
} from '../../model/types';
import type { Indexed } from './anchor';
import {
  KernelRefusalError,
  canonicalParse,
  canonicalStringify,
} from './canonical';
import { type Core, recordOf } from './core';
import { dirtyKeys, isSameDoc } from './dirty';
import type { Local } from './local';
import {
  applyLocal,
  changeWith,
  type Item,
  type Items,
  join,
  localStatus,
  restoreLocal,
  type Saved,
  saveLocal,
  switchLocal,
} from './local-history';
import { must } from './loom-helpers';
import { idOf, partsOf } from './op';
import { retained, resume } from './retained';
import {
  type Session,
  getInternalSession,
  saveHeader,
  toRefusal,
} from './session';
import { COUNTER, type Shared, idIn } from './shared';
import type { Trace } from './trace';
import { deepFreeze } from './tree';

type Ends<P> = { readonly anchor: P; readonly focus: P };
/** A selection whose points and nodes are held as `P` and `K`. */
type Held<P, K> =
  | Extract<Selection, { kind: 'record' }>
  | { kind: 'text'; range: Ends<P> }
  | { kind: 'multi-range'; ranges: ReadonlyArray<Ends<P>>; primary: number }
  | { kind: 'node'; keys: readonly K[]; mode?: string }
  | { kind: 'grid'; table: K; anchor: K; focus: K }
  | null;
type Bookmark = Held<Anchor, Anchor>;
function convert<P, K, Q, L>(
  held: Held<P, K>,
  point: (value: P) => Q | undefined,
  node: (value: K) => L | undefined
): Held<Q, L> {
  if (!held || held.kind === 'record') return held;
  const span = (range: Ends<P>) => {
    const anchor = point(range.anchor);
    const focus = point(range.focus);
    return anchor && focus ? { anchor, focus } : undefined;
  };
  if (held.kind === 'text') {
    const range = span(held.range);
    return range ? { ...held, range } : null;
  }
  if (held.kind === 'multi-range') {
    const ranges = held.ranges.flatMap((range) => span(range) ?? []);
    const primary = Math.min(held.primary, ranges.length - 1);
    return ranges.length ? { ...held, ranges, primary } : null;
  }
  if (held.kind === 'node') {
    const keys = held.keys.flatMap((key) => node(key) ?? []);
    return keys.length ? { ...held, keys } : null;
  }
  const table = node(held.table);
  const anchor = node(held.anchor);
  const focus = node(held.focus);
  return table && anchor && focus ? { ...held, table, anchor, focus } : null;
}
const remember = ({ doc, selection }: EditorState): Bookmark =>
  convert(
    selection,
    (value: Point) => doc.anchor(value),
    (key: NodeKey) => {
      const hit = doc.node(key);
      return hit ? doc.anchor(hit.at) : undefined;
    }
  );
function recall(doc: Doc, bookmark: Bookmark): Selection | null {
  const at = (anchor: Anchor) => doc.locate(anchor).pieces[0]?.anchor;
  return convert(bookmark, at, (held) => {
    const anchor = at(held);
    if (!anchor || anchor.pos >= doc.size(anchor.root)) return undefined;
    const focus = { ...anchor, pos: anchor.pos + 1 };
    for (const [key, { pos }] of doc.nodes({ anchor, focus })) {
      if (pos === anchor.pos) return key;
    }
    return undefined;
  });
}

interface Group {
  id: string;
  group?: string;
  operations: string[];
  before: Bookmark;
  after: Bookmark;
}
/** Edits from before the session had a log, for a history that takes over there. */
export interface Taken {
  /** The first and the last of them. The log knows those between. */
  readonly first: string;
  readonly last: string;
  /** They took something back, and switching them off does it again. */
  readonly counters?: boolean;
  readonly before: EditorState;
  readonly after: EditorState;
  readonly group?: string | undefined;
}
const without = (groups: readonly Group[], ids: readonly string[]) =>
  groups.flatMap((group) => {
    const operations = group.operations.filter((id) => !ids.includes(id));
    return operations.length ? { ...group, operations } : [];
  });

/** What a history needs on a session without a log, and to bring a log back from its own saved text. */
type OffLog = {
  applyLocal: typeof applyLocal;
  changeWith: typeof changeWith;
  join: typeof join;
  localStatus: typeof localStatus;
  restoreLocal: typeof restoreLocal;
  saveLocal: typeof saveLocal;
  switchLocal: typeof switchLocal;
  resume: typeof resume;
  retained: typeof retained;
  revert: typeof revert;
  turnLocal: typeof turnLocal;
};
export const attachHistory = (
  session: DocumentSession,
  options: Pick<HistoryOptions, 'limit' | 'saved'>
): History =>
  historyOn(session, options, {
    applyLocal,
    changeWith,
    join,
    localStatus,
    restoreLocal,
    saveLocal,
    switchLocal,
    resume,
    retained,
    revert,
    turnLocal,
  });
/**
 * Switches groups of a session without a log, up to the first one that makes a difference. Only the last one when none
 * does, because something outside of the history has deleted what they wrote.
 */
function turnLocal(
  rec: Session,
  base: Local,
  items: Items,
  groups: ReadonlyArray<readonly string[]>,
  on: boolean,
  repairs: (frame: Indexed) => readonly Step[],
  bookmark: (doc: Doc, count: number) => Selection | null,
  linear?: Pick<Receipt['change'], 'steps' | 'inverse'>
): Receipt {
  let frame = base;
  let probe = base;
  let count = 1;
  for (const [i, ops] of groups.entries()) {
    probe = switchLocal(probe, items, { ops, on });
    const hasEffects = ops.some(
      (id) => (items.get(id)?.change.effects.length ?? 0) > 0
    );
    const changes = !isSameDoc(probe.doc, base.doc) || hasEffects;
    if (!i || changes) [frame, count] = [probe, i + 1];
    if (changes) break;
  }
  const turned = groups.slice(0, count);
  const ops = (on ? turned : turned.reverse()).flat();
  const customEffects = ops.flatMap(
    (id) =>
      items
        .get(id)
        ?.change.effects.filter((effect) => effect.key !== 'switch') ?? []
  );
  const hasDocOps = ops.some((id) => (items.get(id)?.size ?? 0) > 0);
  frame = { ...frame, order: base.order + (hasDocOps ? 1 : 0) };
  const patches = hasDocOps ? repairs(frame) : [];
  let size = hasDocOps ? 1 : 0;
  if (patches.length) {
    const edit = applyLocal(frame, idOf(rec.writer, rec.clock), patches);
    frame = { ...edit.frame, order: frame.order };
    ({ size } = edit);
  }
  return rec.publish({
    frame,
    op: null,
    size,
    origin: on ? 'redo' : 'undo',
    ...(count === 1 && linear),
    effects: deepFreeze([
      ...(hasDocOps
        ? [
            {
              key: 'switch',
              value: {
                ops,
                on,
                ...(patches.length && {
                  patches: canonicalStringify(patches),
                }),
              },
            },
          ]
        : []),
      ...customEffects,
    ]),
    selection: bookmark(rec.wrap(frame), count),
  });
}
const nothing = (reason: string, blockers: readonly string[] = []): Turn => ({
  ok: false,
  reason,
  blockers,
});
/** The result of an undo or redo, in the words of a history. */
const turned = (result: Result<void>): Turn => {
  if (result.status === 'committed') {
    return { ok: true, receipt: result.receipt };
  }
  return result.status === 'refused'
    ? nothing(result.code, result.blockers)
    : nothing('empty');
};
/** Takes back one change, or brings it back, wherever it is in the history. */
function revert(
  { engine, changes }: Session,
  items: Items,
  name: string,
  turn: (operations: string[], on: boolean) => Turn
): Turn {
  const changeId = 'core' in engine ? name : changeWith(items, name);
  const status = (id: string) => {
    if (!('core' in engine)) return localStatus(changes, id);
    const record = recordOf(engine.core.ops, id);
    return (
      record && {
        on: record.on,
        turn: record.op.acts.find((act) => act.do === 'switch'),
      }
    );
  };
  const hit = status(changeId);
  const operations = [...(hit?.turn?.ops ?? [changeId])];
  if (!hit || !('core' in engine || operations.every((id) => items.has(id)))) {
    return nothing('missing', [name]);
  }
  const on = hit.turn?.on === false;
  if (status(must(operations[0]))?.on === on) return nothing('empty');
  return turn(operations, on);
}
/** Undo stack depth, serialized history state, and handoff options for a document session. */
export interface HistoryOptions {
  readonly limit: number;
  readonly saved?: string;
  /** What another history had, for one that goes on from there with the log. */
  readonly taken?: {
    readonly undo: readonly Taken[];
    readonly redo: readonly Taken[];
  };
}
/** The history of a session. Without `local` it only works on one that has a log. */
export function historyOn(
  session: DocumentSession,
  options: HistoryOptions,
  local?: OffLog
): History {
  const rec = getInternalSession(session);
  if (!local && !('core' in rec.engine)) {
    throw new KernelRefusalError('wrong-session', 'This history needs a log');
  }
  const closed = nothing('session-closed');
  /** Whether groups are gone that nobody has taken back. */
  const lost = { undo: false, redo: false };
  let undo: Group[] = [];
  let redo: Group[] = [];
  const items: Items = new Map();
  /** How to switch edits that the log has forgotten. */
  const traces = new Map<string, readonly Trace[]>();
  let open = false;
  let detached = false;
  /** Moves the steps of a running undo or redo to the other side. */
  let settling: ((id: string) => void) | null = null;
  const limit = Math.max(0, Math.trunc(options.limit));
  if (options.taken && limit) {
    const take = (groups: readonly Taken[]) =>
      groups
        .slice(-limit)
        .map(({ first, last, counters, before, after, group }): Group => {
          const [writer, from] = partsOf(first);
          const operations: string[] = [];
          for (const { key, value } of rec.core.ops.get(writer)?.from(from) ??
            []) {
            if (key > partsOf(last)[1]) break;
            operations.push(
              counters ? `${COUNTER}${value.op.id}` : value.op.id
            );
          }
          const held = { before: remember(before), after: remember(after) };
          return {
            id: first,
            operations,
            ...held,
            ...(group !== undefined && { group }),
          };
        });
    [undo, redo] = [take(options.taken.undo), take(options.taken.redo)];
  }
  if (options.saved) {
    const data = canonicalParse<
      Saved & { undo: Group[]; redo: Group[]; traces?: Record<string, Trace[]> }
    >(options.saved);
    if (!Array.isArray(data.undo) || !Array.isArray(data.redo)) {
      throw new KernelRefusalError('malformed', 'Invalid history');
    }
    const isShared = 'core' in rec.engine && rec.seen !== undefined;
    if (
      isShared &&
      rec.room === data.room &&
      rec.actor === data.actor &&
      rec.epoch === data.epoch &&
      data.schema === session.state.schema.id
    ) {
      // The replica has brought the edits back, and the history only names them.
      for (const [name, steps] of Object.entries(data.traces ?? {})) {
        traces.set(name, steps);
      }
    } else if (!local) {
      throw new KernelRefusalError(
        'wrong-session',
        'It is the history of another document'
      );
    } else if ('core' in rec.engine) {
      local.resume(session, data);
    } else local.restoreLocal(rec, rec.engine, items, data);
    undo = limit ? data.undo.slice(-limit) : [];
    redo = limit ? data.redo.slice(-limit) : [];
    if (isShared) forget();
  }
  function left(nextUndo: Group[], nextRedo: Group[]) {
    lost.undo ||= nextUndo.length < undo.length;
    lost.redo ||= nextRedo.length < redo.length;
    [undo, redo] = [nextUndo, nextRedo];
  }
  /** Lets go of entries from the last one on that nothing can switch any more. */
  function forget(core = rec.core) {
    const isKnown = (name: string) =>
      traces.has(name) ||
      recordOf(core.ops, idIn(name)) !== null ||
      (items.get(name)?.change.effects.length ?? 0) > 0;
    const cut = (groups: readonly Group[]) =>
      groups.slice(
        groups.findLastIndex(({ operations }) => !operations.every(isKnown)) + 1
      );
    left(cut(undo), cut(redo));
    const named = new Set(
      [...undo, ...redo].flatMap(({ operations }) => operations)
    );
    for (const name of traces.keys()) if (!named.has(name)) traces.delete(name);
  }
  function keep(last: Core, next: Core | null, refused: readonly string[]) {
    const { engine } = rec;
    if (!next || !('core' in engine)) {
      items.clear();
      traces.clear();
      left([], []);
      return;
    }
    if (refused.length) left(without(undo, refused), without(redo, refused));
    trace(engine, last, next);
    forget(next);
  }
  /** Writes down how to switch the edits that only the last state knows. */
  function trace(engine: Shared, last: Core, next: Core) {
    for (const [groups, on] of [
      [undo, false],
      [redo, true],
    ] as const) {
      for (const name of groups.flatMap(({ operations }) => operations)) {
        const id = idIn(name);
        if (traces.has(name) || recordOf(next.ops, id)) continue;
        const steps = engine.traceOf(last, id, on !== name.startsWith(COUNTER));
        if (steps) {
          traces.set(
            name,
            steps.map((step) => engine.carried(step, rec.writer, last, next))
          );
        }
      }
    }
  }
  function settle(last: Core, next: Core) {
    const { engine } = rec;
    if (!('core' in engine)) return;
    for (const [name, steps] of traces) {
      traces.set(
        name,
        steps.map((step) => engine.carried(step, rec.writer, last, next))
      );
    }
    trace(engine, last, next);
  }
  function clear() {
    items.clear();
    traces.clear();
    undo.length = 0;
    redo.length = 0;
    lost.undo = false;
    lost.redo = false;
    open = false;
  }
  function observe(
    receipt: Receipt,
    meta: Parameters<DocumentSession['update']>[1],
    previous: typeof rec.engine
  ) {
    const { change, before, after } = receipt;
    const isTurn = change.origin === 'undo' || change.origin === 'redo';
    if (isTurn) settling?.(change.id);
    if (isTurn || meta?.save === false) return;
    const next = rec.engine;
    const item: Item =
      !('core' in previous) && !('core' in next)
        ? {
            change,
            before: previous,
            after: next,
            size: change.steps.length ? rec.clock - partsOf(change.id)[1] : 0,
          }
        : { change };
    const prev = undo.at(-1);
    if (
      open &&
      prev &&
      meta?.merge !== false &&
      (meta?.merge || (meta?.group !== undefined && meta.group === prev.group))
    ) {
      const last = items.get(must(prev.operations.at(-1)));
      const joined = last && local?.join(rec, last, item);
      if (joined) items.set(joined.change.id, joined);
      else {
        items.set(change.id, item);
        prev.operations.push(change.id);
      }
      prev.after = remember(after);
    } else {
      items.set(change.id, item);
      undo.push({
        id: change.id,
        operations: [change.id],
        before: remember(before),
        after: remember(after),
        ...(meta?.group !== undefined && { group: meta.group }),
      });
      if (undo.length > limit) {
        for (const id of must(undo.shift()).operations) items.delete(id);
      }
    }
    for (const group of redo) {
      for (const id of group.operations) items.delete(id);
    }
    redo.length = 0;
    lost.redo = false;
    open = true;
  }
  rec.observers.add(observe);
  const keeper = { settle, keep };
  rec.keepers.add(keeper);
  const unsubscribe = session.subscribe(({ change }) => {
    if (change.origin === 'remote') {
      items.clear();
      // The authority refused operations of this writer, and their numbers are free again.
      const isGone = (id: string) => partsOf(id)[1] >= rec.clock;
      const gone = [...undo, ...redo].flatMap((group) =>
        group.operations.filter(isGone)
      );
      if (gone.length) left(without(undo, gone), without(redo, gone));
    }
    if (
      change.steps.length &&
      change.steps.every((step) => step.kind === 'selection')
    ) {
      open = false;
    }
  });

  const repairs = (frame: Indexed) => {
    const next = rec.wrap(frame);
    const dirty = dirtyKeys(rec.engine.doc, frame.doc, rec.id);
    return rec.state.schema.rules.flatMap((r) =>
      r.check(rec.state.doc, next, dirty)
    );
  };
  function replay(
    source: Group[],
    dest: Group[],
    on: boolean,
    settled?: () => void
  ): Turn {
    if (detached || rec.destroyed || rec.detached) return closed;
    const group = source.at(-1);
    if (!group) {
      return nothing(lost[on ? 'redo' : 'undo'] ? 'dropped' : 'empty');
    }
    const ops = group.operations;
    const changes = ops.flatMap((id) => items.get(id)?.change ?? []);
    const forward = changes.flatMap((c) => c.steps);
    const backward = changes.reverse().flatMap((c) => c.inverse);
    const linear =
      changes.length === ops.length && changes.every((c) => c.origin === 'user')
        ? { steps: on ? forward : backward, inverse: on ? backward : forward }
        : undefined;
    let count = 1;
    const bookmark = (doc: Doc, n: number) => {
      count = n;
      return deepFreeze(
        recall(doc, must(source.at(-n))[on ? 'after' : 'before'])
      );
    };
    // Listeners hear of the change next, and what they write is a step after this one.
    settling = (id) => {
      settling = null;
      // The oldest first.
      const popped = source.splice(-count);
      if (on) popped.reverse();
      const names = popped.flatMap((g) => g.operations);
      const forgotten = names.filter((name) => traces.has(name));
      dest.push({
        ...must(popped[0]),
        operations: [
          ...names.filter((name) => !traces.has(name)),
          // This one did what the log could not, so switching it off takes that back.
          ...(forgotten.length ? [`${on ? '' : COUNTER}${id}`] : []),
        ],
        after: must(popped.at(-1)).after,
      });
      for (const name of forgotten) traces.delete(name);
      open = false;
      settled?.();
    };
    const current = rec.engine;
    const groups = source.map(({ operations }) => operations).reverse();
    try {
      if ('core' in current) {
        const customEffects = ops.flatMap(
          (id) =>
            items
              .get(id)
              ?.change.effects.filter((effect) => effect.key !== 'switch') ?? []
        );
        const isEffectOnly =
          customEffects.length > 0 &&
          ops.every((name) => recordOf(current.core.ops, idIn(name)) === null);
        if (isEffectOnly) {
          const receipt = rec.publish({
            frame: current,
            op: null,
            size: 0,
            origin: on ? 'redo' : 'undo',
            effects: deepFreeze(customEffects),
            selection: bookmark(rec.wrap(current), 1),
          });
          return turned({ status: 'committed', value: undefined, receipt });
        }
        return turned(
          current.replay(rec, groups, on, bookmark, repairs, linear, traces)
        );
      }
      const receipt = must(local).turnLocal(
        rec,
        current,
        items,
        groups,
        on,
        repairs,
        bookmark,
        linear
      );
      return turned({ status: 'committed', value: undefined, receipt });
    } catch (error) {
      return turned(toRefusal(error));
    } finally {
      settling = null;
    }
  }
  return {
    boundary() {
      open = false;
    },
    get canRedo() {
      return !detached && redo.length > 0;
    },
    get canUndo() {
      return !detached && undo.length > 0;
    },
    clear,
    detach() {
      items.clear();
      detached = true;
      rec.observers.delete(observe);
      rec.keepers.delete(keeper);
      unsubscribe();
    },
    redo: () => replay(redo, undo, true),
    revert: (changeId) =>
      must(local).revert(rec, items, changeId, (operations, on) => {
        if (detached) return closed;
        const before = remember(session.state);
        return replay(
          [{ id: changeId, operations, before, after: before }],
          [],
          on,
          () => {
            undo = without(undo, operations);
            redo = without(redo, operations);
          }
        );
      }),
    save: () =>
      canonicalStringify({
        ...(!local
          ? saveHeader(rec)
          : 'core' in rec.engine
            ? local.retained(session)
            : local.saveLocal(rec, rec.engine)),
        redo,
        undo,
        ...(traces.size > 0 && { traces: Object.fromEntries(traces) }),
      }),
    undo: () => replay(undo, redo, false),
  };
}
