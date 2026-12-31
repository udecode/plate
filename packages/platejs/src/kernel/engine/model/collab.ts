import type {
  Ack,
  Authority,
  Checkpoint,
  DocumentJSON,
  DocumentSession,
  Program,
  Received,
  Replica,
  Result,
  Update,
} from '../../model/types';
import { admitNames, admitOp, takeIn } from './admit';
import { compileProgram, keepBlocks, toG3Document, wrapDoc } from './bridge';
import {
  KernelRefusalError,
  assertValidUnicode,
  canonicalParse,
  canonicalStringify,
} from './canonical';
import { type Arrival, arrivalOf, changeFor } from './change';
import { type Core, coreOf, recordOf } from './core';
import { applyOp, type Folded } from './fold';
import { indexed } from './lineage';
import { type Op, isWriter, partsOf } from './op';
import { type CoreJSON, loadCore, saveCore } from './save';
import {
  fieldsOf,
  getInternalSession,
  mapSelection,
  reduceFields,
  stateOf,
  toRefusal,
} from './session';
import { settle } from './settle';
import { promote, shared } from './shared';

type Clock = { sequence: number; clock: number };
type Clocks = ReadonlyMap<string, Clock>;
type Snapshot = {
  document: string;
  clocks: Record<string, Clock>;
  operations: CoreJSON['ops'];
  decisions: CoreJSON['closed'];
  runs: Pick<CoreJSON, 'doc' | 'spans' | 'proposals' | 'floor' | 'facts'>;
};
type Log = ReadonlyArray<readonly [number, Update | Checkpoint]>;
type Identity = Pick<Update, 'epoch' | 'room' | 'schema' | 'version'>;

function fail(code: string): never {
  throw new KernelRefusalError(code, code);
}
function checkIdentity(frame: Update | Checkpoint, identity: Identity) {
  if (!frame || frame.version !== 1) fail('malformed');
  if (frame.room !== identity.room) fail('room-mismatch');
  if (frame.epoch !== identity.epoch) fail('epoch-mismatch');
  if (frame.schema !== identity.schema) fail('schema-mismatch');
}
function sameOperation(core: Core, op: Op): boolean {
  const prior = recordOf(core.ops, op.id);
  return !!prior && canonicalStringify(prior.op) === canonicalStringify(op);
}
/** Whether an operation has text that does not show. */
const isHidden = ({ lines }: Core, { id, acts }: Op): boolean => {
  const [writer, clock] = partsOf(id);
  return acts.some(
    (act) =>
      act.do === 'insert' &&
      act.pieces.some((piece) => 'text' in piece) &&
      lines[act.root]?.weave.find(writer, clock + act.at)?.value.shown === false
  );
};
function decode(update: Update, identity: Identity): Op {
  checkIdentity(update, identity);
  if (
    !Number.isSafeInteger(update.sequence) ||
    update.sequence < 1 ||
    !Number.isSafeInteger(update.seen) ||
    update.seen < 0 ||
    typeof update.writer !== 'string' ||
    !isWriter(update.writer)
  ) {
    fail('malformed');
  }
  const data = canonicalParse<{ document: string; operations: unknown[] }>(
    update.payload
  );
  if (
    data?.document !== identity.room ||
    !Array.isArray(data.operations) ||
    data.operations.length !== 1
  ) {
    fail('malformed');
  }
  const { op } = takeIn(data.operations[0]);
  if (!op || op.seen !== update.seen || partsOf(op.id)[0] !== update.writer) {
    fail('malformed');
  }
  return op;
}
function restore(
  snapshot: Checkpoint,
  identity: Identity,
  schema: Core['schema']
) {
  checkIdentity(snapshot, identity);
  const { horizon, order } = snapshot;
  const data = canonicalParse<Snapshot>(snapshot.payload);
  if (
    !data ||
    data.document !== identity.room ||
    !data.runs ||
    !data.clocks ||
    !Number.isSafeInteger(order) ||
    !Number.isSafeInteger(horizon) ||
    horizon > order ||
    horizon < 0
  ) {
    fail('malformed');
  }
  const clocks = new Map(Object.entries(data.clocks));
  const core = loadCore(schema, {
    ...data.runs,
    order,
    base: horizon,
    ops: data.operations,
    closed: data.decisions,
  });
  return { clocks, core };
}

export function openAuthority(
  hooks: Program,
  room: string,
  seed: DocumentJSON | Checkpoint
): Authority {
  if (!room) fail('malformed');
  assertValidUnicode(room);
  const { program, g3 } = compileProgram(hooks);
  const identity = {
    version: 1,
    room,
    schema: program.schema.id,
    epoch: 'epoch-1',
  } as const;
  const wrap = (core: Core) =>
    wrapDoc(indexed(core), {
      ...identity,
      schema: program.schema,
      sessionPrefix: `authority/${room}`,
    });
  const { slots, values: initial } = fieldsOf(program);
  let serial = 0;
  function branch(
    core: Core,
    clocks: Clocks,
    log: Log,
    values = initial
  ): Authority {
    const snapshotOf = (of: Core): Checkpoint => {
      const { doc, spans, proposals, floor, closed, ops, base, order, facts } =
        saveCore(of);
      return Object.freeze({
        ...identity,
        horizon: base,
        order,
        payload: canonicalStringify({
          clocks: Object.fromEntries(clocks),
          document: room,
          runs: { doc, spans, proposals, floor, facts },
          operations: ops,
          decisions: closed,
          refusals: [],
        }),
      });
    };
    const authority: Authority = {
      order: core.order,
      doc: wrap(core),
      since(order) {
        if (
          !Number.isSafeInteger(order) ||
          order < core.order - log.length ||
          order > core.order
        ) {
          return null;
        }
        return log.slice(order - (core.order - log.length));
      },
      snapshot: () => snapshotOf(core),
      checkpoint() {
        const next = settle(core);
        const snapshot = snapshotOf(next);
        const tail: Log = [
          ...log.filter(([index]) => index > snapshot.horizon),
          Object.freeze([snapshot.order, snapshot] as const),
        ];
        return { snapshot, next: branch(next, clocks, tail, values) };
      },
      submit(frame, authorize) {
        const refuse = (
          code: string,
          blockers: readonly string[] = [],
          expected?: number
        ) => ({
          next: authority,
          ack: {
            status: 'refused' as const,
            code,
            blockers,
            ...(expected !== undefined && { expected }),
          },
        });
        let op: Op;
        let folded: Folded;
        let update: Update;
        try {
          update = Object.freeze({ ...frame });
          op = decode(update, identity);
          const clock = clocks.get(update.writer) ?? { sequence: 0, clock: 0 };
          const known = recordOf(core.ops, op.id);
          if (known) {
            if (
              canonicalStringify(known.op) !== canonicalStringify(op) ||
              update.sequence > clock.sequence
            ) {
              return refuse('conflict');
            }
            return {
              next: authority,
              ack: { order: known.order, status: 'duplicate' },
            };
          }
          if (
            update.sequence !== clock.sequence + 1 ||
            partsOf(op.id)[1] !== clock.clock
          ) {
            return refuse('out-of-order', [], clock.sequence + 1);
          }
          admitOp(core, op);
          admitNames(op, (name) => clocks.get(name)?.clock ?? 0);
          folded = applyOp(core, op);
        } catch (error) {
          return error instanceof KernelRefusalError
            ? refuse(error.code, error.blockers)
            : refuse('malformed');
        }
        const next = folded.core;
        const doc = wrap(next);
        const change = changeFor(core, folded, op, 'remote');
        const nextValues = reduceFields(slots, values, change, doc);
        const before = stateOf(program, authority.doc, core.order, values);
        const after = stateOf(program, doc, next.order, nextValues);
        const denied = program.admit(before, after, change);
        if (denied !== null) return refuse(denied);
        if (!authorize(change, doc)) return refuse('unauthorized');
        const nextClocks = new Map(clocks);
        nextClocks.set(update.writer, {
          sequence: update.sequence,
          clock: partsOf(op.id)[1] + op.size,
        });
        const { order } = next;
        return {
          next: branch(
            next,
            nextClocks,
            [...log, Object.freeze([order, update] as const)],
            nextValues
          ),
          ack: { status: 'applied', order },
        };
      },
    };
    return Object.freeze(authority);
  }
  if ('version' in seed) {
    const { core, clocks } = restore(seed, identity, g3);
    return branch(core, clocks, []);
  }
  const issue = program.schema.validate(seed)[0];
  if (issue) fail('malformed');
  return branch(
    coreOf(
      g3,
      toG3Document(seed, g3, () => `seed/${(serial += 1)}`)
    ),
    new Map(),
    []
  );
}

type Pending = { update: Update; op: Op };
type Refusal = { sequence: number; code: string };
type Saved = Identity & {
  writer: string;
  sequence: number;
  pending: Update[];
  refusals: Refusal[];
  acknowledged: number;
  clock: number;
  confirmed: CoreJSON;
};

export function connectReplica(
  session: DocumentSession,
  room: string,
  writer: string,
  saved?: string
): Replica {
  if (!room || !isWriter(writer)) fail('malformed');
  assertValidUnicode([room, writer]);
  const before = getInternalSession(session);
  const initial =
    !saved &&
    (before.changes.length > 0 ||
      (before.room === before.id && before.engine.order > 0));
  if (initial && before.writer !== writer) fail('writer-mismatch');
  const rec = promote(session);
  if (rec.seen !== undefined) fail('already-connected');
  const identity: Identity = {
    version: 1,
    room,
    schema: session.state.schema.id,
    epoch: session.epoch,
  };
  let confirmed = rec.core;
  let queue: Pending[] = [];
  let refusals: Refusal[] = [];
  let detached = false;
  let sequence = 0;
  let acknowledged = 0;
  let { clock } = rec;
  if (saved) {
    const data = canonicalParse<Saved>(saved);
    checkIdentity({ ...data, order: 0, horizon: 0, payload: '' }, identity);
    if (data.writer !== writer) fail('writer-mismatch');
    ({ sequence, acknowledged, refusals, clock } = data);
    confirmed = loadCore(rec.core.schema, data.confirmed);
    queue = data.pending.map((update) => ({
      update: Object.freeze(update),
      op: decode(update, identity),
    }));
  }
  const encode = (op: Op, n: number): Pending => ({
    op,
    update: Object.freeze({
      ...identity,
      writer,
      sequence: n,
      seen: op.seen,
      payload: canonicalStringify({ document: room, operations: [op] }),
    }),
  });
  const observe = (op: Op) => {
    sequence += 1;
    queue.push(encode(op, sequence));
  };
  if (initial) {
    for (const entry of confirmed.log.from()) observe(entry.value);
    confirmed = coreOf(rec.core.schema, confirmed.base.doc);
  }
  rec.connect(room);
  rec.writer = writer;
  rec.clock = clock;
  rec.seen = confirmed.order;
  rec.opListeners.add(observe);

  function reconcile(
    log: Log,
    acks: ReadonlyArray<readonly [number, Ack]>,
    snapshot?: Checkpoint
  ): Result<Received> {
    if (detached || rec.destroyed) {
      return { status: 'refused', code: 'session-closed', blockers: [] };
    }
    try {
      // A server echo confirms the existing immutable prefix. Republishing an
      // identical tree would invalidate live node handles (for example uploads).
      const echoed =
        !snapshot &&
        log.length > 0 &&
        log.length <= queue.length &&
        log.every(
          ([order, frame], i) =>
            order === confirmed.order + i + 1 &&
            frame.payload === queue[i]?.update.payload
        );
      let head = confirmed;
      let nextAck = acknowledged;
      const responses = new Map(acks);
      const accepted = new Set<string>();
      const dropped: Update[] = [];
      const rejected: Refusal[] = [];
      const remaining: Pending[] = [];
      const confirming: Update[] = [];
      const hidden: Update[] = [];
      const seen: Array<readonly [Op, Update]> = [];
      let arrived: Arrival[] = [];
      let prefix: Clock | undefined;
      const reload = (cp: Checkpoint) => {
        const restored = restore(cp, identity, confirmed.schema);
        if (restored.core.order < head.order) fail('stale-checkpoint');
        head = restored.core;
        prefix = restored.clocks.get(writer) ?? { sequence: 0, clock: 0 };
      };
      if (snapshot) reload(snapshot);
      for (const [order, frame] of log) {
        if (!Number.isSafeInteger(order) || order < 1) fail('malformed');
        if (order <= head.order) continue;
        if (order !== head.order + 1) fail('missing-predecessor');
        if ('horizon' in frame) {
          if (frame.order !== order) fail('malformed');
          reload(frame);
          arrived = [];
        } else {
          const op = decode(frame, identity);
          const { doc, proposals } = head;
          const folded = applyOp(head, op, order);
          const isOwn = queue.some((entry) => entry.op.id === op.id);
          const arrival = isOwn ? null : arrivalOf(head, folded, op);
          if (arrival) arrived.push(arrival);
          head = folded.core;
          if (doc !== head.doc || proposals !== head.proposals) {
            seen.push([op, frame]);
          } else if (op.acts.length) hidden.push(frame);
          accepted.add(op.id);
        }
      }
      for (const [op, update] of seen) {
        if (isHidden(head, op)) hidden.push(update);
      }
      if (echoed && log.length === queue.length) head = rec.core;
      let next = head;
      for (const entry of queue) {
        const { op, update } = entry;
        const answer = responses.get(update.sequence);
        if (
          ((accepted.has(op.id) || recordOf(head.ops, op.id)) &&
            sameOperation(head, op)) ||
          (prefix && update.sequence <= prefix.sequence)
        ) {
          confirming.push(update);
          nextAck = Math.max(
            nextAck,
            answer && answer.status !== 'refused' ? answer.order : head.order
          );
          continue;
        }
        const refusal =
          answer?.status === 'refused' && answer.code !== 'out-of-order'
            ? answer.code
            : op.seen < head.base.order
              ? 'expired'
              : dropped.length
                ? 'dependency'
                : null;
        if (refusal) {
          dropped.push(update);
          rejected.push({ sequence: update.sequence, code: refusal });
          continue;
        }
        next = applyOp(next, op).core;
        remaining.push(entry);
      }
      for (const { op, update } of remaining) {
        if (isHidden(next, op)) hidden.push(update);
      }
      if (echoed && !dropped.length) next = rec.core;
      keepBlocks(rec.core.doc, next.doc);
      const prior = {
        confirmed,
        seen: rec.seen,
        acknowledged,
        sequence,
        clock: rec.clock,
        queue,
      };
      confirmed = head;
      rec.seen = head.order;
      acknowledged = nextAck;
      if (dropped.length) {
        const first = queue.find((item) => item.update === dropped[0]);
        if (first) {
          sequence = first.update.sequence - 1;
          rec.clock = partsOf(first.op.id)[1];
        }
      } else if (prefix && prefix.sequence > sequence) {
        ({ sequence } = prefix);
        rec.clock = prefix.clock;
      }
      queue = remaining;

      try {
        const frame = shared(next);
        const value: Received = { accepted: confirming, dropped, hidden };
        const result: Result<Received> =
          next === rec.core
            ? { status: 'unchanged', value }
            : {
                status: 'committed',
                value,
                receipt: rec.publish({
                  frame,
                  op: null,
                  origin: 'remote',
                  arrived,
                  selection: mapSelection(
                    rec.state.selection,
                    rec.engine,
                    frame
                  ),
                }),
              };
        refusals.push(...rejected);
        return result;
      } catch (error) {
        ({ confirmed, acknowledged, sequence, queue } = prior);
        rec.seen = prior.seen;
        rec.clock = prior.clock;
        throw error;
      }
    } catch (error) {
      return toRefusal(error);
    }
  }
  if (saved) {
    const res = reconcile([], []);
    if (res.status === 'refused') {
      rec.opListeners.delete(observe);
      rec.seen = undefined;
      fail(res.code);
    }
  }
  return {
    pending: () => queue.map((item) => item.update),
    receive: (log, acks) => reconcile(log, acks),
    rejoin: (snapshot) => reconcile([], [], snapshot),
    detach() {
      detached = true;
      rec.opListeners.delete(observe);
      rec.seen = undefined;
    },
    save: () =>
      canonicalStringify({
        ...identity,
        writer,
        acknowledged,
        clock: rec.clock,
        document: room,
        order: confirmed.order,
        confirmed: saveCore(confirmed),
        sequence,
        refusals,
        pending: queue.map((item) => item.update),
      }),
  };
}
