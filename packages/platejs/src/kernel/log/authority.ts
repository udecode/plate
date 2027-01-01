import { admitNames, admitOp, takeIn } from '../engine/model/admit';
import { compileProgram, openDocument, wrapDoc } from '../engine/model/bridge';
import { KernelRefusalError, copyJson } from '../engine/model/canonical';
import { changeFor } from '../engine/model/change';
import { type Core, coreOf } from '../engine/model/core';
import { type Folded, applyOp } from '../engine/model/fold';
import { indexed } from '../engine/model/lineage';
import { type Op, isWriter, partsOf } from '../engine/model/op';
import { withProposals } from '../engine/model/review';
import { fieldsOf, reduceFields, stateOf } from '../engine/model/session';
import { canSettle } from '../engine/model/settle';
import { type Sum, sumOf } from '../engine/model/sum';
import type { Change, Doc, DocumentJSON, Program } from '../model/types';
import { BadBytesError, TruncatedError, bytesOf, In } from './bytes';
import { readOp } from './codec';
import * as F from './frames';
import {
  Cuts,
  type Identity,
  Journal,
  type JournalOptions,
  nameJournal,
  openJournal,
  savedJournal,
  writeJournalParts,
} from './journal';
import type { Image, Store, StoreError } from './store';
import { checkTimeline, forkTimeline, Timeline } from './timeline';

export interface AuthorityOptions {
  readonly room: string;
  readonly program: Program;
  /** The first document. A stored one goes before it. */
  readonly value: DocumentJSON;
  readonly saved?: Image | null | undefined;
  readonly store?: Store | undefined;
  /** Names a room that starts without a past, so clients of an older one load it again. */
  readonly epoch: string;
  /** `proposed` reads the next document with every pending suggestion in it. */
  readonly authorize?:
    | ((
        writer: string,
        change: Change,
        next: Doc,
        proposed: () => Doc
      ) => boolean)
    | undefined;
  /**
   * The store has lost a write. Nothing that this room has decided since the last good one gets out, so it is of no use
   * any more. A new one on the same store goes on from there, and its clients send again what they have no answer for.
   */
  readonly onLost?: ((error: StoreError) => void) | undefined;
}
/** Messages that promise something. Only `Authority.release` opens them, once what they promise is on disk. */
export class Held {
  readonly #messages: readonly Uint8Array[];
  constructor(messages: readonly Uint8Array[]) {
    this.#messages = messages;
  }
  static open(held: readonly Held[]): readonly Uint8Array[] {
    return held.flatMap((each) => each.#messages);
  }
}
export type Verdict =
  | {
      readonly status: 'applied';
      /** The last event that the edit knew. */
      readonly seen: number;
      /** For everyone else. */
      readonly frame: Held;
      /** For its author. */
      readonly ack: Held;
    }
  | { readonly status: 'refused'; readonly code: string };
/** Events in one message. */
export const BATCH = 64;
/**
 * Pages of a checkpoint that go into the store with each edit. An edit seldom changes more. If it does, the checkpoint
 * takes longer, and the log keeps what it is about until then.
 */
export const PAGES = 4;
/** A name that a client may write under. */
export const isClientName = (name: string): boolean =>
  isWriter(name) && !name.includes('~') && name.length < 256;

/** Thrown when a stored log does not lead to the document that the room had. Opening it would lose confirmed edits. */
export class StoredLogError extends Error {
  override name = 'StoredLogError';
}

/** The copy that decides: it numbers edits, refuses those that do not fit, and moves the horizon. */
export class Authority {
  #line: Timeline;
  readonly #journal: Journal;
  readonly #program: Program;
  readonly #authorize: AuthorityOptions['authorize'];
  readonly #slots;
  #values;
  /** Events after the stored checkpoint, as every client gets them. */
  #frames: Uint8Array[] = [];
  readonly #cuts = new Cuts();
  #sum: Sum;
  #held: {
    readonly horizon: number;
    readonly bytes: Uint8Array;
  } | null = null;
  constructor({
    room,
    program: hooks,
    value,
    saved,
    store,
    epoch,
    authorize,
    onLost,
  }: AuthorityOptions) {
    copyJson(room);
    const { program, g3 } = compileProgram(hooks);
    this.#program = program;
    this.#authorize = authorize;
    ({ slots: this.#slots, values: this.#values } = fieldsOf(program));
    const options: JournalOptions = { store, holds: true, onLost };
    if (saved) {
      const read = Journal.read(g3, saved.head, saved.parts, options);
      if (!read) throw new BadBytesError('Unknown version');
      if (read.journal.identity.schema !== program.schema.id) {
        throw new BadBytesError('Another schema');
      }
      ({ line: this.#line, journal: this.#journal } = read);
      this.#sum = sumOf(this.#line.core);
      this.#replay(saved.log);
      return;
    }
    const { doc: seed } = openDocument(value, program.schema, g3);
    const core = coreOf(g3, seed);
    this.#line = new Timeline(core);
    this.#sum = sumOf(core);
    const identity: Identity = {
      room,
      schema: program.schema.id,
      epoch,
      seed: this.#sum,
    };
    this.#journal = openJournal(identity, this.#line.start, options);
    for (const name of Object.keys(seed.roots)) this.#nameRoot(name);
  }
  get order(): number {
    return this.#line.order;
  }
  get horizon(): number {
    return this.#line.horizon;
  }
  get identity(): Identity {
    return this.#journal.identity;
  }
  /** The place of the last checkpoint. The next one moves the horizon here. */
  get floor(): number {
    return this.#line.floor;
  }
  /**
   * Whether the last checkpoint is still being worked out, a part with each edit. Another one now would have to do the
   * rest at once.
   */
  get isSettling(): boolean {
    return this.#line.isBusy;
  }
  get doc(): Doc {
    return this.#wrap(this.#line.core);
  }
  get proposedDoc(): Doc {
    return this.#wrap(withProposals(this.#line.core));
  }
  /** Records that name every writer and root so far, from the `from`th on. */
  names(from = 0): Held {
    const { names } = this.#journal;
    return new Held(
      names.added.slice(from).map((name) => F.nameFrame(name, names))
    );
  }
  endOf(writer: string): number {
    return this.#line.endOf(writer);
  }
  #wrap(core: Core): Doc {
    const { room, epoch } = this.identity;
    return wrapDoc(indexed(core), {
      room,
      schema: this.#program.schema,
      epoch,
      sessionPrefix: `room/${room}`,
    });
  }
  #nameRoot(name: string): Uint8Array[] {
    return name === 'main'
      ? []
      : [name, `@${name}`]
          .map((n) => nameJournal(this.#journal, n))
          .filter((record) => record !== null);
  }
  /** Gives a writer a number that stands for its name in every message. */
  name(name: string): Held {
    const record = nameJournal(this.#journal, name);
    return new Held(record ? [record] : []);
  }
  /** Settles once everything that the room has decided so far is on disk. Rejects when some of it never gets there. */
  saved(): Promise<void> {
    return savedJournal(this.#journal);
  }
  /**
   * Hands out messages once everything that the room has decided so far is on disk, in the order of the calls. After a
   * lost write that never happens. Each message has a few events, so a copy that missed many takes them one turn at a
   * time.
   */
  release(
    held: readonly Held[],
    send: (messages: readonly Uint8Array[]) => void
  ): void {
    const journal = this.#journal;
    const open = () => {
      const all = Held.open(held);
      const messages: Uint8Array[] = [];
      for (let i = 0; i < all.length; i += BATCH) {
        const parts = all.slice(i, i + BATCH);
        messages.push(
          bytesOf((out) => {
            for (const part of parts) out.raw(part);
          })
        );
      }
      if (messages.length) send(messages);
    };
    if (journal.isStored) savedJournal(journal).then(open, () => {});
    else open();
  }
  /**
   * Reads the rest of a stored log. A last record that ends too early was never sent, so it is dropped. Any other one
   * that does not fit is an error: this room has promised it to somebody.
   */
  #replay(log: readonly Uint8Array[]): void {
    const { horizon: from } = this;
    let whole = 0;
    for (const record of log) {
      const event = this.#stored(record, whole === log.length - 1);
      if (event === 'torn') break;
      whole += 1;
      if (!event || event.order <= from) continue;
      const { op, order, sum, horizon } = event;
      if (op) this.#line.apply(op);
      else this.#cuts.mark(whole, this.#line.settle(horizon));
      this.#sum = checkTimeline(this.#line);
      if (order !== this.order || sum !== this.#sum) {
        throw new StoredLogError(`Event ${order} of the stored log differs`);
      }
      this.#frames.push(record);
    }
    this.#journal.resume(log, whole);
  }
  #stored(record: Uint8Array, isLast: boolean): F.Event | 'torn' | null {
    const input = new In(record);
    try {
      const kind = input.u();
      if (kind === F.NAME) {
        F.readName(input, this.#journal.names);
        return null;
      }
      const event = F.readEvent(kind, input, this.#journal.names);
      if (input.more) throw new BadBytesError('More than one event');
      return event;
    } catch (error) {
      if (isLast && error instanceof TruncatedError) return 'torn';
      throw error;
    }
  }
  /**
   * Goes on with a checkpoint that is on its way into the store. Every edit does a part of it. A room at rest can call
   * this until it returns false.
   */
  rest(pages = PAGES): boolean {
    const journal = this.#journal;
    const line = this.#line;
    const cuts = this.#cuts;
    const { horizon } = journal;
    journal.follow(line.start, cuts.now);
    const isMore = journal.step(pages);
    if (journal.horizon > horizon) {
      this.#frames = this.#frames.slice(journal.horizon - horizon);
    }
    return isMore;
  }
  /** Reads one edit from a client. The name of its writer comes from the connection. */
  read(input: In, writer: string): Op {
    const { op } = takeIn(readOp(input, writer, this.#journal.names, 0));
    if (!op) throw new BadBytesError('Malformed edit');
    return op;
  }
  submit(writer: string, sent: Op): Verdict {
    const [author, clock] = partsOf(sent.id);
    // The log keeps an edit under the name of its connection, so one with another name would read back as another edit.
    if (author !== writer) return { status: 'refused', code: 'malformed' };
    if (clock !== this.endOf(writer)) {
      return { status: 'refused', code: 'out-of-order' };
    }
    const { core } = this.#line;
    const op = this.#line.brought(sent);
    let folded: Folded;
    try {
      admitOp(core, op);
      admitNames(op, (name) => this.endOf(name));
      folded = applyOp(core, op);
    } catch (error) {
      return {
        status: 'refused',
        code: error instanceof KernelRefusalError ? error.code : 'malformed',
      };
    }
    // An edit without acts only gives up its numbers, so there is nothing to allow.
    if (op.acts.length) {
      const program = this.#program;
      const slots = this.#slots;
      const values = this.#values;
      const change = changeFor(core, folded, op, 'remote');
      const doc = this.#wrap(folded.core);
      const next = reduceFields(slots, values, change, doc);
      const code = program.admit(
        stateOf(program, this.#wrap(core), core.order, values),
        stateOf(program, doc, folded.core.order, next),
        change
      );
      if (code !== null) return { status: 'refused', code };
      const proposed = () => this.#wrap(withProposals(folded.core));
      if (this.#authorize && !this.#authorize(writer, change, doc, proposed)) {
        return { status: 'refused', code: 'unauthorized' };
      }
      this.#line.adopt(folded.core, op);
      this.#values = next;
    } else this.#line.adopt(folded.core, op);
    return this.#record(writer, op);
  }
  #record(writer: string, op: Op): Extract<Verdict, { status: 'applied' }> {
    const names = op.acts.flatMap((act) =>
      act.do === 'root' && act.children ? this.#nameRoot(act.root) : []
    );
    this.#sum = checkTimeline(this.#line);
    const { names: known } = this.#journal;
    const frame = F.opFrame(this.order, this.#sum, writer, op, known);
    this.#push(frame);
    this.rest();
    return {
      status: 'applied',
      seen: op.seen,
      frame: new Held([...names, frame]),
      ack: new Held([...names, F.ackFrame(this.order, this.#sum)]),
    };
  }
  #push(frame: Uint8Array): void {
    this.#frames.push(frame);
    this.#journal.append([frame]);
  }
  /**
   * Takes a checkpoint and returns the message about it. It moves the horizon as far as that can go without a change to
   * the document, so a room can call this whenever it likes.
   */
  checkpoint(): Held {
    // On a copy, so a checkpoint counts as a whole or not at all.
    const line = forkTimeline(this.#line);
    const moved = line.settle(
      canSettle(line.core, line.trial) ? line.floor : line.horizon
    );
    this.#line = line;
    this.#sum = sumOf(line.core);
    const frame = F.settleFrame(this.order, this.#sum, this.horizon);
    this.#push(frame);
    this.#cuts.mark(this.#journal.next, moved);
    this.rest();
    return new Held([frame]);
  }
  /** Events after the last one a client has, or null when it has to load the checkpoint first. */
  since(order: number, sum: Sum): Held | null {
    const count = order - this.#journal.horizon;
    if (count < 0 || count > this.#frames.length) return null;
    const last = this.#frames[count - 1];
    if (last) {
      const input = new In(last);
      input.u();
      input.u();
      if (F.readSum(input) !== sum) return null;
    }
    return new Held(this.#frames.slice(count));
  }
  /** The stored checkpoint and everything after it, for a client that starts from nothing. Changes nothing. */
  snapshot(): { readonly base: Held; readonly after: Held } {
    const journal = this.#journal;
    if (this.#held?.horizon !== journal.horizon) {
      this.#held = {
        horizon: journal.horizon,
        bytes: bytesOf((out) => writeJournalParts(journal, out.u(F.BASE))),
      };
    }
    return {
      base: new Held([this.#held.bytes]),
      after: new Held(this.#frames),
    };
  }
}
