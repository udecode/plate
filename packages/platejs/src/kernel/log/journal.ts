import type { Schema } from '../engine/model/schema';
import { type Sum, sumBytes } from '../engine/model/sum';
import { type In, type Out, bytesOf, In as Reader } from './bytes';
import { Names } from './codec';
import { nameFrame, readSum } from './frames';
import { type Part, Shelf } from './pages';
import { type Batch, type Store, StoreError } from './store';
import { type Start, Timeline } from './timeline';

/** Which document this is, and which one it started as. */
export interface Identity {
  readonly room: string;
  readonly schema: string;
  /** Another one after the room lost its past. */
  readonly epoch: string;
  readonly seed: Sum;
}
const VERSION = 3;
type Edge = Omit<Start, 'base'>;
/** A checkpoint that is on its way into the store. */
interface Job {
  readonly start: Start;
  /** The first record that is still of use after it. */
  readonly cut: number;
  readonly pages: ReturnType<Shelf['save']>;
  tops: { readonly bytes: Uint8Array; readonly ids: readonly number[] } | null;
}
/**
 * Where the log can begin after the horizon moves. A checkpoint is marked first, and the horizon moves there with a
 * later one, so there are two places to remember.
 */
export class Cuts {
  /** For the horizon as it is. */
  now = 0;
  #next = 0;
  mark(at: number, moved: boolean): void {
    if (moved) this.now = this.#next;
    this.#next = at;
  }
}
export interface JournalOptions {
  readonly store?: Store | undefined;
  /** Keeps the pages at hand, for new clients. */
  readonly holds: boolean;
  readonly onLost?: ((error: StoreError) => void) | undefined;
}

/**
 * The stored form of one copy: a checkpoint in pages, the names it uses, and the records after it. A new checkpoint is
 * written a few pages at a time. Until all of them are there, the one before it and the whole log since then count.
 */
export class Journal {
  readonly names: Names;
  readonly identity: Identity;
  /** The writer that this copy belongs to. Empty for a room. */
  readonly owner: string;
  /** The place of the stored checkpoint. */
  horizon: number;
  /** The number of the next record. */
  next = 0;
  /** Why the store stopped. Nothing after that is on disk. */
  lost: StoreError | null = null;
  readonly #shelf: Shelf;
  readonly #store: Store | undefined;
  readonly #onLost: JournalOptions['onLost'];
  readonly #top: Uint8Array;
  readonly #edge: Edge;
  /** The number of the oldest record in the store. */
  #first = 0;
  #job: Job | null = null;
  /** The start of a copy that is not in the store yet. It goes there with the first records of its own. */
  #opening: Batch | null = null;
  head: Uint8Array;
  private constructor(
    identity: Identity,
    owner: string,
    names: Names,
    shelf: Shelf,
    from: { order: number; top: Uint8Array; edge: Edge },
    { store, onLost }: JournalOptions
  ) {
    [this.identity, this.owner, this.names] = [identity, owner, names];
    [this.#shelf, this.#store, this.#onLost] = [shelf, store, onLost];
    [this.horizon, this.#top, this.#edge] = [from.order, from.top, from.edge];
    this.head = this.#encode(from.order, from.edge, from.top);
  }
  /** Starts the journal of a new document. */
  static of(identity: Identity, start: Start, options: JournalOptions) {
    const shelf = new Shelf(options.holds);
    const names = new Names();
    const pages = shelf.save(start.base, names);
    let step = pages.next();
    while (!step.done) step = pages.next();
    const { bytes, ids } = step.value;
    shelf.replace(ids);
    const from = { order: start.base.order, top: bytes, edge: start };
    const journal = new Journal(identity, '', names, shelf, from, options);
    journal.#put({ isFresh: true, head: journal.head, added: shelf.take() });
    return journal;
  }
  /** Reads the head and pages of a checkpoint, from a store or from the room. Null for a version this one cannot read. */
  static read(
    schema: Schema,
    head: Uint8Array,
    parts: ReadonlyMap<number, Uint8Array>,
    options: JournalOptions
  ) {
    const input = new Reader(head);
    if (input.u() !== VERSION) return null;
    const owner = input.s();
    const identity: Identity = {
      room: input.s(),
      schema: input.s(),
      epoch: input.s(),
      seed: readSum(input),
    };
    const names = new Names(input.list(() => input.s()));
    const order = input.u();
    const ends = new Map(
      input.list(() => [names.read(input), input.u()] as const)
    );
    const run = input.u()
      ? { writer: names.read(input), from: input.u(), to: input.u() }
      : null;
    const top = input.rest();
    const shelf = new Shelf(options.holds);
    const base = shelf.load(new Reader(top), parts, names);
    const edge = { ends, run };
    const line = Timeline.from(schema, { base: { ...base, order }, ...edge });
    const from = { order, top, edge };
    const journal = new Journal(identity, owner, names, shelf, from, options);
    return { line, journal };
  }
  #encode(order: number, { ends, run }: Edge, top: Uint8Array) {
    const { names, identity, owner } = this;
    return bytesOf((out) => {
      out
        .u(VERSION)
        .s(owner)
        .s(identity.room)
        .s(identity.schema)
        .s(identity.epoch)
        .raw(sumBytes(identity.seed))
        .u(names.added.length);
      for (const name of names.added) out.s(name);
      out.u(order).u(ends.size);
      for (const [writer, end] of ends) {
        names.write(out, writer);
        out.u(end);
      }
      out.u(run ? 1 : 0);
      if (run) {
        names.write(out, run.writer);
        out.u(run.from).u(run.to);
      }
      out.raw(top);
    });
  }
  #put(batch: Batch): void {
    const store = this.#store;
    const opening = this.#opening;
    if (!store || this.lost) return;
    this.#opening = null;
    const log = [...(opening?.log ?? []), ...(batch.log ?? [])];
    store.write(opening ? { ...opening, ...batch, log } : batch);
    store.saved().then(undefined, (error: unknown) => {
      if (this.lost) return;
      this.lost = error instanceof StoreError ? error : new StoreError(error);
      this.#onLost?.(this.lost);
    });
  }
  /** Settles once everything so far is on disk, and rejects when some of it never gets there. */
  saved(): Promise<void> {
    return this.#store?.saved() ?? Promise.resolve();
  }
  get isStored(): boolean {
    return this.#store !== undefined;
  }
  append(log: readonly Uint8Array[]): void {
    if (!log.length) return;
    this.next += log.length;
    this.#put({ log });
  }
  /** Goes on from the records of a store. `whole` of them could be read, and those after that are taken out. */
  resume(log: readonly Uint8Array[], whole = log.length): void {
    this.next = whole;
    if (whole < log.length) {
      this.#put({ trimmed: log.length, log: log.slice(0, whole) });
    }
  }
  /**
   * The same checkpoint as the first one of a copy that belongs to `writer`. It replaces what the store has together with
   * the next records, which hold the edits of that writer that nobody else has.
   */
  seat(
    writer: string,
    parts: readonly Part[],
    log: readonly Uint8Array[]
  ): Journal {
    const { identity, names } = this;
    const shelf = this.#shelf;
    const store = this.#store;
    const onLost = this.#onLost;
    const from = { order: this.horizon, top: this.#top, edge: this.#edge };
    const own = new Journal(identity, writer, names, shelf, from, {
      store,
      onLost,
      holds: false,
    });
    own.next = log.length;
    own.#opening = { isFresh: true, head: own.head, added: parts, log };
    return own;
  }
  /** Starts to make a checkpoint the stored one, unless another one is still on its way. */
  follow(start: Start, cut: number): void {
    if (this.#job || start.base.order <= this.horizon) return;
    const pages = this.#shelf.save(start.base, this.names);
    this.#job = { start, cut, pages, tops: null };
  }
  /** The place of the checkpoint that is on its way, or null. */
  get target(): number | null {
    return this.#job?.start.base.order ?? null;
  }
  /**
   * Writes a few pages of the checkpoint that is on its way. With the last one it counts, but only when `isFit`: the
   * records after it have to make sense without what came before. Returns whether there is more to write.
   */
  step(pages: number, isFit = true): boolean {
    const job = this.#job;
    const shelf = this.#shelf;
    if (!job) return false;
    for (let left = pages; !job.tops && left > 0; left -= 1) {
      const { done, value } = job.pages.next();
      if (done) job.tops = value;
    }
    const added = shelf.take();
    if (!job.tops || !isFit) {
      if (added.length) this.#put({ added });
      return !job.tops;
    }
    const { start, cut, tops } = job;
    this.#job = null;
    this.horizon = start.base.order;
    this.head = this.#encode(this.horizon, start, tops.bytes);
    const dropped = [...shelf.strays.splice(0), ...shelf.replace(tops.ids)];
    this.#put({ head: this.head, added, dropped, trimmed: cut - this.#first });
    this.#first = cut;
    return false;
  }
  /** Gives a name a number. Returns the record of it, or null when it had one. */
  name(name: string): Uint8Array | null {
    if (!this.names.add(name)) return null;
    const record = nameFrame(name, this.names);
    this.append([record]);
    return record;
  }
  /** The stored checkpoint, for a new client. */
  writeParts(out: Out): void {
    const { head } = this;
    const shelf = this.#shelf;
    const pages = [...shelf.held()];
    out.u(head.length).raw(head).u(pages.length);
    for (const [id, bytes] of pages) out.u(id).u(bytes.length).raw(bytes);
  }
}
/** The head and pages of a checkpoint that `writeParts` wrote. */
export function readParts(input: In): {
  readonly head: Uint8Array;
  readonly parts: Map<number, Uint8Array>;
} {
  const head = input.raw(input.u()).slice();
  const parts = new Map<number, Uint8Array>();
  for (let count = input.u(); count; count -= 1) {
    const id = input.u();
    parts.set(id, input.raw(input.u()));
  }
  return { head, parts };
}
