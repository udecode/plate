import type {
  Anchor,
  Doc,
  EditorState,
  NodeKey,
  Point,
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
  frameOf,
  type Item,
  type Items,
  join,
  localStatus,
  place,
  restoreLocal,
  type Saved,
  saveLocal,
  switchLocal,
} from './local-history';
import { must } from './loom-helpers';
import { idOf, partsOf } from './op';
import { retained, resume } from './retained';
import {
  type LocalChange,
  type Ranged,
  fixesOf,
  getInternalSession,
  isOwn,
  mapEnds,
  nodesAt,
  toRefusal,
} from './session';
import { COUNTER, type Shared, idIn } from './shared';
import type { Trace } from './trace';
import { deepFreeze } from './tree';

/** A selection whose points and nodes are held as `P` and `K`. */
type Held<P, K> =
  | Extract<Selection, { kind: 'record' }>
  | Ranged<P>
  | { kind: 'node'; keys: readonly K[]; mode?: string }
  | { kind: 'grid'; table: K; anchor: K; focus: K }
  | null;
type Bookmark = Held<Anchor, Anchor>;
function convert<P, K, Q extends object, L>(
  held: Held<P, K>,
  point: (value: P) => Q | undefined,
  node: (value: K) => L | undefined
): Held<Q, L> {
  if (!held || held.kind === 'record') return held;
  if (held.kind === 'text' || held.kind === 'multi-range') {
    return mapEnds(held, point);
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
const remember = ({
  doc,
  selection,
}: Pick<EditorState, 'doc' | 'selection'>): Bookmark =>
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
    return nodesAt(doc, anchor).find(([, { pos }]) => pos === anchor.pos)?.[0];
  });
}

/** The selection at a local frame. It gets anchors only when the document reads otherwise by the time it is needed. */
type Near = Pick<Local, 'stamp'> & Pick<EditorState, 'selection'>;
interface Group {
  id: string;
  group?: string;
  operations: string[];
  before: Bookmark | Near;
  after: Bookmark | Near;
}
const idsOf = (groups: readonly Group[]) =>
  groups.flatMap(({ operations }) => operations);
const without = (groups: readonly Group[], ids: readonly string[]) =>
  groups.flatMap((group) => {
    const operations = group.operations.filter((id) => !ids.includes(id));
    return operations.length ? { ...group, operations } : [];
  });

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
interface HistoryStart {
  /** How many steps each side keeps. */
  readonly limit: number;
  readonly saved?: string;
  readonly undo?: Group[] | undefined;
  readonly redo?: Group[] | undefined;
}
/** The history of a session, with or without a log. */
export function attachHistory(
  session: DocumentSession,
  options: HistoryStart
): History {
  const rec = getInternalSession(session);
  const closed = nothing('session-closed');
  /** Whether groups are gone that nobody has taken back. */
  const lost = { undo: false, redo: false };
  const items: Items = new Map();
  const anchored = (held: Group['before']): Bookmark => {
    if (!held || !('stamp' in held)) return held;
    const { selection, stamp } = held;
    return remember({ doc: rec.wrap(frameOf(stamp)), selection });
  };
  const saved = (groups: readonly Group[]) =>
    groups.map((group) => ({
      ...group,
      before: anchored(group.before),
      after: anchored(group.after),
    }));
  /** How to switch edits that the log has forgotten. */
  const traces = new Map<string, readonly Trace[]>();
  let open = false;
  let detached = false;
  /** Moves the steps of a running undo or redo to the other side. */
  let settling: ((id: string) => void) | null = null;
  const limit = Math.max(0, Math.trunc(options.limit));
  const kept = (groups: Group[] = []) => (limit ? groups.slice(-limit) : []);
  let undo = kept(options.undo);
  let redo = kept(options.redo);
  const all = () => [...undo, ...redo];
  if (options.saved) {
    const data = canonicalParse<
      Saved & { undo: Group[]; redo: Group[]; traces?: Record<string, Trace[]> }
    >(options.saved);
    if (!Array.isArray(data.undo) || !Array.isArray(data.redo)) {
      throw new KernelRefusalError('malformed', 'Invalid history');
    }
    const isShared = 'core' in rec.engine && rec.seen !== undefined;
    if (isShared && rec.room === data.room && isOwn(rec, data)) {
      // The replica has brought the edits back, and the history only names them.
      for (const [name, steps] of Object.entries(data.traces ?? {})) {
        traces.set(name, steps);
      }
    } else if ('core' in rec.engine) resume(session, data);
    else restoreLocal(rec, rec.engine, items, data);
    [undo, redo] = [kept(data.undo), kept(data.redo)];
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
    const named = new Set(idsOf(all()));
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
      for (const name of idsOf(groups)) {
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
    undo = [];
    redo = [];
    lost.undo = false;
    lost.redo = false;
    open = false;
  }
  function observe(
    { before, after }: Receipt,
    meta: Parameters<DocumentSession['update']>[1],
    previous: typeof rec.engine,
    change: LocalChange
  ) {
    const isTurn = change.origin === 'undo' || change.origin === 'redo';
    if (isTurn) settling?.(change.id);
    if (isTurn || meta?.save === false) return;
    const next = rec.engine;
    // Not a number when it took none.
    const item: Item = { change, size: rec.clock - partsOf(change.id)[1] };
    const add = () =>
      items.set(
        change.id,
        'core' in previous || 'core' in next
          ? item
          : place(change, must(item.size), previous, next)
      );
    const near = (state: EditorState, { stamp }: Indexed) =>
      stamp ? { selection: state.selection, stamp } : remember(state);
    const prev = undo.at(-1);
    if (
      open &&
      prev &&
      meta?.merge !== false &&
      (meta?.merge || (meta?.group !== undefined && meta.group === prev.group))
    ) {
      const last = items.get(must(prev.operations.at(-1)));
      const joined = last && join(rec, last, item);
      if (joined) items.set(joined.change.id, joined);
      else {
        add();
        prev.operations.push(change.id);
      }
      prev.after = near(after, next);
    } else {
      add();
      undo.push({
        id: change.id,
        operations: [change.id],
        before: near(before, previous),
        after: near(after, next),
        ...(meta?.group !== undefined && { group: meta.group }),
      });
    }
    const drop = (groups: readonly Group[]) => {
      for (const id of idsOf(groups)) items.delete(id);
    };
    if (undo.length > limit) drop(undo.splice(0, 1));
    drop(redo.splice(0));
    lost.redo = false;
    open = true;
  }
  rec.observers.add(observe);
  function split(names: ReadonlyMap<string, readonly string[]>) {
    for (const group of all()) {
      group.operations = group.operations.flatMap((id) => names.get(id) ?? id);
    }
    for (const id of names.keys()) items.delete(id);
  }
  const keeper = { settle, keep, split };
  rec.keepers.add(keeper);
  const unsubscribe = session.subscribe(({ change }) => {
    if (change.origin === 'remote') {
      items.clear();
      // The authority refused operations of this writer, and their numbers are free again.
      const isGone = (id: string) => partsOf(id)[1] >= rec.clock;
      const gone = idsOf(all()).filter(isGone);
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
    return rec.state.schema.rules.flatMap((rule) =>
      fixesOf(rule, rec.state.doc, next, dirty)
    );
  };
  function replay(
    source: Group[],
    dest: Group[],
    on: boolean,
    settled?: () => void
  ): Turn {
    if (detached || rec.detached) return closed;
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
    const bookmark = (doc: Doc, n: number, stamp?: object) => {
      count = n;
      const held = must(source.at(-n))[on ? 'after' : 'before'];
      return held && 'stamp' in held && held.stamp === stamp
        ? held.selection
        : deepFreeze(recall(doc, anchored(held)));
    };
    // Listeners hear of the change next, and what they write is a step after this one.
    settling = (id) => {
      settling = null;
      // The oldest first.
      const popped = source.splice(-count);
      if (on) popped.reverse();
      const names = idsOf(popped);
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
    const groups = source.map(({ operations }) => operations).reverse();
    const effectsOf = (names: readonly string[]) =>
      names.flatMap(
        (id) =>
          items.get(id)?.change.effects.filter(({ key }) => key !== 'switch') ??
          []
      );
    try {
      let frame = rec.engine;
      let effects = effectsOf(ops);
      let size = 0;
      if ('core' in frame) {
        const { core } = frame;
        if (
          !effects.length ||
          ops.some((name) => recordOf(core.ops, idIn(name)))
        ) {
          return turned(
            frame.replay(rec, groups, on, bookmark, repairs, linear, traces)
          );
        }
      } else {
        // Up to the first group that makes a difference. Only the last one when none does, because something outside of
        // the history has deleted what they wrote.
        const base = frame;
        let probe = base;
        for (const [i, names] of groups.entries()) {
          probe = switchLocal(probe, items, { ops: names, on });
          const isOther =
            !isSameDoc(probe.doc, base.doc) || effectsOf(names).length > 0;
          if (!i || isOther) [frame, count] = [probe, i + 1];
          if (isOther) break;
        }
        const names = groups.slice(0, count);
        if (!on) names.reverse();
        const switched = names.flat();
        effects = effectsOf(switched);
        if (frame !== base) {
          size = 1;
          const patches = repairs(frame);
          if (patches.length) {
            const id = idOf(rec.writer, rec.clock);
            ({ frame, size } = applyLocal(frame, id, { steps: patches }));
          }
          frame = { ...frame, order: base.order + 1 };
          const value = {
            ops: switched,
            on,
            ...(patches.length && { patches: canonicalStringify(patches) }),
          };
          effects.unshift({ key: 'switch', value });
        }
      }
      const receipt = rec.publish({
        frame,
        op: null,
        size,
        origin: on ? 'redo' : 'undo',
        ...(count === 1 && linear),
        effects: deepFreeze(effects),
        selection: bookmark(rec.wrap(frame), count, frame.stamp),
      });
      return { ok: true, receipt };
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
    revert(name) {
      const { engine, changes } = rec;
      const isLocal = !('core' in engine);
      const id = isLocal ? changeWith(items, name) : name;
      const status = (each: string) => {
        if (isLocal) return localStatus(changes, each);
        const record = recordOf(engine.core.ops, each);
        return (
          record && {
            on: record.on,
            turn: record.op.acts.find((act) => act.do === 'switch'),
          }
        );
      };
      const hit = status(id);
      const operations = [...(hit?.turn?.ops ?? [id])];
      if (!hit || (isLocal && !operations.every((each) => items.has(each)))) {
        return nothing('missing', [name]);
      }
      const on = hit.turn?.on === false;
      if (status(must(operations[0]))?.on === on) return nothing('empty');
      const before = remember(session.state);
      return replay([{ id, operations, before, after: before }], [], on, () => {
        undo = without(undo, operations);
        redo = without(redo, operations);
      });
    },
    save: () =>
      canonicalStringify({
        ...('core' in rec.engine
          ? retained(session)
          : saveLocal(rec, rec.engine)),
        redo: saved(redo),
        undo: saved(undo),
        ...(traces.size > 0 && { traces: Object.fromEntries(traces) }),
      }),
    undo: () => replay(undo, redo, false),
  };
}
/** Edits from before the session had a log, for a history that takes over there. */
export interface Taken {
  /** The first and the last of them. The log knows those between. */
  readonly first: string;
  readonly last: string;
  readonly before: EditorState;
  readonly after: EditorState;
}
/** Undo stack depth, serialized history state, and handoff options for a document session. */
export interface HistoryOptions extends Omit<HistoryStart, 'undo' | 'redo'> {
  /** What another history had, for one that goes on from there with the log. */
  readonly taken?: {
    readonly undo: readonly Taken[];
    readonly redo: readonly Taken[];
  };
}
/** The history of a session with a log. */
export function historyOn(
  session: DocumentSession,
  { taken, ...options }: HistoryOptions
): History {
  const { ops } = getInternalSession(session).core;
  const groupOf = ({ first, last, before, after }: Taken): Group => {
    const [writer, from] = partsOf(first);
    const to = partsOf(last)[1];
    const operations: string[] = [];
    for (const { key, value } of ops.get(writer)?.from(from) ?? []) {
      if (key > to) break;
      operations.push(value.op.id);
    }
    return {
      id: first,
      operations,
      before: remember(before),
      after: remember(after),
    };
  };
  return attachHistory(session, {
    ...options,
    undo: taken?.undo.map(groupOf),
    redo: taken?.redo.map(groupOf),
  });
}
