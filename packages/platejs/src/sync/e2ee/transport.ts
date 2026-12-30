import { sha256HexFields } from './crypto';
import { decryptEnvelope, encryptEnvelope } from './envelopes';
import { rotateKeyEpoch, unwrapEpochKey, verifyKeyEpochGraph } from './epochs';
import type { E2eeMemberRole } from './ratchet-geometry';
import type {
  BlindRelayEvent,
  BlindRelayTransport,
  DeviceIdentity,
  E2eeMemberInput,
  EncryptedEnvelope,
  EnvelopeBase,
  EnvelopeKind,
  KeyEpochId,
  KeyEpochRecord,
  RelayRecord,
  UnreadableEnvelopeReason,
  VerifiedKeyEpochGraph,
} from './types';
import { createAsyncQueue, decodeUtf8, UTF8_ENCODER } from './utf8';

/** The same as in `platejs/sync`, which this part of the package does not load. */
interface Connection {
  readonly room: string;
  readonly writer: string;
}
interface Channel {
  send(message: Uint8Array): void;
  tell(text: string): void;
  close(code?: number, reason?: string): void;
}
interface Handlers extends Omit<Channel, 'send'> {
  open(): void;
  message(bytes: Uint8Array): void;
}
interface Peer {
  receive(message: Uint8Array): void;
  close(): void;
}
/** What `openRoomCopy` of `platejs/sync/server` returns. */
export interface EncryptedRoomCopy {
  readonly schema: string;
  readonly room: Readonly<{ order: number }>;
  connect(writer: string, access: 'read' | 'edit', channel: Channel): Peer;
  reach(message: Uint8Array): 'order' | 'signal' | 'here';
  take(writer: string, message: Uint8Array): string | null;
  signal(writer: string, message: Uint8Array | null): void;
  save(): Uint8Array;
}
/** Options configuring an end-to-end encrypted transport over a blind relay. */
export interface EncryptedTransportOptions {
  readonly relay: BlindRelayTransport;
  readonly spaceId: string;
  /** This device. Its keys never leave it. */
  readonly identity: DeviceIdentity;
  /**
   * The first epoch of the key, or its id. It decides who is a member, so it must not come from the relay. With the
   * record, a relay that has no key for the document yet gets this one.
   */
  readonly genesis: KeyEpochId | KeyEpochRecord;
  /** Runs the room on this device, as in `(options) => openRoomCopy({ ...options, plugins, value })`. */
  readonly copy: (
    options: Readonly<{
      room: string;
      saved: Uint8Array | null;
      onCheckpoint: (writer: string) => void;
    }>
  ) => EncryptedRoomCopy;
  /**
   * The user of a device. The name of each writer has to start with it, so nobody can write as somebody else. All
   * devices have to give the same answer. Without it every device is a user of its own.
   */
  readonly userOf?: ((deviceId: string) => string) | undefined;
}
/** Membership additions, revocations, and role updates applied during key rotation. */
export interface MemberChanges {
  readonly addMembers?: readonly E2eeMemberInput[];
  readonly revokeDeviceIds?: readonly string[];
  readonly updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
}
/** A transport for `SyncPlugin`. */
export interface EncryptedTransport {
  (connection: Connection, handlers: Handlers): Pick<Channel, 'send' | 'close'>;
  /**
   * Changes who can read and write, over a connection that is open. Devices that are taken out cannot read what comes
   * after, and devices that are added can read all that the document holds then.
   */
  rotate(changes: MemberChanges): Promise<void>;
}

const CLOSE = { forbidden: 4003, tooLarge: 1009 } as const;
/** Bytes of waiting edits that go into one envelope, and bytes of a snapshot in one. */
const PART = 512 * 1024;
/** Places in the log that this device can still compare with what others say about them. */
const TRACE = 1024;
const TRIES = 8;
/** Milliseconds. A browser runs the timers of a hidden page once a minute at most. */
const BEAT = 30_000;
const SILENCE = 150_000;

/** Ends a connection. Without a code the client tries again. */
class EndedError extends Error {
  override name = 'EndedError';
  readonly code: number | undefined;
  constructor(reason: string, code?: number) {
    super(reason);
    this.code = code;
  }
}
const final = (reason: string) => new EndedError(reason, CLOSE.forbidden);

interface Head {
  readonly writer: string;
  readonly schema: string;
  /** What this device had in its room at the base of the envelope. */
  readonly order: number;
  /** Names a snapshot, and says how many envelopes it takes. */
  readonly id: string;
  readonly parts: number;
}
type Payload = Readonly<{ head: Partial<Head>; body: Uint8Array }>;
function pack({ head, body }: Payload): Uint8Array {
  const text = UTF8_ENCODER.encode(JSON.stringify(head));
  const bytes = new Uint8Array(4 + text.length + body.length);
  new DataView(bytes.buffer).setUint32(0, text.length);
  bytes.set(text, 4);
  bytes.set(body, 4 + text.length);
  return bytes;
}
function unpack(bytes: Uint8Array): Payload {
  const { buffer, byteOffset } = bytes;
  const end = 4 + new DataView(buffer, byteOffset).getUint32(0);
  const head = JSON.parse(decodeUtf8(bytes.subarray(4, end))) as Partial<Head>;
  return { head, body: bytes.subarray(end) };
}
function joined(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, { length }) => sum + length, 0);
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** A copy of the room, and how far in the log it is. */
interface Place {
  readonly copy: EncryptedRoomCopy;
  at: number;
  digest: string;
  /** The writer whose edit has just led to a checkpoint. */
  checkpoint: string | null;
  /** What this device had at each of the last numbers. */
  readonly trace: Map<number, Readonly<{ digest: string; order: number }>>;
  /** The last number of each device that wrote. */
  readonly wrote: Map<string, number>;
}
const NOTHING = new Uint8Array();

/**
 * Connects an editor to a room that no server can read. Every device seals its edits, a relay puts them in one order,
 * and each device runs the room for itself on that order.
 */
export function encryptedTransport({
  relay,
  spaceId,
  identity,
  genesis,
  copy: openCopy,
  userOf = (deviceId) => deviceId,
}: EncryptedTransportOptions): EncryptedTransport {
  const own = identity.deviceId;
  const trustedGenesisEpochId =
    typeof genesis === 'string' ? genesis : genesis.epochId;
  /** What the last connection left behind, so that the next one goes on from there. */
  let rest: Place | null = null;
  let rotateNow: EncryptedTransport['rotate'] | null = null;
  /** The number of the edit that this device could not agree about, and the devices that turned out to be wrong. */
  let doubt = 0;
  const odd = new Set<string>();
  const isBy = (deviceId: string, writer: unknown): writer is string =>
    typeof writer === 'string' &&
    writer.replace(/\|[^|]*$/, '') === userOf(deviceId);

  function connect(
    { room, writer }: Connection,
    handlers: Handlers
  ): Pick<Channel, 'send' | 'close'> {
    const scope = { docId: room, spaceId };
    const inOrder = createAsyncQueue();
    const keys = new Map<KeyEpochId, CryptoKey>();
    let graph: VerifiedKeyEpochGraph | null = null;
    let place = rest;
    rest = null;
    let peer: Peer | null = null;
    let isOver = false;
    /** Where this connection began to read, and the records from before it had a copy. */
    let from = 0;
    let early: RelayRecord[] = [];
    let isLocked = false;
    let outgoing: Uint8Array[] = [];
    let isSending = false;
    let presence: Uint8Array = NOTHING;
    let isPresenceDue = false;
    let isSignalling = false;
    let beat: ReturnType<typeof setInterval> | undefined;
    /** When the writers on other devices last said something. */
    const heard = new Map<string, number>();

    const link = relay(scope, {
      open: () => run(start),
      event: (event) => run(() => hear(event)),
      close: (code, reason) => over(code, reason),
    });
    function over(code?: number, reason?: string, last?: Promise<unknown>) {
      if (isOver) return;
      isOver = true;
      clearInterval(beat);
      peer?.close();
      for (const each of heard.keys()) place?.copy.signal(each, null);
      if (rotateNow === rotate) rotateNow = null;
      // After a reason to stop, the next try starts from what the relay has.
      if (code === undefined) rest ??= place;
      Promise.resolve(last).then(link.close, link.close);
      queueMicrotask(() => handlers.close(code, reason));
    }
    const fail = (error: unknown) => {
      const { code, message } = error as Partial<EndedError>;
      over(code, message);
    };
    /** Does one thing after another. The connection ends when one of them goes wrong. */
    const run = (work: () => Promise<void>) => {
      inOrder(async () => isOver || work()).catch(fail);
    };

    const roleOf = (deviceId: string) =>
      graph?.convergedMembers.find((member) => member.deviceId === deviceId)
        ?.role;
    const mayWrite = () => (roleOf(own) ?? 'read') !== 'read';
    async function readEpochs() {
      let records = await link.epochs();
      if (!records.length && typeof genesis !== 'string') {
        await link.publishEpoch(genesis);
        records = await link.epochs();
      }
      if (!records.length) throw new EndedError('no-key');
      const next = await verifyKeyEpochGraph(records, {
        ...scope,
        trustedGenesisEpochId,
      });
      if (!next.ok) throw final('tampered');
      const before = roleOf(own);
      graph = next;
      const role = roleOf(own);
      if (!role) throw final('revoked');
      // A room says at the start of a connection what one may do.
      if (before && before !== role) throw new EndedError('role');
      for (const { revokedCutoff = {} } of next.epochs) {
        for (const [deviceId, last] of Object.entries(revokedCutoff)) {
          if ((place?.wrote.get(deviceId) ?? 0) > last) throw final('tampered');
        }
      }
    }
    async function keyOf(epochId: KeyEpochId): Promise<CryptoKey | null> {
      const known = keys.get(epochId);
      const epoch = graph?.epochs.find((each) => each.epochId === epochId);
      if (known || !graph || !epoch) return known ?? null;
      const found = await unwrapEpochKey(epoch, identity, {
        expectedDocId: room,
        expectedSpaceId: spaceId,
        verifiedGraph: graph,
      });
      if (!found.ok) return null;
      keys.set(epochId, found.epochKey);
      return found.epochKey;
    }

    const baseNow = (): EnvelopeBase => ({
      digest: place?.digest ?? '',
      revision: place?.at ?? 0,
    });
    async function publish(
      kind: EnvelopeKind,
      head: Partial<Head>,
      body: Uint8Array,
      base = baseNow()
    ): Promise<void> {
      const plaintext = pack({ head, body });
      for (let tries = 0; tries < TRIES; tries += 1) {
        const epochId = graph?.safeWriteHead?.epochId;
        const epochKey = epochId && (await keyOf(epochId));
        if (!epochKey) throw new EndedError('key-unavailable');
        const result = await link.publish(
          await encryptEnvelope({
            ...scope,
            base,
            epochId,
            epochKey,
            identity,
            kind,
            plaintext,
          })
        );
        if (result.ok) return;
        if (result.reason === 'size') {
          throw new EndedError('too-large', CLOSE.tooLarge);
        }
        if (result.reason !== 'stale-epoch') {
          // A session that only reads can do without telling the others where it is.
          if (kind === 'signal') return;
          throw final(result.reason);
        }
        await readEpochs();
      }
      throw new EndedError('stale-epoch');
    }
    async function publishSnapshot(copy: EncryptedRoomCopy): Promise<void> {
      const base = baseNow();
      const all = copy.save();
      const id = crypto.randomUUID();
      const parts = Math.ceil(all.length / PART);
      for (let i = 0; i < parts; i += 1) {
        const part = all.subarray(i * PART, (i + 1) * PART);
        await publish('snap-chunk', { id }, part, base);
      }
      await publish('snap', { id, parts }, NOTHING, base);
    }

    /** What is in an envelope, or why this device cannot read it. */
    async function open(
      envelope: EncryptedEnvelope,
      seq?: number
    ): Promise<Payload | UnreadableEnvelopeReason> {
      const { epochId } = envelope;
      if (!graph?.epochs.some((epoch) => epoch.epochId === epochId)) {
        await readEpochs();
      }
      const epochKey = await keyOf(epochId);
      if (!graph || !epochKey) return 'key-unavailable';
      const opened = await decryptEnvelope({
        envelope,
        epochKey,
        expectedDocId: room,
        expectedSpaceId: spaceId,
        identity,
        seq,
        verifiedGraph: graph,
      });
      if (!opened.ok) return opened.reason;
      try {
        return unpack(opened.plaintext);
      } catch {
        return 'invalid-ciphertext';
      }
    }
    function newPlace(
      saved: Uint8Array | null,
      { digest, revision }: EnvelopeBase
    ): Place {
      const onCheckpoint = (last: string) => {
        next.checkpoint = last;
      };
      let copy: EncryptedRoomCopy;
      try {
        copy = openCopy({ room, saved, onCheckpoint });
      } catch (error) {
        throw Object.assign(final('schema-mismatch'), { cause: error });
      }
      const next: Place = {
        copy,
        at: revision,
        digest,
        checkpoint: null,
        trace: new Map([[revision, { digest, order: copy.room.order }]]),
        wrote: new Map(),
      };
      return next;
    }
    /** Starts from a snapshot, if this device can read all of it. */
    async function openSnapshot({ envelope, seq }: RelayRecord) {
      const { base, writerDeviceId } = envelope;
      if (!base || base.revision < from) return;
      const manifest = await open(envelope, seq);
      if (manifest === 'key-unavailable') isLocked = true;
      if (typeof manifest === 'string') return;
      const { id, parts } = manifest.head;
      const found: Uint8Array[] = [];
      for (const record of early) {
        const { kind, writerDeviceId: author } = record.envelope;
        if (kind !== 'snap-chunk' || author !== writerDeviceId) continue;
        const part = await open(record.envelope, record.seq);
        if (typeof part !== 'string' && part.head.id === id) {
          found.push(part.body);
        }
      }
      if (!id || found.length !== parts) return;
      place = newPlace(joined(found), base);
      const after = early.filter((record) => record.seq > base.revision);
      early = [];
      for (const record of after) await take(record);
    }
    /** Goes on with the next record of the log. Every device has to come to the same end with it. */
    async function take(record: RelayRecord): Promise<void> {
      const { envelope, seq } = record;
      const { base, kind, sig, writerDeviceId } = envelope;
      if (!place) {
        early.push(record);
        if (kind === 'snap') await openSnapshot(record);
        return;
      }
      const known = place.trace.get(base?.revision ?? -1);
      if (
        base &&
        (base.revision >= seq || base.digest !== (known ?? base).digest)
      ) {
        throw final('tampered');
      }
      const opened = await open(envelope, seq);
      const digest = await sha256HexFields([place.digest, sig]);
      if (opened === 'key-unavailable' || opened === 'key-pending') {
        // This device was out for a while. The next snapshot has what it cannot read.
        place = null;
        throw new EndedError(opened);
      }
      if (opened === 'unsupported-version') throw final(opened);
      // Its writer has sealed nonsense. It is the same for everybody.
      if (opened !== 'invalid-ciphertext') {
        if (typeof opened === 'string') throw final('tampered');
        if (kind === 'inc' && isBy(writerDeviceId, opened.head.writer)) {
          const { schema, order, writer: author } = opened.head;
          if (known && known.order !== order && !odd.has(writerDeviceId)) {
            // One of the two copies is wrong. If it still differs after this one was made again, it is the other one.
            if (doubt !== seq) {
              doubt = seq;
              place = null;
              throw new EndedError('out-of-step');
            }
            odd.add(writerDeviceId);
          }
          if (!known || known.order === order) {
            const code = place.copy.take(author, opened.body);
            const isNewer = code && schema !== place.copy.schema;
            if (isNewer && roleOf(writerDeviceId)) {
              throw final('schema-mismatch');
            }
          }
        }
      }
      place.at = seq;
      place.digest = digest;
      place.wrote.set(writerDeviceId, seq);
      place.trace.set(seq, { digest, order: place.copy.room.order });
      place.trace.delete(seq - TRACE);
      const { checkpoint } = place;
      place.checkpoint = null;
      if (peer && checkpoint === writer) {
        publishSnapshot(place.copy).catch(fail);
      }
    }
    const last = () => place?.at ?? early.at(-1)?.seq ?? from;
    /** Reads all that the relay has. */
    async function catchUp(isNew = false) {
      for (let isFirst = isNew; ; isFirst = false) {
        const asked = isFirst && !place ? undefined : last();
        const page = await link.envelopes(asked);
        if (page.last < last()) throw final('tampered');
        if (isFirst && page.after !== last()) {
          // The relay has dropped what this device had to read next.
          [place, from] = [null, page.after];
        } else if (page.after !== last()) throw new EndedError('gap');
        for (const record of page.records) {
          if (record.seq !== last() + 1) throw final('tampered');
          await take(record);
        }
        if (last() >= page.last) return;
        if (!page.records.length) throw new EndedError('gap');
      }
    }
    async function start() {
      if (!isBy(own, writer)) throw final('writer-mismatch');
      await readEpochs();
      await catchUp(true);
      const isNew =
        !from && !early.some(({ envelope }) => envelope.kind === 'inc');
      if (place) join(place);
      else if (isNew && !isLocked && mayWrite()) {
        // Others may do the same right now. The first snapshot in the log is the one that counts.
        await publishSnapshot(newPlace(null, baseNow()).copy);
      }
    }
    function join({ copy }: Place) {
      peer = copy.connect(writer, mayWrite() ? 'edit' : 'read', {
        send: (message) => isOver || handlers.message(message),
        tell: (text) => isOver || handlers.tell(text),
        close: over,
      });
      rotateNow = rotate;
      beat = setInterval(() => {
        const now = Date.now();
        for (const [each, time] of heard) if (now - time > SILENCE) mute(each);
        if (presence.length) sendPresence().catch(fail);
      }, BEAT);
      handlers.open();
    }
    async function hear(event: BlindRelayEvent) {
      if (event.type === 'epoch') await readEpochs();
      else if (event.type === 'signal') await hearSignal(event.envelope);
      else {
        const { record } = event;
        if (record.seq <= last()) return;
        if (record.seq === last() + 1) await take(record);
        else await catchUp();
        if (place && !peer) join(place);
      }
    }

    const mute = (each: string) => {
      heard.delete(each);
      place?.copy.signal(each, null);
    };
    async function hearSignal(envelope: EncryptedEnvelope) {
      if (!peer || !place) return;
      const opened = await open(envelope);
      if (typeof opened === 'string') return;
      const { body, head } = opened;
      if (!isBy(envelope.writerDeviceId, head.writer)) return;
      if (head.writer === writer) return;
      if (!body.length) {
        mute(head.writer);
        return;
      }
      // Whoever is new has not heard of this one yet.
      if (!heard.has(head.writer) && presence.length) {
        sendPresence().catch(fail);
      }
      heard.set(head.writer, Date.now());
      place.copy.signal(head.writer, body);
    }
    async function sendPresence() {
      isPresenceDue = true;
      if (isSignalling) return;
      isSignalling = true;
      while (isPresenceDue) {
        isPresenceDue = false;
        if (isOver) break;
        await publish('signal', { writer }, presence);
      }
      isSignalling = false;
    }
    async function sendEdits() {
      if (isSending) return;
      isSending = true;
      while (outgoing.length) {
        if (!place || isOver) break;
        let size = 0;
        const end = outgoing.findIndex(
          ({ length }, i) => (size += length) > PART && i > 0
        );
        const parts = outgoing.slice(0, end === -1 ? undefined : end);
        outgoing = outgoing.slice(parts.length);
        const { room: state, schema } = place.copy;
        const head = { writer, schema, order: state.order };
        await publish('inc', head, joined(parts));
      }
      isSending = false;
    }

    async function rotate(changes: MemberChanges): Promise<void> {
      const { revokeDeviceIds = [], updateRoles = {} } = changes;
      const readers = Object.keys(updateRoles).filter(
        (deviceId) => updateRoles[deviceId] === 'read'
      );
      const turn = async () => {
        for (let tries = 0; tries < TRIES; tries += 1) {
          await catchUp();
          if (!graph || !place || isOver) break;
          const { at } = place;
          const { epochRecord } = await rotateKeyEpoch({
            ...changes,
            adminIdentity: identity,
            previousEpochs: graph.epochs,
            revokedCutoff: Object.fromEntries(
              [...revokeDeviceIds, ...readers].map((each) => [each, at])
            ),
            trustedGenesisEpochId,
          });
          const result = await link.publishEpoch(epochRecord);
          if (!result.ok && result.reason !== 'stale-heads') {
            throw new Error(result.message);
          }
          await readEpochs();
          if (!result.ok) continue;
          await catchUp();
          return publishSnapshot(place.copy);
        }
        throw new EndedError('stale-heads');
      };
      try {
        await inOrder(turn);
      } catch (error) {
        if (error instanceof EndedError) fail(error);
        throw error;
      }
    }

    return {
      send(message) {
        if (!place || !peer || isOver) return;
        const to = mayWrite() ? place.copy.reach(message) : 'here';
        if (to === 'here') peer.receive(message);
        else if (to === 'signal') {
          presence = message;
          sendPresence().catch(fail);
        } else {
          outgoing.push(message);
          sendEdits().catch(fail);
        }
      },
      close() {
        const isKnown = presence.length && peer && !isOver;
        over(
          undefined,
          undefined,
          isKnown ? publish('signal', { writer }, NOTHING) : undefined
        );
      },
    };
  }
  return Object.assign(connect, {
    rotate: (changes: MemberChanges) =>
      rotateNow
        ? rotateNow(changes)
        : Promise.reject(new Error('Not connected')),
  });
}
