import { isEnvelope, verifyEnvelope } from './envelopes';
import { verifyKeyEpochGraph } from './epochs';
import type {
  BlindRelayEpochResult,
  BlindRelayEvent,
  BlindRelayLog,
  BlindRelayPublishResult,
  BlindRelayScope,
  EncryptedEnvelope,
  KeyEpochId,
  KeyEpochRecord,
  RelayCall,
  RelayPage,
  RelayRecord,
  VerifiedKeyEpochGraph,
} from './types';
import { createAsyncQueue, sameValue, utf8ByteLength } from './utf8';

type Awaitable<T> = T | Promise<T>;
/** What a relay keeps about a document. `snapshots` has the numbers that the snapshots go up to. */
export type RelayList = 'envelopes' | 'epochs' | 'snapshots';
/** Lists of texts, numbered from 1 on without gaps. */
export interface RelayStore {
  /** Adds a text under the next number, together with its name if it has one. It throws when that number is taken. */
  append(
    list: RelayList,
    number: number,
    text: string,
    name?: string
  ): Awaitable<void>;
  /** The number that a name was added with, or null. It stays known when its text is dropped. */
  find(list: RelayList, name: string): Awaitable<number | null>;
  /** Removes everything up to a number. */
  drop(list: RelayList, to: number): Awaitable<void>;
  /** The numbers of the oldest and the newest text. The first is one more than the last in an empty list. */
  ends(list: RelayList): Awaitable<readonly [first: number, last: number]>;
  /** The texts after a number, in order, until they take about so many bytes. One at least, if there is one. */
  read(
    list: RelayList,
    after: number,
    bytes: number
  ): Awaitable<ReadonlyArray<readonly [number: number, text: string]>>;
}
/** Size, retention, and trusted-genesis options for a blind relay document log. */
export interface BlindRelayOptions {
  /** The largest envelope or epoch, in bytes. */
  readonly maxBytes?: number | undefined;
  /**
   * Drops what lies before the last snapshot but one. A relay cannot read a snapshot, so every device that can write
   * can then make the relay forget the past.
   */
  readonly trim?: boolean | undefined;
  /** The first epoch of the key. Without it the first one that comes in counts. The devices check it either way. */
  readonly trustedGenesisEpochId?: KeyEpochId | undefined;
}

const MAX_BYTES = 1024 * 1024;
const PAGE_BYTES = 900 * 1024;

/** Creates an in-memory RelayStore for local testing or ephemeral blind relays. */
export function memoryRelayStore(): RelayStore {
  interface List {
    first: number;
    readonly texts: string[];
    readonly names: Map<string, number>;
  }
  const lists = new Map<RelayList, List>();
  const at = (name: RelayList): List => {
    const list = lists.get(name) ?? { first: 1, texts: [], names: new Map() };
    lists.set(name, list);
    return list;
  };
  return {
    append: (list, number, text, name) => {
      const { texts, names } = at(list);
      texts.push(text);
      if (name !== undefined) names.set(name, number);
    },
    find: (list, name) => at(list).names.get(name) ?? null,
    drop: (name, to) => {
      const list = at(name);
      list.texts.splice(0, to - list.first + 1);
      list.first = to + 1;
    },
    ends: (name) => {
      const { first, texts } = at(name);
      return [first, first + texts.length - 1];
    },
    read: (name, after, bytes) => {
      const { first, texts } = at(name);
      const found: Array<readonly [number, string]> = [];
      let size = 0;
      for (let i = Math.max(0, after + 1 - first); i < texts.length; i += 1) {
        const text = texts[i] ?? '';
        size += text.length;
        if (found.length && size > bytes) break;
        found.push([first + i, text]);
      }
      return found;
    },
  };
}

interface Known {
  readonly epochs: readonly KeyEpochRecord[];
  readonly graph: VerifiedKeyEpochGraph | null;
}
const refuse = <Reason extends string>(reason: Reason, message: string) =>
  ({ message, ok: false, reason }) as const;

/** Orders the sealed envelopes of one document. It checks who may write, and cannot read what they write. */
export class RelayDocument implements BlindRelayLog {
  readonly #scope: BlindRelayScope;
  readonly #store: RelayStore;
  readonly #options: BlindRelayOptions;
  readonly #emit: (event: BlindRelayEvent) => void;
  /** One thing at a time, so that everybody hears of the envelopes in their order. */
  readonly #run = createAsyncQueue();
  #known: Known | null = null;

  constructor(
    scope: BlindRelayScope,
    store: RelayStore,
    emit: (event: BlindRelayEvent) => void,
    options: BlindRelayOptions = {}
  ) {
    this.#scope = scope;
    this.#store = store;
    this.#emit = emit;
    this.#options = options;
  }
  async #verify(epochs: readonly KeyEpochRecord[]) {
    const first = epochs.find((epoch) => !epoch.parentEpochIds?.length);
    const { trustedGenesisEpochId = first?.epochId ?? '' } = this.#options;
    return verifyKeyEpochGraph(epochs, {
      ...this.#scope,
      trustedGenesisEpochId,
    });
  }
  async #epochs(): Promise<Known> {
    if (this.#known) return this.#known;
    const texts = await this.#store.read('epochs', 0, Number.POSITIVE_INFINITY);
    const epochs = texts.map(([, text]) => JSON.parse(text) as KeyEpochRecord);
    const graph = epochs.length ? await this.#verify(epochs) : null;
    if (graph && !graph.ok) throw new Error(graph.message);
    this.#known = { epochs, graph };
    return this.#known;
  }
  /** The number that the newest snapshot goes up to. */
  async #snapshot(): Promise<number> {
    const [, last] = await this.#store.ends('snapshots');
    const [newest] = last
      ? await this.#store.read('snapshots', last - 1, 1)
      : [];
    return Number(newest?.[1] ?? 0);
  }
  async #read(after: number, bytes: number): Promise<RelayRecord[]> {
    const texts = await this.#store.read('envelopes', after, bytes);
    return texts.map(([seq, text]) => ({
      envelope: JSON.parse(text) as EncryptedEnvelope,
      seq,
    }));
  }
  #isTooLarge(text: string): boolean {
    return utf8ByteLength(text) > (this.#options.maxBytes ?? MAX_BYTES);
  }

  epochs(): Promise<readonly KeyEpochRecord[]> {
    return this.#run(async () => {
      const { epochs } = await this.#epochs();
      return epochs;
    });
  }
  envelopes(asked?: number): Promise<RelayPage> {
    return this.#run(async () => {
      const [first, last] = await this.#store.ends('envelopes');
      const after =
        asked === undefined || asked < first - 1
          ? await this.#snapshot()
          : asked;
      return { after, last, records: await this.#read(after, PAGE_BYTES) };
    });
  }
  publish(envelope: EncryptedEnvelope): Promise<BlindRelayPublishResult> {
    return this.#run(() => this.#publish(envelope));
  }
  async #publish(
    envelope: EncryptedEnvelope
  ): Promise<BlindRelayPublishResult> {
    if (!isEnvelope(envelope)) return refuse('malformed', 'Not an envelope');
    const text = JSON.stringify(envelope);
    if (this.#isTooLarge(text)) return refuse('size', 'Envelope too large');
    const { docId, spaceId } = this.#scope;
    if (envelope.docId !== docId || envelope.spaceId !== spaceId) {
      return refuse('unauthorized', 'Another document');
    }
    const { graph } = await this.#epochs();
    if (!graph) return refuse('key-pending', 'No key epoch yet');
    const checked = await verifyEnvelope(envelope, graph);
    if (!checked.ok) return refuse(checked.reason, 'Envelope refused');
    const { base, kind, sig } = envelope;
    // The signature stands for everything in an envelope. A device that got no answer sends the same one again.
    const known =
      kind === 'signal' ? null : await this.#store.find('envelopes', sig);
    if (known !== null) {
      // The relay can have stopped between the two writes of a snapshot.
      if (kind === 'snap' && base) await this.#mark(base.revision);
      return { ok: true, seq: known };
    }
    if (graph.safeWriteHead?.epochId !== envelope.epochId) {
      return refuse('stale-epoch', 'There is a newer key');
    }
    const [, last] = await this.#store.ends('envelopes');
    if (kind === 'signal') {
      this.#emit({ envelope, type: 'signal' });
      return { ok: true, seq: last };
    }
    if (base ? base.revision > last : kind === 'snap') {
      return refuse('malformed', 'Built on a log that nobody has seen');
    }
    const seq = last + 1;
    await this.#store.append('envelopes', seq, text, sig);
    if (kind === 'snap' && base) await this.#mark(base.revision);
    this.#emit({ record: { envelope, seq }, type: 'envelope' });
    return { ok: true, seq };
  }
  async #mark(revision: number): Promise<void> {
    const before = await this.#snapshot();
    if (revision <= before) return;
    const [, last] = await this.#store.ends('snapshots');
    await this.#store.append('snapshots', last + 1, String(revision));
    if (this.#options.trim) await this.#store.drop('envelopes', before);
  }
  publishEpoch(record: KeyEpochRecord): Promise<BlindRelayEpochResult> {
    return this.#run(() => this.#publishEpoch(record));
  }
  async #publishEpoch(record: KeyEpochRecord): Promise<BlindRelayEpochResult> {
    const text = JSON.stringify(record) ?? '';
    if (this.#isTooLarge(text)) return refuse('size', 'Epoch too large');
    const { epochs } = await this.#epochs();
    const [, last] = await this.#store.ends('envelopes');
    const same = epochs.find(({ epochId }) => epochId === record?.epochId);
    if (same) {
      return sameValue(same, record)
        ? { last, ok: true }
        : refuse('epoch-conflict', 'Another epoch has this id');
    }
    if (epochs.length && !record?.parentEpochIds?.length) {
      return refuse('epoch-conflict', 'The key has its first epoch already');
    }
    const next = [...epochs, record];
    const graph = await this.#verify(next);
    if (!graph.ok) return refuse('invalid-epoch-chain', graph.message);
    if (!graph.safeWriteHead) {
      return refuse('stale-heads', 'Another epoch came first');
    }
    if (await this.#hasLate(record)) {
      return refuse('stale-heads', 'A device wrote after its last number');
    }
    await this.#store.append('epochs', next.length, text);
    this.#known = { epochs: next, graph };
    this.#emit({ record, type: 'epoch' });
    return { last, ok: true };
  }
  /** Whether a device that loses the right to write has more in the log than the epoch lets it have. */
  async #hasLate({ ops, revokedCutoff = {} }: KeyEpochRecord) {
    for (const op of ops) {
      const isLoss =
        op.kind === 'revoke' || (op.kind === 'set-role' && op.role === 'read');
      if (!isLoss) continue;
      let after = revokedCutoff[op.deviceId] ?? 0;
      for (;;) {
        const page = await this.#read(after, PAGE_BYTES);
        const isLate = page.some(
          ({ envelope }) => envelope.writerDeviceId === op.deviceId
        );
        if (isLate) return true;
        const end = page.at(-1);
        if (!end) break;
        after = end.seq;
      }
    }
    return false;
  }
}

/** Does what a device asked for over a connection. */
export function answerCall(
  log: BlindRelayLog,
  call: RelayCall,
  mayWrite: boolean
): Promise<unknown> {
  const [name] = call;
  if (name === 'epochs') return log.epochs();
  if (name === 'envelopes') {
    const after = Number.isSafeInteger(call[1]) ? call[1] : undefined;
    return log.envelopes(after);
  }
  if (!mayWrite) {
    return Promise.resolve(refuse('unauthorized', 'This session only reads'));
  }
  if (name === 'publish') return log.publish(call[1]);
  if (name === 'publishEpoch') return log.publishEpoch(call[1]);
  return Promise.reject(new Error('Unknown call'));
}
