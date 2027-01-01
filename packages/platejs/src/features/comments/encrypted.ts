// Comments that the server cannot read. They go through a log of sealed envelopes of their own, so somebody who may only
// read the document can still comment on it. Every device reads the same log and comes to the same threads.
import { stableJson } from '../../core/json';
import { recall } from '../../core/recall';
import {
  type BlindRelay,
  type BlindRelayOptions,
  type BlindRelayScope,
  type RelayStore,
  type BlindRelayEvent,
  type BlindRelayLog,
  type BlindRelayTransport,
  createBlindRelay,
  decryptEnvelope,
  type DeviceIdentity,
  encryptEnvelope,
  type EncryptedEnvelope,
  type KeyEpochRecord,
  type MemberChanges,
  type RelayRecord,
  rotateKeyEpoch,
  unwrapEpochKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
} from '../../sync/e2ee';
import { sha256HexFields } from '../../sync/e2ee/crypto';
import {
  createAsyncQueue,
  decodeUtf8,
  UTF8_ENCODER,
} from '../../sync/e2ee/utf8';
import { isFinal } from '../../sync/transport';
import {
  cloneJsonValue,
  hasShape,
  isListOf,
  isOffset,
  isPlainRecord,
  maybe,
  type Shape,
} from './admission';
import { advance, observed } from './rules';
import {
  type CommentCommand,
  type CommentContext,
  type CommentPrincipal,
  type CommentReceipt,
  type CommentRow,
  type CommentStore,
  answerWith,
  createCommentLog,
  createWaker,
  hashOf,
  isCommentCommand,
  isSayable,
  MAX_CLOCKS,
  nothingOf,
  receiptOf,
} from './store';

/** Names the log of some comments. The document has another one. */
export const commentStreamId = (docId: string, scope: string): string =>
  `comments:${encodeURIComponent(docId)}:${encodeURIComponent(scope)}`;

// ---- what an envelope has

/** The longest command, with the most that its writer can have known. */
const MAX_FRAME = 512 * 1024;
/** The latest time that a date can have. */
const MAX_TIME = 8.64e15;
interface Frame {
  /** Kept free for a signature of each command, which nobody writes or checks yet. */
  readonly authorSignature?: string;
  readonly command: CommentCommand;
  readonly createdAt: number;
  readonly holes?: readonly number[];
}
/** A command after the number of its bytes, so that an envelope can have several. */
function pack(frame: Frame): Uint8Array {
  const bytes = UTF8_ENCODER.encode(JSON.stringify(frame));
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length);
  out.set(bytes, 4);
  return out;
}
/** JSON that has the fields of something, or null. */
function parse<T>(bytes: Uint8Array, shape: Shape): T | null {
  try {
    const value: unknown = JSON.parse(decodeUtf8(bytes));
    return hasShape(value, shape) ? (value as T) : null;
  } catch {
    return null;
  }
}
/** All commands of an envelope, or none when one of them is broken. */
function unpack(bytes: Uint8Array): readonly Frame[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: Frame[] = [];
  for (let at = 0; at < bytes.length;) {
    const start = at + 4;
    if (start > bytes.length) return [];
    const size = view.getUint32(at);
    at = start + size;
    if (size > MAX_FRAME || at > bytes.length) return [];
    const frame = parse<Frame>(bytes.subarray(start, at), {
      command: isPlainRecord,
      createdAt: (time) => isOffset(time) && time <= MAX_TIME,
      holes: maybe(isListOf(isOffset, MAX_CLOCKS)),
    });
    if (!frame) return [];
    frames.push(frame);
  }
  return frames;
}
/** Stands for an envelope and for every one before it. */
const extend = (digest: string, { sig }: EncryptedEnvelope) =>
  sha256HexFields([digest, sig]);
const roleIn = (
  graph: VerifiedKeyEpochGraph,
  deviceId: string,
  epochId = graph.latestEpoch.epochId
) =>
  graph.membersByEpochId
    .get(epochId)
    ?.find((member) => member.deviceId === deviceId)?.role;
const isByAdmin = (
  graph: VerifiedKeyEpochGraph,
  { epochId, writerDeviceId }: EncryptedEnvelope
) => roleIn(graph, writerDeviceId, epochId) === 'admin';

// ---- the relay

/** Lets only an admin close the log behind a checkpoint, and only one that knows all of it. */
function gateLog(log: BlindRelayLog): BlindRelayLog {
  const run = createAsyncQueue();
  let digest = '';
  let last: number | null = null;
  const readUp = async () => {
    for (let at = 0; ;) {
      const page = await log.envelopes(at);
      if (page.after !== at) {
        digest = page.records[0]?.envelope.base?.digest ?? '';
        at = page.after;
      }
      for (const { envelope, seq } of page.records) {
        digest = await extend(digest, envelope);
        at = seq;
      }
      if (at >= page.last || !page.records.length) return at;
    }
  };
  return {
    envelopes: (after) => log.envelopes(after),
    epochs: () => log.epochs(),
    publish: (envelope) =>
      run(async () => {
        last ??= await readUp();
        const { base, epochId, kind } = envelope;
        if (kind === 'snap') {
          const graph = await verifyKeyEpochGraph(await log.epochs());
          const isCurrent =
            graph.ok &&
            isByAdmin(graph, envelope) &&
            epochId === graph.safeWriteHead?.epochId &&
            base?.revision === last &&
            base.digest === digest;
          if (!isCurrent) {
            const message = 'Not a checkpoint of this log';
            return { message, ok: false, reason: 'unauthorized' };
          }
        } else if (kind !== 'inc') {
          const message = 'Comments have no such envelope';
          return { message, ok: false, reason: 'malformed' };
        }
        const result = await log.publish(envelope);
        if (result.ok && result.seq > last) {
          last = result.seq;
          digest = await extend(digest, envelope);
        }
        return result;
      }),
    publishEpoch: (record) =>
      run(async () => {
        last ??= await readUp();
        // Devices that come later check the past by what the key says of it, so that must be all there is.
        if (record.parentEpochIds.length && record.logDigest !== digest) {
          const message = 'The log has more by now';
          return { message, ok: false, reason: 'stale-heads' };
        }
        return log.publishEpoch(record);
      }),
  };
}
/** A relay for encrypted comments. It cannot read them, and keeps anybody but an admin from cutting off their past. */
export function createCommentRelay(
  options?: BlindRelayOptions &
    Readonly<{ store?: (scope: BlindRelayScope) => RelayStore }>
): BlindRelay {
  const relay = createBlindRelay({ trim: true, ...options });
  const logs = new Map<string, BlindRelayLog>();
  return {
    log: (scope) =>
      recall(logs, JSON.stringify([scope.spaceId, scope.docId]), () =>
        gateLog(relay.log(scope))
      ),
    subscribe: relay.subscribe,
  };
}

// ---- a device

/** Whose device each one is. Save its entries: a device that is gone still wrote what it wrote. */
export interface DeviceDirectory {
  /** Throws when a device has another user already. */
  readonly bind: (
    devices: Iterable<readonly [deviceId: string, userId: string]>
  ) => void;
  readonly entries: () => ReadonlyArray<
    readonly [deviceId: string, userId: string]
  >;
  readonly userOf: (deviceId: string) => string;
}
/** Makes a directory of devices. Nobody can take a device off it or give one to another user. */
export function createDeviceDirectory(
  saved: Iterable<readonly [deviceId: string, userId: string]> = []
): DeviceDirectory {
  let users: ReadonlyMap<string, string> = new Map();
  const directory: DeviceDirectory = {
    bind(devices) {
      const next = new Map(users);
      for (const [deviceId, userId] of devices) {
        if (recall(next, deviceId, () => userId) !== userId) {
          throw new Error(`The device ${deviceId} has another user`);
        }
      }
      users = next;
    },
    entries: () => [...users],
    userOf: (deviceId) => users.get(deviceId) ?? deviceId,
  };
  directory.bind(saved);
  return directory;
}

/** What a checkpoint has. */
interface Saved {
  readonly order: number;
  readonly receipts: ReadonlyArray<CommentReceipt & { readonly seq: number }>;
  readonly rows: readonly CommentRow[];
  readonly seen: CommentContext;
}
const readSaved = (bytes: Uint8Array, scope: string): Saved | null =>
  parse(bytes, {
    order: isOffset,
    receipts: isListOf(isPlainRecord, MAX_RECEIPTS),
    rows: (rows) =>
      isListOf(isPlainRecord)(rows) && rows.every((row) => row.scope === scope),
    seen: isPlainRecord,
  });

/** How many answers a device keeps, and with them how long it can tell two commands with one name apart. */
const MAX_RECEIPTS = 64;
const isActorOf = (deviceId: string, actor: string) =>
  actor === deviceId ||
  (actor.startsWith(`${deviceId}_`) &&
    /^[0-9a-f-]{36}$/.test(actor.slice(deviceId.length + 1)));
/** The threads of a log. Nothing in here may depend on the device, or two of them would show other threads. */
function createReplica(scope: string, writers: readonly string[]) {
  const log = createCommentLog(scope);
  const { receipts, rows } = log;
  let resetAt = 0;
  const remember = (receipt: Saved['receipts'][number]) => {
    receipts.set(receipt.mutationId, receipt);
    const [oldest] = receipts.keys();
    if (receipts.size > MAX_RECEIPTS && oldest) receipts.delete(oldest);
  };
  return {
    /** A cursor from before the checkpoint is too old to say what changed since. */
    delta: (after: string | null) =>
      log.delta(Number(after) < resetAt ? null : after, writers),
    knows: (command: CommentCommand) => observed(log.seen, command),
    receipt: (mutationId: string) => receipts.get(mutationId),
    restore(saved: Saved) {
      const { order, seen } = saved;
      Object.assign(log, { order, seen });
      resetAt = order;
      for (const row of saved.rows) rows.set(row.id, row);
      for (const receipt of saved.receipts) remember(receipt);
    },
    save: (): Saved => ({
      order: log.order,
      receipts: [...receipts.values()],
      rows: [...rows.values()],
      seen: log.seen,
    }),
    take(
      deviceId: string,
      bytes: Uint8Array,
      user: Omit<CommentPrincipal, 'actor' | 'scope'>
    ) {
      for (const { command, createdAt, holes } of unpack(bytes)) {
        log.order += 1;
        if (!isCommentCommand(command)) continue;
        const { actor, clock, mutationId, thread } = command;
        if (!isActorOf(deviceId, actor)) continue;
        if (receipts.has(mutationId) || observed(log.seen, command)) continue;
        const hash = hashOf(command);
        const seq = log.order;
        const isTaken = log.take(
          command,
          { ...user, actor, scope },
          { createdAt, seq },
          holes
        );
        // A refused command takes its clock with it, also when nobody remembers the answer any more.
        if (!isTaken && clock === (log.seen[actor]?.prefix ?? 0) + 1) {
          const known = advance(log.seen, command);
          if (isSayable(known, command)) log.seen = known;
        }
        const status = isTaken ? 'committed' : 'rejected';
        remember({ hash, mutationId, seq, status, thread });
      }
    },
  };
}

/** Ends the store, since trying again would end the same way. */
class FinalError extends Error {
  override name = 'FinalError';
}
const REVOKED = 'revoked';
/** How often a device tries to get something in behind what others write at the same time. */
const MAX_TRIES = 8;

/** What `createEncryptedCommentStore` needs. */
export type EncryptedCommentsOptions = Readonly<{
  /** Every device that ever wrote here, with its user. */
  directory: DeviceDirectory;
  docId: string;
  /** The first epoch of the key, for the log that `commentStreamId` names. Everybody in it may comment but `read`. */
  genesis: KeyEpochRecord;
  identity: DeviceIdentity;
  /** The last edit of the document that the room has confirmed here. A comment cannot be about a later one. */
  order?: () => number;
  /** Connects to a relay that `createCommentRelay` made. */
  relay: BlindRelayTransport;
  scope: string;
  spaceId: string;
}>;
/** Encrypted comments of one device. */
export type EncryptedComments = Readonly<{
  /** Keeps what the comments are now, so that the relay can forget how they came to be. Only an admin can. */
  checkpoint: () => Promise<void>;
  /** Why the store ended by itself, or nothing when somebody closed it. */
  closed: Promise<string | undefined>;
  /**
   * Who this tab writes as. Give it to `remoteComments` with the store, and `actor` to the plugin. What it may do follows
   * the role of the device, so a copy of it would be out of date after `rotate`.
   */
  principal: CommentPrincipal;
  /**
   * Changes who has the key. A device that loses it reads nothing that comes after. When an admin gives up that role, a new
   * admin makes the next checkpoint as soon as it is there, and only then can devices read that this change added.
   */
  rotate: (changes: MemberChanges) => Promise<void>;
  /** Answers once the relay has a command. Put `remoteComments` around it to see that at once and to write offline. */
  store: CommentStore;
}>;

/** Opens the encrypted comments of a document. It comes back by itself when the connection is lost. */
export async function createEncryptedCommentStore({
  directory,
  docId,
  genesis,
  identity,
  order,
  relay,
  scope,
  spaceId,
}: EncryptedCommentsOptions): Promise<EncryptedComments> {
  const { deviceId } = identity;
  const address = { docId: commentStreamId(docId, scope), spaceId };
  const trustedGenesisEpochId = genesis.epochId;
  const { clear, wake, watch } = createWaker();
  const run = createAsyncQueue();
  const actor = `${deviceId}_${crypto.randomUUID()}`;
  const replica = createReplica(scope, [actor, deviceId]);
  const keys = new Map<string, CryptoKey>();
  /** The digests of what the relay got and nobody has read from it. */
  const sent = new Map<string, string>();
  const conflicts = new Set<string>();
  const ended = Promise.withResolvers<string | undefined>();
  let graph: VerifiedKeyEpochGraph | null = null;
  let link: ReturnType<BlindRelayTransport> | null = null;
  let at = 0;
  let digest = '';
  /** The key that the last checkpoint is under. */
  let signedIn = '';
  /** What the log has to come by, before anybody can trust the checkpoint that it begins with. */
  let due: string | undefined;
  let over: Readonly<{ reason?: string | undefined }> | null = null;
  let tries = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const end = (reason?: string) => {
    if (over) return;
    over = { reason };
    clearTimeout(timer);
    link?.close();
    link = null;
    ended.resolve(reason);
    wake();
    clear();
  };
  const fail = (error: unknown) => {
    if (error instanceof FinalError) end(error.message);
    if (over || timer) return;
    const lost = link;
    link = null;
    lost?.close();
    timer = setTimeout(
      () => {
        timer = undefined;
        run(connect).catch(fail);
      },
      Math.min(30_000, 250 * 2 ** tries)
    );
    tries += 1;
  };
  const online = () => {
    if (link && graph) return { graph, link };
    throw new Error('The relay is not connected');
  };
  const roleOf = (id: string) => graph && roleIn(graph, id);

  const refresh = async () => {
    const checked = await verifyKeyEpochGraph((await link?.epochs()) ?? [], {
      ...address,
      trustedGenesisEpochId,
    });
    if (!checked.ok || !checked.safeWriteHead) {
      throw new FinalError('untrusted-epoch');
    }
    const ids = new Set(checked.epochs.map(({ epochId }) => epochId));
    if (graph?.epochs.some(({ epochId }) => !ids.has(epochId))) {
      throw new FinalError('untrusted-epoch');
    }
    graph = checked;
    if (!roleOf(deviceId)) throw new FinalError(REVOKED);
  };
  const keyOf = async (epochId: string): Promise<CryptoKey> => {
    const known = keys.get(epochId);
    if (known) return known;
    const { graph: verifiedGraph } = online();
    const epoch = verifiedGraph.epochs.find((each) => each.epochId === epochId);
    const found =
      epoch &&
      (await unwrapEpochKey(epoch, identity, {
        expectedDocId: address.docId,
        expectedSpaceId: spaceId,
        verifiedGraph,
      }));
    if (!found?.ok) throw new FinalError(found?.reason ?? 'untrusted-epoch');
    keys.set(epochId, found.epochKey);
    return found.epochKey;
  };
  const open = async (envelope: EncryptedEnvelope, seq: number) => {
    const result = await decryptEnvelope({
      envelope,
      epochKey: await keyOf(envelope.epochId),
      expectedDocId: address.docId,
      expectedSpaceId: spaceId,
      identity,
      seq,
      verifiedGraph: online().graph,
    });
    if (!result.ok) throw new FinalError(result.reason);
    return result.plaintext;
  };
  const readCheckpoint = async (envelope: EncryptedEnvelope, seq: number) => {
    const { base, epochId, kind } = envelope;
    const { graph: known } = online();
    const { latestEpoch: latest } = known;
    // Who signed it can have lost the right to since. Whoever made the last key read the log up to there.
    if (!at && epochId !== latest.epochId) due = latest.logDigest;
    const isNext = at
      ? seq === at + 1 && base?.revision === at && base.digest === digest
      : base?.revision === seq - 1 &&
        (epochId === latest.epochId || due !== undefined);
    if (kind !== 'snap' || !base || !isNext || !isByAdmin(known, envelope)) {
      throw new FinalError('untrusted-checkpoint');
    }
    const saved = readSaved(await open(envelope, seq), scope);
    if (!saved) throw new FinalError('untrusted-checkpoint');
    if (!at) {
      replica.restore(saved);
      ({ digest } = base);
    } else if (stableJson(saved) !== stableJson(replica.save())) {
      throw new FinalError('untrusted-checkpoint');
    }
    signedIn = epochId;
  };
  const accept = async ({ envelope, seq }: RelayRecord) => {
    const { epochId, kind, writerDeviceId } = envelope;
    const role = () => graph && roleIn(graph, writerDeviceId, epochId);
    if (!role()) await refresh();
    if (kind === 'inc' && seq === at + 1) {
      replica.take(writerDeviceId, await open(envelope, seq), {
        canWrite: role() !== 'read',
        isModerator: role() === 'admin',
        userId: directory.userOf(writerDeviceId),
      });
    } else await readCheckpoint(envelope, seq);
    digest = await extend(digest, envelope);
    at = seq;
    if (digest === due) due = undefined;
    for (const [mutationId, hash] of sent) {
      const receipt = replica.receipt(mutationId);
      if (!receipt) continue;
      sent.delete(mutationId);
      if (receipt.hash !== hash) conflicts.add(mutationId);
    }
  };
  const catchUp = async () => {
    for (;;) {
      const { after, last, records } = await online().link.envelopes(at);
      if (last < at || (after !== at && at)) {
        throw new FinalError('untrusted-log');
      }
      for (const record of records) await accept(record);
      if (at >= last) break;
      if (!records.length) throw new FinalError('untrusted-log');
    }
    if (due !== undefined) throw new FinalError('untrusted-checkpoint');
  };
  const hear = async (event: BlindRelayEvent) => {
    if (event.type === 'epoch') {
      await refresh();
      const { signerDeviceId } = online().graph.latestEpoch;
      // Who made the key does it, as long as they may.
      if (roleOf(signerDeviceId) !== 'admin') await succeed();
    }
    if (event.type !== 'envelope' || event.record.seq <= at) return;
    if (event.record.seq === at + 1) await accept(event.record);
    else await catchUp();
    wake();
  };
  async function connect(): Promise<void> {
    if (over) return;
    const { promise, reject, resolve } = Promise.withResolvers<void>();
    const own: ReturnType<BlindRelayTransport> = relay(address, {
      close: (code, reason) => {
        const message = reason || `${code ?? 'closed'}`;
        const error = isFinal(code)
          ? new FinalError(message)
          : new Error(message);
        reject(error);
        if (link === own) fail(error);
      },
      event: (event) => {
        run(async () => {
          if (link === own) await hear(event);
        }).catch(fail);
      },
      open: resolve,
    });
    link = own;
    await promise;
    const epochs = await own.epochs();
    if (!epochs.length) await own.publishEpoch(genesis);
    await refresh();
    await catchUp();
    await succeed();
    tries = 0;
    wake();
  }

  const seal = async (
    kind: 'inc' | 'snap',
    plaintext: Uint8Array,
    base?: EncryptedEnvelope['base']
  ) => {
    const { epochId } = online().graph.latestEpoch;
    return encryptEnvelope({
      ...address,
      ...(base && { base }),
      epochId,
      epochKey: await keyOf(epochId),
      identity,
      kind,
      plaintext,
    });
  };
  const publishCheckpoint = async (isDone = () => false) => {
    for (let left = MAX_TRIES; ; left -= 1) {
      await catchUp();
      if (isDone()) return;
      if (roleOf(deviceId) !== 'admin') {
        throw new Error('Only an admin can make a checkpoint');
      }
      const saved = UTF8_ENCODER.encode(stableJson(replica.save()));
      const envelope = await seal('snap', saved, { digest, revision: at });
      const result = await online().link.publish(envelope);
      if (result.ok) {
        await accept({ envelope, seq: result.seq });
        return;
      }
      if (!left || result.reason !== 'unauthorized') {
        throw new Error(result.message);
      }
    }
  };
  const isSigned = () => signedIn === online().graph.latestEpoch.epochId;
  /** Makes the first checkpoint under a key when who made the key did not, for devices that have no earlier one. */
  const succeed = async () => {
    const { parentEpochIds } = online().graph.latestEpoch;
    if (roleOf(deviceId) !== 'admin' || !parentEpochIds.length) return;
    try {
      if (!isSigned()) await publishCheckpoint(isSigned);
    } catch (error) {
      if (error instanceof FinalError) throw error;
    }
  };
  const publish = async (
    command: CommentCommand,
    holes?: readonly number[]
  ): Promise<CommentReceipt> => {
    const { mutationId } = command;
    const answer = receiptOf(mutationId);
    if (roleOf(deviceId) === 'read' || (holes?.length ?? 0) > MAX_CLOCKS) {
      return answer('rejected');
    }
    const hash = hashOf(command);
    const receipt = replica.receipt(mutationId);
    const before = sent.get(mutationId) ?? receipt?.hash;
    if (before !== undefined || replica.knows(command)) {
      if (before === hash) return receipt ?? answer('queued');
      conflicts.add(mutationId);
      return answer('conflict');
    }
    const frame = pack({
      command,
      createdAt: Date.now(),
      ...(holes?.length && { holes }),
    });
    const result = await online().link.publish(await seal('inc', frame));
    if (result.ok) {
      sent.set(mutationId, hash);
      return answer('queued');
    }
    if (result.reason !== 'stale-epoch') return answer('rejected');
    await refresh();
    return answer('unavailable');
  };

  try {
    await run(connect);
  } catch (error) {
    end();
    throw error;
  }
  const store: CommentStore = {
    close: () => end(),
    pull: (after, signal) =>
      answerWith(signal, () => {
        if (!over) {
          online();
          if (due === undefined) return replica.delta(after);
          throw new Error('The relay has not sent everything yet');
        }
        // Whoever cannot trust the relay any more still has what they read and wrote.
        if (over.reason !== undefined && over.reason !== REVOKED) {
          throw new Error(over.reason);
        }
        return nothingOf(scope);
      }),
    result: (mutationId, signal) =>
      answerWith(signal, () => {
        const answer = receiptOf(mutationId);
        if (over) return answer('unavailable');
        if (conflicts.has(mutationId)) return answer('conflict');
        return (
          replica.receipt(mutationId) ??
          answer(sent.has(mutationId) ? 'queued' : 'unavailable')
        );
      }),
    async submit(given, signal, holes) {
      const answer = receiptOf(given.mutationId);
      if (!isCommentCommand(given, order?.())) return answer('rejected');
      const command = cloneJsonValue(given);
      if (!over && !link) return answer('unavailable');
      return run(async () =>
        over || signal?.aborted ? answer('aborted') : publish(command, holes)
      );
    },
    watch,
  };
  return {
    checkpoint: () => run(publishCheckpoint),
    closed: ended.promise,
    principal: {
      actor,
      // An admin can change the role of this device while the store is open.
      get canWrite() {
        return (roleOf(deviceId) ?? 'read') !== 'read';
      },
      get isModerator() {
        return roleOf(deviceId) === 'admin';
      },
      scope,
      userId: directory.userOf(deviceId),
    },
    rotate: (changes) =>
      run(async () => {
        const lost = [
          ...(changes.revokeDeviceIds ?? []),
          ...Object.entries(changes.updateRoles ?? {}).flatMap(([id, next]) =>
            next === 'read' ? id : []
          ),
        ];
        for (let left = MAX_TRIES; ; left -= 1) {
          await refresh();
          await catchUp();
          const now = online();
          const { epochRecord } = await rotateKeyEpoch({
            ...changes,
            adminIdentity: identity,
            logDigest: digest,
            previousEpochs: now.graph.epochs,
            revokedCutoff: Object.fromEntries(lost.map((id) => [id, at])),
            trustedGenesisEpochId,
          });
          const result = await now.link.publishEpoch(epochRecord);
          if (result.ok) break;
          if (!left || result.reason !== 'stale-heads') {
            throw new Error(result.message);
          }
        }
        await refresh();
        if (roleOf(deviceId) === 'admin') await publishCheckpoint(isSigned);
      }),
    store,
  };
}
