import {
  KernelRefusalError,
  assertValidUnicode,
} from '../engine/model/canonical';
import { type Arrival, arrivalOf } from '../engine/model/change';
import { type Core, coreOf } from '../engine/model/core';
import { isTextPiece, same } from '../engine/model/doc';
import { applyOp } from '../engine/model/fold';
import { type Op, idOf, ownOp, partsOf } from '../engine/model/op';
import { type Session, mapSelection } from '../engine/model/session';
import { promote, shared } from '../engine/model/shared';
import { type Sum, sumOf } from '../engine/model/sum';
import type { DocumentSession } from '../model/types';
import { BATCH, PAGES } from './authority';
import { BadBytesError, In, type Out, bytesOf } from './bytes';
import { Names, readOp, writeOp } from './codec';
import * as F from './frames';
import {
  Cuts,
  type Identity,
  Journal,
  type JournalOptions,
  readParts,
} from './journal';
import type { Part } from './pages';
import { type Kept, admitted, emptied, relocate, textOf } from './relocate';
import type { Image, Store, StoreError } from './store';
import { Timeline } from './timeline';

/** An edit that the room has not confirmed yet. */
interface Entry {
  readonly op: Op;
  /** The state after it, on top of the entries before it. A long queue does without, because each state takes memory. */
  readonly core: Core | null;
  /** It has no effect here for now, and the room has the last word on it. */
  readonly skipped: boolean;
  /** The record that holds it, unless a later one holds the whole queue. */
  readonly place: number;
  /** The room had confirmed it and has lost it since. */
  readonly isLost?: true;
}
interface Loading {
  readonly line: Timeline;
  readonly journal: Journal;
  readonly parts: readonly Part[];
  /** Records since the checkpoint. */
  readonly rows: Uint8Array[];
  readonly cuts: Cuts;
}
/** What a room did not have any more that it had confirmed to this writer. */
export interface Rollback {
  /** Edits that go to the room once more. */
  readonly repeated: number;
  /** Edits that this copy cannot send again, because a checkpoint has taken them in. */
  readonly missing: number;
}
export interface Answer {
  /** Messages for the room, in this order. */
  readonly reply: readonly Uint8Array[];
  /** Set when the room is done catching this copy up. */
  readonly live: boolean;
  /** Why the room ended the connection for good. */
  readonly closed: string | null;
  /** Set when the room had lost confirmed edits of this writer. The user should hear of any that are missing. */
  readonly rollback: Rollback | null;
  readonly presence: ReadonlyArray<readonly [writer: string, value: string]>;
}
export interface ReplicaOptions {
  readonly room: string;
  readonly writer: string;
  readonly store?: Store | undefined;
  /** What the store held. */
  readonly image?: Image | null | undefined;
  /** The store has lost a write. The document goes on, but a reload would not bring back what came after it. */
  readonly onLost?: ((error: StoreError) => void) | undefined;
  readonly coalesce?: boolean | undefined;
}
function coalesceInserts(a: Op, b: Op): Op | null {
  const [x] = a.acts;
  const [y] = b.acts;
  if (
    a.seen !== b.seen ||
    a.saw ||
    b.saw ||
    a.loose ||
    b.loose ||
    a.acts.length !== 1 ||
    b.acts.length !== 1 ||
    a.size + b.size > WINDOW ||
    x?.do !== 'insert' ||
    y?.do !== 'insert' ||
    x.root !== y.root ||
    x.at ||
    y.at ||
    x.sides ||
    y.sides
  ) {
    return null;
  }
  const [pA, extraA] = x.pieces;
  const [pB, extraB] = y.pieces;
  const [wa, ca] = partsOf(a.id);
  const [wb, cb] = partsOf(b.id);
  if (
    !pA ||
    !pB ||
    extraA ||
    extraB ||
    wa !== wb ||
    cb !== ca + a.size ||
    !isTextPiece(pA) ||
    !isTextPiece(pB) ||
    !same(y.gap, { after: [wa, ca + a.size - 1], before: x.gap.before }) ||
    !same({ ...pA, text: '' }, { ...pB, text: '' })
  ) {
    return null;
  }
  return ownOp({
    id: a.id,
    size: a.size + b.size,
    seen: a.seen,
    acts: [
      {
        ...x,
        pieces: [
          {
            ...pA,
            text: (pA as { text: string }).text + (pB as { text: string }).text,
          },
        ],
      },
    ],
  });
}
/** Edits that can be on their way without an answer. */
const WINDOW = 1024;
/** A queue longer than this comes from a time offline. */
const LONG = 256;
/** Thrown when this copy cannot go on from where it is. It has to load the checkpoint of the room. */
export class OutOfStepError extends Error {
  override name = 'OutOfStepError';
}

/** One copy of a shared document. Edits take effect at once and wait in a queue until the room has numbered them. */
export class Replica {
  readonly #rec: Session;
  readonly #writer: string;
  readonly #options: JournalOptions;
  #line: Timeline;
  #journal: Journal | null = null;
  #seed: Sum;
  #sum: Sum;
  /** Records of the message at hand. They go into the store together. */
  #box: Uint8Array[] = [];
  #isBusy = false;
  #cuts = new Cuts();
  #queue: Entry[] = [];
  /** How many of the queue are on their way to the room. */
  #sent = 0;
  /** The last record that holds the whole queue. */
  #listed = 0;
  #loading: Loading | null = null;
  /** Confirmed states that checkpoints have replaced since the queue was last put on top. */
  #passed: Core[] = [];
  /** The states in the queue do not follow the confirmed one any more. */
  #broken = false;
  /** Something has changed that the editor does not show yet. */
  #foreign = false;
  /** Edits by others that the editor does not show yet. */
  #arrived: Arrival[] = [];
  /** The next connection loads the checkpoint of the room. */
  #doubt = false;
  #given: readonly Kept[] = [];
  #rollback: Rollback | null = null;
  /** Sends an edit to the room. Null while there is no live connection. */
  #send: ((bytes: Uint8Array) => void) | null = null;
  /** The last event that the room knows this copy has. */
  #told = 0;
  readonly #coalesce: boolean;
  #staged: Entry | null = null;
  #flushScheduled = false;
  readonly #observe: (op: Op) => void;

  constructor(
    session: DocumentSession,
    { room, writer, store, image, onLost, coalesce = false }: ReplicaOptions
  ) {
    assertValidUnicode([room, writer]);
    this.#coalesce = coalesce;
    const rec = promote(session);
    if (rec.seen !== undefined) {
      throw new KernelRefusalError(
        'already-connected',
        'This session is in a room'
      );
    }
    if (rec.core.order && rec.writer !== writer) {
      throw new KernelRefusalError(
        'writer-mismatch',
        'The session has edits by another writer'
      );
    }
    [this.#rec, this.#writer] = [rec, writer];
    this.#options = { store, onLost, holds: false };
    const { schema, base, log } = rec.core;
    this.#line = Timeline.of(schema, base.doc);
    this.#sum = sumOf(this.#line.core);
    this.#seed = this.#sum;
    rec.connect(room);
    rec.writer = writer;
    let core = coreOf(schema, base.doc);
    for (const { value: op } of log.from()) {
      ({ core } = applyOp(core, op));
      this.#queue.push({ op, core, skipped: false, place: 0 });
    }
    if (image) this.#load(image);
    rec.seen = this.#line.order;
    this.#observe = (op) => {
      // Reads what this edit changed. After a long time offline it would be the whole document at once.
      sumOf(rec.core);
      if (this.#coalesce && this.#send) {
        const merged = this.#staged
          ? coalesceInserts(this.#staged.op, op)
          : null;
        if (merged) {
          this.#staged = {
            op: merged,
            core: null,
            skipped: false,
            place: this.#end,
          };
          return;
        }
        this.#flushStaged();
        this.#staged = {
          op,
          core: null,
          skipped: false,
          place: this.#end,
        };
        if (!this.#flushScheduled) {
          this.#flushScheduled = true;
          queueMicrotask(() => {
            this.#flushScheduled = false;
            this.#flushStaged();
          });
        }
        return;
      }
      this.#enqueue({
        op,
        core: this.#queue.length < LONG ? rec.core : null,
        skipped: false,
        place: this.#end,
      });
    };
    rec.opListeners.add(this.#observe);
  }
  #enqueue(entry: Entry): void {
    this.#queue.push(entry);
    if (!this.#send && !this.#journal) return;
    const bytes = this.#edits([entry]);
    this.#append(bytes);
    if (!this.#isBusy) this.#write();
    const isNext = this.#sent === this.#queue.length - 1;
    if (!this.#send || !isNext || this.#sent >= WINDOW) return;
    this.#sent += 1;
    this.#send(bytes);
  }
  #flushStaged(): void {
    const entry = this.#staged;
    if (!entry) return;
    this.#staged = null;
    this.#enqueue({ ...entry, place: this.#end });
  }
  get order(): number {
    return this.#line.order;
  }
  get horizon(): number {
    return this.#line.horizon;
  }
  get pending(): number {
    return this.#queue.length + (this.#staged ? 1 : 0);
  }
  /** Whether this copy has ever had the document of the room. */
  get joined(): boolean {
    return this.#journal !== null;
  }
  /** Edits that the room refused, or that have no place in its document any more. */
  get kept(): readonly Kept[] {
    return this.#given;
  }
  /** Why the store stopped, or null while every write gets there. */
  get lost(): StoreError | null {
    return this.#journal?.lost ?? null;
  }
  /** Settles once everything here is in the store. Rejects when some of it never gets there. */
  saved(): Promise<void> {
    this.#flushStaged();
    return this.#journal?.saved() ?? Promise.resolve();
  }
  dismiss(id: string): void {
    this.#flushStaged();
    this.#given = this.#given.filter((kept) => kept.id !== id);
    this.#append(this.#keptRecord());
    this.#write();
  }
  get #names(): Names {
    return this.#journal?.names ?? new Names();
  }
  #edits(entries: readonly Entry[]): Uint8Array {
    const names = this.#names;
    return bytesOf((out) => {
      for (const { op } of entries) F.writeEdit(out, op, names);
    });
  }

  // The store
  /** The number of the next record. */
  get #end(): number {
    return (this.#journal?.next ?? 0) + this.#box.length;
  }
  #queueRecord(): Uint8Array {
    const names = this.#names;
    const queue = this.#queue;
    return bytesOf((out: Out) => {
      out.u(F.QUEUE).u(queue.length);
      for (const { op } of queue) writeOp(out, op, names, 0);
    });
  }
  #keptRecord(): Uint8Array {
    const names = this.#names;
    const given = this.#given;
    return bytesOf((out: Out) => {
      out.u(F.KEPT).u(given.length);
      for (const { op, code, text } of given) {
        writeOp(out.s(code).s(text), op, names, 0);
      }
    });
  }
  #append(record: Uint8Array): void {
    this.#box.push(record);
  }
  /** Writes the queue down as it is now, instead of the edits in it one by one. */
  #list(): void {
    this.#listed = this.#end;
    this.#append(this.#queueRecord());
  }
  /** The oldest record that the queue needs. */
  get #needed(): number {
    const [first] = this.#queue;
    return first ? Math.max(first.place, this.#listed) : this.#end;
  }
  #write(): void {
    const box = this.#box;
    this.#box = [];
    this.#journal?.append(box);
  }
  /**
   * Goes on with a checkpoint that is on its way into the store. Every message does a part of it. A copy at rest can
   * call this until it returns false.
   */
  rest(pages = PAGES): boolean {
    this.#flushStaged();
    const journal = this.#journal;
    const line = this.#line;
    const cuts = this.#cuts;
    if (!journal?.isStored) return false;
    journal.follow(line.start, cuts.now);
    return journal.step(pages, this.#fits(journal.target ?? 0));
  }
  /** Whether the queue makes sense on top of the checkpoint at `order`. */
  #fits(order: number): boolean {
    const [first] = this.#queue;
    return !first || this.#line.seenBy(this.#writer, first.op.seen) >= order;
  }
  /** Goes on from what a store held. Records after one that was cut off are of no use, and neither is that one. */
  #load(image: Image): void {
    const rec = this.#rec;
    const writer = this.#writer;
    const { schema } = rec.core;
    const read = Journal.read(schema, image.head, image.parts, this.#options);
    if (
      !read ||
      read.journal.identity.room !== rec.room ||
      read.journal.identity.schema !== rec.program.schema.id
    ) {
      return;
    }
    const { journal, line } = read;
    if (journal.owner !== writer) {
      throw new KernelRefusalError(
        'writer-mismatch',
        'The store belongs to another writer'
      );
    }
    const { names } = journal;
    // What this session did before it opened the store is given up. Stored edits have those numbers.
    this.#queue = [];
    let whole = 0;
    const take = (record: Uint8Array): void => {
      const input = new In(record);
      const kind = input.u();
      const own = () => readOp(input, writer, names, 0);
      // The checkpoint can hold an edit already whose record is still there.
      const waiting = (ops: readonly Op[], place: number) =>
        ops
          .filter(({ id }) => partsOf(id)[1] >= line.endOf(writer))
          .map((op): Entry => ({ op, core: null, skipped: false, place }));
      const isNew = (order: number) => order > line.order;
      if (kind === F.NAME) F.readName(input, names);
      else if (kind === F.EDIT) {
        const op = own();
        if (!input.more) this.#queue.push(...waiting([op], whole));
      } else if (kind === F.QUEUE) {
        const ops = input.list(own);
        [this.#queue, this.#listed] = [waiting(ops, whole), whole];
      } else if (kind === F.KEPT) {
        this.#given = input.list(() => {
          const [code, text, op] = [input.s(), input.s(), own()];
          return { id: op.id, code, text, op };
        });
      } else if (kind === F.ACK) {
        const order = input.u();
        F.readSum(input);
        if (isNew(order)) {
          const [entry] = this.#queue;
          if (!entry) throw new BadBytesError('Nothing to confirm');
          line.apply(line.brought(entry.op));
          this.#queue.shift();
        }
      } else if (kind === F.OP || kind === F.SETTLE) {
        const { order, op, horizon } = F.readEvent(kind, input, names);
        if (!isNew(order)) return;
        if (op) line.apply(op);
        else {
          const moved = line.settle(horizon);
          const [first] = this.#queue;
          const needed = first && Math.max(first.place, this.#listed);
          this.#cuts.mark(Math.min(whole + 1, needed ?? Infinity), moved);
        }
      } else throw new BadBytesError('Unknown record');
      if (input.more) throw new BadBytesError('More than one record');
    };
    for (const record of image.log) {
      try {
        take(record);
        whole += 1;
      } catch (error) {
        if (!(error instanceof BadBytesError)) throw error;
        break;
      }
    }
    [this.#line, this.#journal] = [line, journal];
    journal.resume(image.log, whole);
    this.#seed = journal.identity.seed;
    this.#sum = sumOf(line.core);
    rec.clock = Math.max(
      line.endOf(writer),
      ...this.#queue.slice(-1).map(({ op }) => partsOf(op.id)[1] + op.size)
    );
    this.#broken = true;
    this.#foreign = true;
    this.#bring(line.core);
    sumOf(rec.core);
    this.#write();
  }

  // The connection
  /** The first message on a new connection. */
  hello(): Uint8Array {
    this.leave();
    const journal = this.#journal;
    const doubt = this.#doubt;
    const line = this.#line;
    const identity: Identity | undefined = journal?.identity;
    return bytesOf((out) => {
      out.u(F.HELLO).s(this.#rec.program.schema.id);
      const isFresh = !identity || doubt;
      out
        .s(isFresh ? '' : identity.epoch)
        .u(isFresh ? 0 : this.#names.added.length + 1);
      if (!isFresh) F.writeAt(out, line.order, this.#sum);
    });
  }
  leave(): void {
    this.#send = null;
    this.#flushStaged();
    this.#loading = null;
    this.#told = 0;
    this.#sent = 0;
  }
  detach(): void {
    this.leave();
    this.#rec.opListeners.delete(this.#observe);
    this.#rec.seen = undefined;
  }
  /** Takes one message of the room. Everything in it becomes one change in the editor. */
  receive(bytes: Uint8Array, send: (bytes: Uint8Array) => void): Answer {
    this.#flushStaged();
    this.#isBusy = true;
    try {
      return this.#take(new In(bytes), send);
    } catch (error) {
      // Whatever went wrong, the message was only half read.
      this.#doubt = true;
      this.#broken = true;
      this.#foreign = true;
      this.leave();
      this.#write();
      if (
        !(error instanceof BadBytesError) &&
        !(error instanceof KernelRefusalError)
      ) {
        throw error;
      }
      throw new OutOfStepError(error.message, { cause: error });
    } finally {
      this.#isBusy = false;
    }
  }
  #take(input: In, send: (bytes: Uint8Array) => void): Answer {
    const presence: Array<readonly [string, string]> = [];
    let refused: { readonly clock: number; readonly code: string } | null =
      null;
    let closed: string | null = null;
    let last: Sum | null = null;
    let live = false;
    let events = 0;
    while (input.more) {
      const from = input.offset;
      const kind = input.u();
      const loading = this.#loading;
      const names = loading?.journal.names ?? this.#names;
      if (kind === F.NAME) {
        const isNew = F.readName(input, names);
        if (loading) loading.rows.push(input.slice(from));
        else if (isNew) this.#append(input.slice(from));
      } else if (kind === F.BASE) this.#start(input);
      else if (kind === F.ACK) {
        const [order, sum] = [input.u(), F.readSum(input)];
        this.#confirm(order, sum);
        last = sum;
        events += 1;
      } else if (kind === F.OP || kind === F.SETTLE) {
        const event = F.readEvent(kind, input, names);
        this.#event(event, input.slice(from));
        last = event.sum;
        events += 1;
      } else if (kind === F.REFUSED) {
        refused = { clock: input.u(), code: input.s() };
      } else if (kind === F.LIVE) {
        if (input.u() !== (loading?.line ?? this).order) {
          throw new OutOfStepError('Missed an edit');
        }
        live = true;
      } else if (kind === F.PRESENCE) presence.push([input.s(), input.s()]);
      else if (kind === F.CLOSED) closed = input.s();
      else throw new BadBytesError('Unknown message');
    }
    const rec = this.#rec;
    const { core } = this.#loading?.line ?? this.#line;
    // Both sides have applied the same events, so their documents are the same, edits on their way or not.
    if (last !== null && sumOf(core) !== last) {
      throw new OutOfStepError('The documents differ');
    }
    if (last !== null && !this.#loading) this.#sum = last;
    if (live) this.#goLive();
    if (refused?.code === 'out-of-order') {
      throw new OutOfStepError('The room expects another edit');
    }
    const line = this.#line;
    // What others did waits until this copy has caught up, and while the room works through a long queue: each time it
    // would cost the whole queue again.
    const isLate =
      (this.#queue.length > LONG || !(live || this.#send)) &&
      this.#fits(line.horizon);
    if (refused || (this.#broken && !isLate)) this.#bring(line.core, refused);
    if (!this.#broken) rec.seen = line.order;
    this.#write();
    this.rest(PAGES * Math.max(1, events));
    const reply: Uint8Array[] = [];
    if (refused) reply.push(bytesOf((out) => out.u(F.RESUME)));
    if (live) [this.#send, this.#doubt] = [send, false];
    if (live || refused) this.#sent = 0;
    if (this.#send) {
      const queue = this.#queue;
      while (this.#sent < Math.min(queue.length, WINDOW)) {
        const batch = queue.slice(this.#sent, this.#sent + BATCH);
        reply.push(this.#edits(batch));
        this.#sent += batch.length;
      }
    }
    // The room moves the horizon once every copy has seen the last checkpoint. This goes after all edits from before it.
    const { seen = -1 } = rec;
    if (
      this.#send &&
      this.#sent === this.#queue.length &&
      this.#told < line.floor &&
      seen >= line.floor
    ) {
      this.#told = seen;
      reply.push(bytesOf((out) => out.u(F.SEEN).u(seen)));
    }
    const rollback = this.#rollback;
    this.#rollback = null;
    return { reply, live, closed, rollback, presence };
  }
  #start(input: In): void {
    const { head, parts } = readParts(input);
    const read = Journal.read(
      this.#rec.core.schema,
      head,
      parts,
      this.#options
    );
    if (!read) throw new BadBytesError('Unknown version');
    this.#loading = {
      ...read,
      parts: [...parts],
      rows: [],
      cuts: new Cuts(),
    };
  }
  #confirm(order: number, sum: Sum): void {
    const line = this.#line;
    const queue = this.#queue;
    const entry = queue.shift();
    if (!entry) throw new OutOfStepError('Nothing to confirm');
    this.#sent = Math.max(0, this.#sent - 1);
    const op = line.brought(entry.op);
    if (this.#broken || entry.skipped) {
      line.apply(op);
      this.#broken = true;
      this.#foreign ||= entry.skipped;
    } else if (entry.core) line.adopt(entry.core, op);
    else line.apply(op);
    if (line.order !== order) throw new OutOfStepError('Missed an edit');
    this.#append(F.ackFrame(order, sum));
  }
  #event({ order, sum, op, horizon }: F.Event, frame: Uint8Array): void {
    const loading = this.#loading;
    const line = loading?.line ?? this.#line;
    if (order !== line.order + 1) throw new OutOfStepError('Missed an edit');
    const [first] = this.#queue;
    if (op && !loading && first?.op.id === op.id) {
      if (JSON.stringify(line.brought(first.op)) === JSON.stringify(op)) {
        this.#confirm(order, sum);
        return;
      }
      // Another copy used this name, and its edit was first.
      this.#queue.shift();
      this.#sent = Math.max(0, this.#sent - 1);
      this.#give(first.op, 'conflict');
      this.#list();
    }
    const last = line.core;
    const moved = op ? false : line.settle(horizon);
    const { core } = line;
    if (moved && !loading) this.#tell(last, core);
    const arrival = op && arrivalOf(core, line.apply(op), op);
    if (loading) {
      loading.rows.push(frame);
      if (!op) loading.cuts.mark(loading.rows.length, moved);
      return;
    }
    if (arrival) this.#arrived.push(arrival);
    this.#broken = true;
    this.#foreign ||= op !== null;
    this.#append(frame);
    if (op) return;
    this.#cuts.mark(Math.min(this.#end, this.#needed), moved);
    // What was given up has no other record, so it moves along.
    if (this.#given.length) this.#append(this.#keptRecord());
  }
  /** The room is done sending what this copy had missed. */
  #goLive(): void {
    const loading = this.#loading;
    const writer = this.#writer;
    const rec = this.#rec;
    let lost: Entry[] = [];
    if (loading) {
      const { line, journal, parts, rows } = loading;
      const isOther = journal.identity.seed !== this.#seed;
      if (isOther) {
        for (const { op } of this.#queue) this.#give(op, 'other-document');
        this.#queue = [];
      } else lost = this.#unknownTo(line);
      // The checkpoint can hold edits whose confirmation got lost.
      this.#queue = this.#queue.filter(
        ({ op }) => partsOf(op.id)[1] >= line.endOf(writer)
      );
      this.#loading = null;
      if (!isOther) this.#tell(this.#line.core, line.core);
      [this.#line, this.#seed, this.#cuts] = [
        line,
        journal.identity.seed,
        loading.cuts,
      ];
      this.#sum = sumOf(line.core);
      this.#broken = true;
      this.#foreign = true;
      this.#arrived = [];
      if (isOther) {
        for (const each of rec.keepers) each.keep(rec.core, null, []);
      }
      this.#box = [];
      this.#journal = journal.seat(writer, parts, rows);
    }
    const end = this.#line.endOf(writer);
    this.#queue.unshift(...lost);
    const [first] = this.#queue;
    const next = first ? partsOf(first.op.id)[1] : rec.clock;
    let missing = 0;
    if (next > end) {
      // The numbers stay used, so later edits keep theirs.
      const { order } = this.#line;
      const op = ownOp({
        id: idOf(writer, end),
        size: next - end,
        seen: order,
        acts: [],
      });
      const entry = { op, core: null, skipped: false, place: this.#end };
      this.#queue.unshift(entry);
      this.#broken = true;
      missing = 1;
    }
    if (lost.length || missing) {
      this.#rollback = { repeated: lost.length, missing };
    }
    rec.clock = Math.max(rec.clock, end);
    if (!loading) return;
    this.#bring(this.#line.core, null, true);
  }
  /**
   * Edits of this writer that the room had confirmed and that its document does not have any more. They go back into the
   * queue, unless a checkpoint here has taken them in already.
   */
  #unknownTo(line: Timeline): Entry[] {
    const writer = this.#writer;
    const queue = this.#queue;
    const from = line.endOf(writer);
    const [first] = queue;
    const to = first ? partsOf(first.op.id)[1] : Infinity;
    const out: Entry[] = [];
    for (const { value: op } of this.#line.core.log.from()) {
      const [name, clock] = partsOf(op.id);
      if (name === writer && clock >= from && clock < to) {
        const entry = { op, core: null, skipped: false, place: this.#end };
        out.push({ ...entry, isLost: true });
      }
    }
    return out;
  }
  #tell(last: Core, next: Core): void {
    this.#passed.push(last);
    for (const each of this.#rec.keepers) each.settle(last, next);
  }
  #give(op: Op, code: string): void {
    if (op.acts.length) {
      this.#given = [...this.#given, { id: op.id, code, text: textOf(op), op }];
    }
  }
  /** Puts the queue on top of the confirmed state and shows the result. */
  #bring(
    head: Core,
    refused: { readonly clock: number; readonly code: string } | null = null,
    /** The store does not have the queue yet. */
    isNew = false
  ): void {
    const rec = this.#rec;
    const last = rec.core;
    const known = this.#given.length;
    let core = head;
    let changed = false;
    const state = () => (this.#queue.length > LONG ? null : core);
    this.#queue = this.#queue.map((entry): Entry => {
      const op = this.#line.brought(entry.op);
      const { place } = entry;
      const isRefused = refused !== null && partsOf(op.id)[1] === refused.clock;
      const isExpired = entry.isLost || op.seen < head.base.order;
      let code = isRefused ? refused.code : null;
      if (isRefused && code === 'expired') code = null;
      try {
        if (code === null) {
          const next =
            isExpired || changed
              ? relocate(op, last, core, head.order, this.#passed)
              : op;
          core = admitted(core, next);
          changed ||= next !== op;
          return { op: next, core: state(), skipped: false, place };
        }
      } catch (error) {
        if (!(error instanceof KernelRefusalError)) throw error;
        ({ code } = error);
      }
      const empty = emptied(op, head.order);
      ({ core } = applyOp(core, empty));
      // The room can still take what does not fit here: it has the edit, and its answer is about an earlier state.
      if (this.#send && !refused && !isExpired && !changed) {
        return { op, core: state(), skipped: true, place };
      }
      changed = true;
      this.#give(op, code);
      return { op: empty, core: state(), skipped: false, place };
    });
    this.#broken = false;
    this.#passed = [];
    if (changed || isNew) {
      this.#list();
      if (this.#given.length) this.#append(this.#keptRecord());
    }
    const foreign = this.#foreign;
    const arrived = this.#arrived;
    [this.#foreign, this.#arrived] = [false, []];
    if (core === last) return;
    const gone = this.#given.slice(known).map(({ id }) => id);
    if (core.base !== last.base || gone.length) {
      for (const each of rec.keepers) each.keep(last, core, gone);
    }
    const frame = shared(core);
    if (!foreign && !changed && sumOf(core) === sumOf(last)) {
      // Nothing to see: the log has only got shorter or longer.
      rec.engine = frame;
      rec.connect(rec.room);
      return;
    }
    rec.publish({
      frame,
      op: null,
      origin: 'remote',
      arrived,
      selection: mapSelection(rec.state.selection, rec.engine, frame),
    });
  }
}
