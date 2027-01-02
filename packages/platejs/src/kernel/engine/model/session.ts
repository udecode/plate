import {
  type Anchor,
  type Batch,
  batches,
  type CapabilitySlot,
  type Change,
  type Doc,
  type DocumentJSON,
  type DocumentSession,
  type EditorState,
  type Json,
  type Mapping,
  type NodeKey,
  type Point,
  type Program,
  type Receipt,
  recall,
  type Result,
  type Rule,
  type Selection,
  type Span,
  type Step,
  type Transaction,
} from '../../model/types';
import { anchorAt, locate, mapCapture } from './anchor';
import type { Indexed } from './anchor';
import type { Draft } from './author';
import {
  assertValidSelection,
  assertValidSpan,
  compileProgram,
  mappedToMapping,
  piecesToSlice,
  openDocument,
  point as pointIn,
  projectRoot,
  type Lowered,
  type Writer,
  wrapDoc,
  writesOf,
} from './bridge';
import { KernelRefusalError, copyJson, refuse } from './canonical';
import { type Arrival, propsOf } from './change';
import type { Core } from './core';
import { type Dirty, dirtyKeys } from './dirty';
import {
  type Doc as G3Doc,
  MAIN,
  type Piece,
  type RootId,
  endOf,
  isInt,
  isShell,
  piecesSize,
  resolve,
  rootOf,
  shared,
  sliceTree,
  treeAt,
} from './doc';
import { type Local, type Repaired, local } from './local';
import { must } from './loom-helpers';
import { type Op, type Writes, idOf, isWriter } from './op';
import type { Shared } from './shared';
import type { Stacks } from './stacks';
import { type Tree, deepFreeze } from './tree';

let sessionCounter = 0;
export type UpdateMeta = NonNullable<Parameters<DocumentSession['update']>[1]>;
type Marks = EditorState['storedMarks'];
type Mutation = {
  frame: Local | Shared;
  plans?: Plans | undefined;
  op: Op | null;
  size?: number;
  origin: Change['origin'];
  steps?: readonly Step[];
  inverse?: readonly Step[];
  /** How many of the steps are repairs. They are the last ones. */
  repairs?: number;
  selection?: Selection | null | undefined;
  storedMarks?: Marks;
  effects?: Change['effects'];
  meta?: UpdateMeta | undefined;
  /** Who wrote it and its name, when that is not this session. */
  actor?: string;
  id?: string;
  /** What came from the room, for a commit of origin `remote`. */
  arrived?: readonly Arrival[];
  /** Runs once it is in, before anybody hears of it. */
  settle?: () => void;
  /** The elements that differ, when the rules have asked for them. */
  dirty?: Dirty | undefined;
  /** Custom admission check when a proposal leaves the base doc unchanged. */
  admit?: Program['admit'] | undefined;
};
type Observer = (
  receipt: Receipt,
  meta: UpdateMeta | undefined,
  before: Local | Shared,
  stored: LocalChange
) => void;

type Guard = { element: string; plan: unknown };
type Plans = Record<number, { count: number; guard?: Guard }>;
/** An edit as a session without a log keeps it. It has no selections, because an undo has its own. */
export type LocalChange = Change & {
  plans?: Plans | undefined;
  /** How many of the steps are repairs. They are the last ones, and a replay makes them again. */
  repairs?: number | undefined;
  /** How many numbers it took, when it is more than one edit. */
  size?: number;
  /** The edits that were joined in it: how many letters each typed or deleted, below zero for those before the caret. */
  parts?: number[];
};
/** What a replay needs of a change. */
export type Replay = Pick<LocalChange, 'steps' | 'plans' | 'repairs'>;
export interface Builder extends Batch {
  readonly lower: (step: Step) => Lowered;
  readonly collect: (edit: Step, delta: number) => void;
  readonly apply: (tr: Lowered) => void;
  readonly plan: (count: number, guard?: Guard) => void;
}
/** Takes steps that hold nothing from outside but snapshots. */
export function batch(tx: Transaction, edits: readonly Step[], guard?: Guard) {
  const open = batches.get(tx) as Builder | undefined;
  if (!open) tx.refuse('session-closed');
  if (!edits.length) return;
  open.plan(edits.length, guard);
  open.apply(
    lowerBatch(edits.map(deepFreeze), open.lower, guard, open.collect)
  );
}
function lowerBatch(
  edits: readonly Step[],
  lower: Writer['lower'],
  guard?: Guard,
  collect?: (edit: Step, delta: number) => void
): Lowered {
  const drafts: Draft[] = [];
  let root: RootId | undefined;
  for (const edit of edits) {
    const tr = lower(edit);
    const [items] = tr.g3Steps;
    if (
      !Array.isArray(items) ||
      items.length !== 1 ||
      tr.g3Steps.length !== 1 ||
      (root !== undefined && root !== tr.root)
    ) {
      refuse('invalid-plan');
    }
    const draft: Draft = items[0];
    ({ root } = tr);
    drafts.push(draft);
    collect?.(edit, piecesSize(draft.insert ?? []) - (draft.to - draft.from));
  }
  if (root === undefined) refuse('invalid-plan');
  return {
    root,
    repair: true,
    g3Steps: guard
      ? [{ guard: guard.element, plan: guard.plan }, drafts]
      : [drafts],
  };
}
// A guarded batch is one edit against the same snapshot. Sequential replay
// would assign different tokens to its cells and lose the topology check.
export function replayEdits(
  draft: Writer,
  { steps, plans, repairs = 0 }: Replay
) {
  for (let i = 0; i < steps.length - repairs;) {
    const plan = plans?.[i];
    if (plan) {
      const stop = i + plan.count;
      if (!isInt(stop, i + 1, steps.length)) refuse('invalid-plan');
      draft.apply(lowerBatch(steps.slice(i, stop), draft.lower, plan.guard));
      i = stop;
    } else {
      const step = must(steps[i]);
      i += 1;
      if (step.kind !== 'selection') draft.apply(draft.lower(step));
    }
  }
}
const sessions = new WeakMap<DocumentSession, Session>();
function once<T>(make: () => T): () => T {
  let made: { readonly value: T } | undefined;
  return () => (made ??= { value: make() }).value;
}
export function saveHeader(rec: Session) {
  const { actor, writer, clock, room, epoch } = rec;
  return {
    actor,
    writer,
    clock,
    room,
    epoch,
    document: room,
    order: rec.engine.order,
    schema: rec.state.schema.id,
    version: 1 as const,
  };
}
/** Whether what was saved is of the same kind of document, and by the same person. */
export const isOwn = (
  rec: Session,
  data: ReturnType<typeof saveHeader>,
  anyActor = false
) =>
  data.version === 1 &&
  data.schema === rec.state.schema.id &&
  (anyActor || data.actor === rec.actor) &&
  data.epoch === rec.epoch &&
  data.room === data.document &&
  isInt(data.clock);
export function getInternalSession(session: DocumentSession): Session {
  const internal = sessions.get(session);
  if (!internal) refuse('wrong-session');
  return internal;
}
export const refused = (
  code: string,
  blockers: readonly string[] = []
): Result<never> => ({ blockers, code, status: 'refused' });
export function toRefusal(error: unknown): Result<never> {
  if (error instanceof KernelRefusalError) {
    return refused(error.code, error.blockers);
  }
  throw error;
}

export function mapPointAcrossCores(
  beforeCore: Indexed,
  afterCore: Indexed,
  target: Span | Point,
  doc?: Doc
): Mapping {
  const range = 'anchor' in target ? target : { anchor: target, focus: target };
  const { anchor } = range;
  const { root, from, to } = assertValidSpan(beforeCore.doc, range);
  const cap =
    'anchor' in target
      ? { root, runs: must(beforeCore.lines[root]).weave.runsIn(from, to) }
      : { root, anchor: anchorAt(beforeCore, from, anchor.assoc, root) };
  const mapped = mappedToMapping(
    mapCapture(afterCore, cap),
    root,
    anchor.assoc
  );
  if (!doc || treeAt(afterCore.doc, root)) return mapped;
  return {
    ...mapped,
    conflicts: [...mapped.conflicts, 'root-gone'],
    deleted: afterCore.lines[root]
      ? mapped.deleted
      : [
          {
            at: { ...anchor, pos: from },
            by: ['settled'],
            slice: doc.slice(range),
          },
        ],
  };
}

/** The steps of one round of repairs, the last one in the document first. */
function repairSteps({ root, edits, was, now }: Repaired) {
  const [before, after] = [was, now].map(({ doc }) => rootOf(doc, root)) as [
    Tree,
    Tree,
  ];
  const at = (pos: number) => pointIn(root, pos);
  const replace = (from: number, to: number, insert: readonly Piece[]) => ({
    edit: {
      kind: 'replace',
      fit: 'precise',
      range: { anchor: at(from), focus: at(to) },
      insert: piecesToSlice(insert),
    } as Step,
    delta: piecesSize(insert) - (to - from),
  });
  const isWhole = (pieces: readonly Piece[]) => !pieces.some(isShell);
  const order = [...edits].sort((a, b) => b.from - a.from || b.to - a.to);
  if (
    order.every(
      ({ from, to, attrs, insert = [] }) =>
        attrs || (isWhole(insert) && isWhole(sliceTree(before, from, to)))
    )
  ) {
    return order.map(({ from, to, attrs, insert = [] }) => {
      if (!attrs) return replace(from, to, insert);
      const edit: Step = { kind: 'props', at: at(from), ...propsOf(attrs) };
      return { edit, delta: 0 };
    });
  }
  // A shell that comes or goes is told as new content for the blocks around it.
  let from = Math.min(...edits.map((edit) => edit.from));
  let to = Math.max(...edits.map((edit) => edit.to));
  const [a, b] = [resolve(before, from), resolve(before, to)];
  const depth = shared(a, b);
  from = a[depth] ? must(a[depth]).start - 1 : from;
  to = b[depth] ? endOf(must(b[depth])) : to;
  return [
    replace(from, to, sliceTree(after, from, to + after.size - before.size)),
  ];
}
type Ends<P> = { readonly anchor: P; readonly focus: P };
/** A selection of text whose points are held as `P`. */
export type Ranged<P> =
  | { kind: 'text'; range: Ends<P> }
  | { kind: 'multi-range'; ranges: ReadonlyArray<Ends<P>>; primary: number };
/** Puts each point of a selection through a function. A range that loses an end is left out. */
export function mapEnds<P, Q extends object>(
  held: Ranged<P>,
  point: (value: P) => Q | null | undefined
): Ranged<Q> | null {
  const span = (range: Ends<P>) => {
    const anchor = point(range.anchor);
    const focus = point(range.focus);
    return anchor && focus ? { anchor, focus } : null;
  };
  if (held.kind === 'text') {
    const range = span(held.range);
    return range && { ...held, range };
  }
  const ranges = held.ranges.flatMap((range) => span(range) ?? []);
  const primary = Math.min(held.primary, ranges.length - 1);
  return ranges.length ? { ...held, ranges, primary } : null;
}
/** What a rule asks for after a change. Most rules read only what is new or different, so without that they do not run. */
export const fixesOf = (
  rule: Rule,
  old: Doc,
  next: Doc,
  dirty: readonly NodeKey[]
): readonly Step[] =>
  dirty.length || rule.scope === 'document' ? rule.check(old, next, dirty) : [];
/** The nodes around a place, and the one that starts there. */
export const nodesAt = (doc: Doc, anchor: Point) => [
  ...doc.nodes({ anchor, focus: { ...anchor, pos: anchor.pos + 1 } }),
];
/** Where a point is after edits, or null when nothing is left around it. */
export function mapPoint(
  before: Indexed,
  after: Indexed,
  point: Point,
  side = point.assoc
): Point | null {
  const { root = MAIN } = point;
  const [old, now] = [before, after].map(
    ({ doc, lines }) => treeAt(doc, root) && lines[root]?.weave
  );
  if (!old || !now) return null;
  // An edit that moves nothing leaves the order of the tokens as it is.
  if (old === now) return point;
  const pos = locate(after, anchorAt(before, point.pos, side, root));
  return pos === null ? null : { ...point, pos };
}
export function mapSelection(
  selection: Selection | null,
  before: Indexed,
  after: Indexed
): Selection | null {
  if (
    !selection ||
    before.doc === after.doc ||
    (selection.kind !== 'text' && selection.kind !== 'multi-range')
  ) {
    return selection;
  }
  return snapshot(
    mapEnds(selection, (point: Point) => mapPoint(before, after, point))
  );
}
export function snapshot<T>(value: T): T {
  return deepFreeze(copyJson(value));
}
function inverseOf(
  edit: Step,
  old: EditorState,
  delta: number,
  oldDoc: G3Doc
): Step {
  const { doc } = old;
  switch (edit.kind) {
    case 'selection': {
      return { ...edit, value: old.selection };
    }
    case 'meta': {
      return { ...edit, value: doc.meta() ?? null };
    }
    case 'root': {
      const tree = treeAt(oldDoc, edit.name);
      return { ...edit, children: tree ? projectRoot(tree) : null };
    }
    case 'record': {
      return {
        ...edit,
        value: (doc.record(edit.collection, edit.id) ??
          null) as typeof edit.value,
      };
    }
    case 'split':
    case 'join': {
      const isSplit = edit.kind === 'split';
      const pos = edit.at.pos + (isSplit ? edit.depth : -edit.depth);
      return {
        ...edit,
        kind: isSplit ? 'join' : 'split',
        at: { ...edit.at, pos },
      };
    }
    case 'mark': {
      return { ...edit, add: edit.rem, rem: edit.add };
    }
    case 'props': {
      const set: Record<string, Json> = {};
      const unset: string[] = [];
      // The nodes around the place come first, so the one that starts there is the last.
      const hit = nodesAt(doc, edit.at).at(-1);
      for (const name of [...edit.unset, ...Object.keys(edit.set)]) {
        const value = hit?.[2][name];
        if (value === undefined) unset.push(name);
        else set[name] = value;
      }
      return { ...edit, set, unset };
    }
    default: {
      const { anchor, focus } = edit.range;
      const start = Math.min(anchor.pos, focus.pos);
      const end = Math.max(anchor.pos, focus.pos);
      const span = (a: number, b: number) => ({
        anchor: { ...anchor, pos: a },
        focus: { ...focus, pos: b },
      });
      if (edit.kind === 'wrap' || edit.kind === 'unwrap') {
        const isWrap = edit.kind === 'wrap';
        return {
          ...edit,
          kind: isWrap ? 'unwrap' : 'wrap',
          range: span(start, end + (isWrap ? 2 : -2)),
        };
      }
      if (edit.kind === 'move') {
        const width = end - start;
        const to = edit.to.pos;
        const from = to < start ? to : to - width;
        return {
          ...edit,
          range: span(from, from + width),
          to: { ...edit.to, pos: to < start ? end : start },
        };
      }
      return {
        kind: 'replace',
        fit: 'precise',
        range: span(start, end + delta),
        insert: doc.slice(edit.range),
      };
    }
  }
}
export function stateOf(
  program: Program,
  doc: Doc,
  version: number,
  values: Map<symbol, unknown>,
  selection: Selection | null = null,
  storedMarks: Marks = Object.freeze({})
): EditorState {
  return Object.freeze({
    doc,
    version,
    selection,
    storedMarks,
    schema: program.schema,
    field<T>(slot: CapabilitySlot<T>): T {
      if (!values.has(slot.key)) refuse('missing-slot');
      return values.get(slot.key) as T;
    },
  });
}
export function fieldsOf(program: Program, prior = new Map<symbol, unknown>()) {
  const slots = new Map<symbol, CapabilitySlot<unknown>>();
  const values = new Map<symbol, unknown>();
  program.fields((slot) => {
    if (slots.has(slot.key)) refuse('duplicate-slot');
    slots.set(slot.key, slot);
    values.set(
      slot.key,
      prior.has(slot.key) ? prior.get(slot.key) : slot.initial()
    );
  });
  return { slots, values };
}
export function reduceFields(
  slots: Map<symbol, CapabilitySlot<unknown>>,
  previous: Map<symbol, unknown>,
  change: Change,
  doc: Doc
) {
  const values = new Map<symbol, unknown>();
  for (const slot of slots.values()) {
    values.set(slot.key, slot.reduce(previous.get(slot.key), change, doc));
  }
  return values;
}
export class Session implements DocumentSession {
  readonly id = `session-${(sessionCounter += 1)}`;
  epoch = 'epoch-1';
  declare readonly actor: string;
  declare writer: string;
  room = this.id;
  get core(): Core {
    if (!('core' in this.engine)) refuse('wrong-session');
    return this.engine.core;
  }
  connect(room: string) {
    this.room = room;
    this.#docs = new WeakMap();
    this.state = this.#read(this.engine);
  }
  clock = 0;
  seen: number | undefined;
  declare engine: Local | Shared;
  readonly changes: LocalChange[] = [];
  declare program: Program;
  declare state: EditorState;
  destroyed = false;
  detached = false;
  readonly opListeners = new Set<(op: Op) => void>();
  readonly observers = new Set<Observer>();
  /** What the histories hold. It has to outlast the edits that it names. */
  readonly stacks = new Set<Stacks>();
  readonly #listeners = new Set<(receipt: Receipt) => void>();
  /** One document for each frame, so an edit that changes no text or element leaves the same document. */
  #docs = new WeakMap<Indexed, Doc>();
  #slots = new Map<symbol, CapabilitySlot<unknown>>();
  #values = new Map<symbol, unknown>();
  #active: Transaction | undefined;
  #running = false;
  constructor(
    program: Program,
    initial: DocumentJSON,
    actor: string,
    selection: Selection | null
  ) {
    if (!isWriter(actor)) refuse('malformed', 'Invalid actor');
    this.writer = actor;
    this.actor = actor;
    const { program: compiled, g3 } = compileProgram(program);
    const { doc, find } = openDocument(initial, program.schema, g3, true);
    this.engine = local(g3, doc, find);
    assertValidSelection(this.engine.doc, selection);
    this.program = this.#configureFields(compiled);
    this.state = stateOf(
      compiled,
      this.wrap(this.engine),
      0,
      this.#values,
      snapshot(selection)
    );
  }
  #configureFields(program: Program) {
    ({ slots: this.#slots, values: this.#values } = fieldsOf(
      program,
      this.#values
    ));
    return program;
  }
  wrap(core: Indexed) {
    return recall(this.#docs, core, () =>
      wrapDoc(core, {
        room: this.room,
        epoch: this.epoch,
        schema: this.program.schema,
        sessionPrefix: this.id,
      })
    );
  }
  #read(
    core: Indexed,
    selection = this.state.selection,
    storedMarks = this.state.storedMarks
  ): EditorState {
    return stateOf(
      this.program,
      this.wrap(core),
      this.state.version,
      this.#values,
      selection,
      storedMarks
    );
  }
  reconfigure(program: Program) {
    const { program: compiled, g3 } = compileProgram(program);
    this.program = this.#configureFields(compiled);
    const { engine } = this;
    this.engine =
      'core' in engine
        ? engine.index({ ...engine.core, schema: g3 })
        : { ...engine, schema: g3 };
    this.detached = this.destroyed;
    this.connect(this.room);
  }
  detach() {
    this.detached = true;
  }
  destroy() {
    this.detached = true;
    this.destroyed = true;
    for (const set of [
      this.#listeners,
      this.opListeners,
      this.observers,
      this.stacks,
      this.#slots,
    ]) {
      set.clear();
    }
    this.changes.length = 0;
    this.#values = new Map();
  }
  subscribe(listener: (r: Receipt) => void) {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
  publish(m: Mutation, dry = false): Receipt {
    const before = this.state;
    const version = before.version + 1;
    const {
      admit = this.program.admit,
      arrived,
      frame,
      op,
      origin,
      plans,
      repairs,
      size,
    } = m;
    const change: Change = Object.freeze({
      actor: m.actor ?? this.actor,
      id:
        op?.id ??
        m.id ??
        (size ? idOf(this.writer, this.clock) : `${this.id}/${version}`),
      effects: Object.freeze(m.effects ?? []),
      origin,
      steps: Object.freeze([...(m.steps ?? [])]),
      inverse: Object.freeze([...(m.inverse ?? [])]),
      tags: Object.freeze([...(m.meta?.tags ?? [])]),
    });
    const selection =
      m.selection === undefined
        ? mapSelection(before.selection, this.engine, frame)
        : m.selection;
    const doc = this.wrap(frame);
    const isRemote = origin === 'remote';
    const changes = once(() =>
      Object.freeze(arrived?.map((each) => each.change()) ?? [change])
    );
    let values = this.#values;
    if (this.#slots.size) {
      for (const each of arrived?.length ? changes() : [change]) {
        values = reduceFields(this.#slots, values, each, doc);
      }
    }
    const after = stateOf(
      this.program,
      doc,
      version,
      values,
      selection,
      m.storedMarks ?? before.storedMarks
    );
    const refusal = isRemote ? null : admit(before, after, change);
    if (refusal !== null) refuse(refusal);
    const previous = this.engine;
    const dirty = once(
      () => m.dirty ?? dirtyKeys(previous.doc, frame.doc, this.id)
    );
    const receipt: Receipt = Object.freeze({
      after,
      before,
      change,
      get changes() {
        return changes();
      },
      get dirty() {
        return dirty();
      },
      get reshaped() {
        return !!dirty().reshaped;
      },
      map: (target: Point | Span | Anchor) =>
        'encoded' in target
          ? doc.locate(target)
          : mapPointAcrossCores(previous, frame, target, before.doc),
    });
    if (dry) return receipt;
    this.engine = frame;
    this.#values = values;
    this.state = after;
    if (!isRemote) this.clock += size ?? op?.size ?? 0;
    m.settle?.();
    // A plan counts all steps.
    const edits = (steps: readonly Step[]) =>
      plans ? steps : steps.filter(({ kind }) => kind !== 'selection');
    const stored: LocalChange = {
      ...change,
      steps: edits(change.steps),
      inverse: edits(change.inverse),
      plans,
      repairs,
    };
    if (size && !op) this.changes.push(stored);
    try {
      if (op || size || (m.effects?.length && !isRemote)) {
        for (const observe of this.observers) {
          observe(receipt, m.meta, previous, stored);
        }
        if (op) for (const observe of this.opListeners) observe(op);
      }
      this.#running = false;
      this.program.after(receipt);
      for (const listener of [...this.#listeners]) listener(receipt);
    } catch (error) {
      // The change is in, so what a hook says must not pass for a refusal of it. A copy of a room starts over by itself.
      if (isRemote || !(error instanceof KernelRefusalError)) throw error;
      console.error(error);
    }
    return receipt;
  }
  can(run: (tx: Transaction) => void) {
    return this.execute(run, undefined, true).status !== 'refused';
  }
  update<T>(run: (tx: Transaction) => T, meta?: UpdateMeta): Result<T> {
    if (this.#active) return { status: 'unchanged', value: run(this.#active) };
    return this.execute(run, meta, false);
  }
  execute<T>(
    run: (tx: Transaction) => T,
    meta?: UpdateMeta,
    dry = false,
    view = this.engine
  ): Result<T> {
    const outer = this.#active;
    const running = this.#running;
    if (this.detached || (running && !dry)) {
      return refused(running ? 'reentrant-update' : 'session-closed');
    }
    this.#running = true;
    try {
      const base = this.engine;
      /** Whether the edit goes in as it is. Otherwise it is a suggestion, on what its writer sees. */
      const isDirect = view === base;
      const start = isDirect ? this.state : this.#read(view);
      let state = start;
      const author = view.begin(
        idOf(this.writer, this.clock),
        this.seen ?? base.order
      );
      const steps: Step[] = [];
      const inverse: Step[] = [];
      const effects: Array<{ key: string; value: Json }> = [];
      let marks = start.storedMarks;
      let { selection } = start;
      const refresh = () => {
        state = this.#read(author.frame, selection, marks);
      };
      const { lower } = author;
      const apply = (tr: Lowered) => {
        if (tr.selection !== undefined) ({ selection } = tr);
        selection = mapSelection(selection, author.frame, author.apply(tr));
        refresh();
      };
      const collect = (
        edit: Step,
        delta: number,
        old = state,
        oldDoc = author.frame.doc
      ) => {
        inverse.push(inverseOf(edit, old, delta, oldDoc));
        steps.push(edit);
      };
      const tx: Transaction = {
        start,
        get state() {
          return state;
        },
        emit(key, value) {
          effects.push(snapshot({ key, value }));
        },
        marks(value) {
          marks = snapshot(value);
          refresh();
        },
        refuse(code): never {
          refuse(code);
        },
        run(command, input) {
          return command(tx, input);
        },
        step(raw) {
          const edit = snapshot(raw);
          const old = state;
          const oldDoc = author.frame.doc;
          const tr = lower(edit);
          apply(tr);
          const root = tr.root === 'main' ? undefined : tr.root;
          collect(edit, state.doc.size(root) - old.doc.size(root), old, oldDoc);
        },
      };
      let plans: Plans | undefined;
      const plan = (count: number, guard?: Guard) => {
        (plans ??= {})[steps.length] = { count, ...(guard && { guard }) };
      };
      const builder: Builder = {
        lower,
        collect,
        apply,
        plan,
        own: snapshot,
        mark(edits) {
          plan(edits.length);
          let root: string | undefined;
          let last: unknown;
          let writes: Writes = {};
          const drafts = edits.map(([edit, back]): Draft => {
            const { anchor, focus } = edit.range;
            ({ root } = anchor);
            // Runs with one value before and after share what is written.
            if (edit.rem !== last) writes = writesOf(edit, view.schema);
            last = edit.rem;
            steps.push(edit);
            inverse.push(back);
            return { from: anchor.pos, to: focus.pos, writes };
          });
          apply({ root: root ?? MAIN, repair: false, g3Steps: [drafts] });
        },
      };
      batches.set(tx, builder);
      this.#active = tx;
      this.program.before(tx);
      const value = run(tx);
      batches.delete(tx);
      this.#active = undefined;
      if (!steps.length && !effects.length && marks === start.storedMarks) {
        return { status: 'unchanged', value };
      }
      let dirty: Dirty = [];
      let read = view.doc;
      for (let pass = 0; ; pass++) {
        const count = steps.length;
        for (const rule of start.schema.rules) {
          // What one rule fixes is a change for the next one.
          if (read !== author.frame.doc) {
            read = author.frame.doc;
            dirty = dirtyKeys(view.doc, read, this.id);
          }
          for (const step of fixesOf(rule, start.doc, state.doc, dirty)) {
            tx.step(step);
          }
        }
        if (steps.length === count) break;
        if (pass >= 31) tx.refuse('nonterminating-repair');
      }
      const made = author.finish(
        effects,
        start,
        selection,
        marks,
        this.#slots,
        this.#values
      );
      if (isDirect) {
        selection = mapSelection(selection, author.frame, made.frame);
      } else {
        if (!made.op) return { status: 'unchanged', value };
        ({ selection } = start);
      }
      const count = steps.length;
      for (const each of made.repairs ?? []) {
        const old = this.#read(each.was);
        for (const { edit, delta } of repairSteps(each)) {
          collect(edit, delta, old, each.was.doc);
        }
      }
      const receipt = this.publish(
        {
          ...made,
          ...(isDirect && read === made.frame.doc && { dirty }),
          origin: isDirect ? 'user' : 'review',
          steps,
          plans,
          inverse: inverse.reverse(),
          repairs: steps.length - count,
          effects,
          selection,
          storedMarks: marks,
          meta,
        },
        dry
      );
      return { status: 'committed', value, receipt };
    } catch (error) {
      return toRefusal(error);
    } finally {
      if (this.#active) batches.delete(this.#active);
      this.#active = outer;
      this.#running = running;
    }
  }
}
export function openSession(
  program: Program,
  initial: DocumentJSON,
  actor: string,
  selection: Selection | null = null
): DocumentSession {
  const session = new Session(program, initial, actor, selection);
  const facade: DocumentSession = {
    id: session.id,
    get state() {
      return session.state;
    },
    get epoch() {
      return session.epoch;
    },
    update: session.update.bind(session),
    can: session.can.bind(session),
    subscribe: session.subscribe.bind(session),
    reconfigure: session.reconfigure.bind(session),
    detach: session.detach.bind(session),
    destroy: session.destroy.bind(session),
  };
  sessions.set(facade, session);
  return Object.freeze(facade);
}
