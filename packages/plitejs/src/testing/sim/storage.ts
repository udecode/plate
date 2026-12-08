import { memoryStorageAdapter } from '../../sync/local/storage';
import { createMemoryStorageWithClock } from '../../sync/server/memory-storage';
import type { SyncStorage } from '../../sync/server/storage';
import type { StorageAdapter } from '../../sync/wire/storage-adapter';
import { createSimRng, type SimRng } from '../core/rng';
import type { SimClock } from './clock';

/** Fault injection rates and latency bounds for simulated storage drivers. */
export type SimStorageFaults = Readonly<{
  /** Probability `[0..1]` of failing a read operation with a transient I/O error. */
  failReadRate?: number;
  /** Probability `[0..1]` of failing a write operation BEFORE committing to the backing store. */
  failWriteRate?: number;
  /** Virtual-clock async I/O latency bounds `[minMs, maxMs]`. */
  latencyMs?: readonly [min: number, max: number];
  /** Probability `[0..1]` of committing a write to the backing store and then failing the caller reply. */
  lostReplyRate?: number;
}>;

/** Constructor options for `createSimStorage` and `createSimSyncStorage`. */
export type CreateSimStorageOptions = Readonly<{
  clock?: SimClock;
  faults?: SimStorageFaults;
  rng?: SimRng;
}>;

/** Fault-injecting `StorageAdapter` with concurrency tracking and crash controls. */
export type SimFaultedStorageAdapter = StorageAdapter &
  Readonly<{
    /** Aborts all currently pending delayed I/O operations. */
    crash: () => void;
    /** Updates active storage fault rates/latency mid-simulation. */
    setFaults: (patch: Partial<SimStorageFaults>) => void;
    /** Returns deterministic operation counters and observed peak concurrent writers. */
    stats: () => Readonly<{
      concurrentWritersMax: number;
      errors: number;
      reads: number;
      writes: number;
    }>;
  }>;

/** Fault-injecting `SyncStorage` with commit-then-lost-reply and crash controls. */
export type SimFaultedSyncStorage = SyncStorage &
  Readonly<{
    /** Aborts all currently pending delayed I/O operations. */
    crash: () => void;
    /** Updates active storage fault rates/latency mid-simulation. */
    setFaults: (patch: Partial<SimStorageFaults>) => void;
    /** Returns deterministic operation counters. */
    stats: () => Readonly<{
      errors: number;
      reads: number;
      settles: number;
    }>;
  }>;

type PendingReject = (error: Error) => void;

const pickLatency = (faults: SimStorageFaults, rng: SimRng): number => {
  const bounds = faults.latencyMs;

  if (!bounds) return 0;
  const min = Math.max(0, Math.floor(bounds[0]));
  const max = Math.max(min, Math.floor(bounds[1]));

  return min === max ? min : rng.int(min, max);
};

const waitDelay = (
  delayMs: number,
  clock: SimClock | undefined,
  pending: Set<PendingReject>
): Promise<void> => {
  if (delayMs <= 0 || !clock) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cancel = clock.wait(delayMs, () => {
      if (settled) return;
      settled = true;
      pending.delete(abort);
      resolve();
    });
    const abort: PendingReject = (error) => {
      if (settled) return;
      settled = true;
      cancel();
      pending.delete(abort);
      reject(error);
    };

    pending.add(abort);
  });
};

/** Internal helper wrapping every `SyncStorage` method through `read` or `write` interceptors. */
export const wrapSyncStorage = (
  backing: SyncStorage,
  hooks: Readonly<{
    read: <T>(op: () => Promise<T>) => Promise<T>;
    write: <T>(op: () => Promise<T>, isSettle?: boolean) => Promise<T>;
  }>
): SyncStorage => ({
  ackOutbox: (room, options) =>
    hooks.write(() => backing.ackOutbox(room, options)),
  checkpoint: (room, version) =>
    hooks.read(() => backing.checkpoint(room, version)),
  checkpoints: (room, version) =>
    hooks.read(() => backing.checkpoints(room, version)),
  claimOutbox: (room, options) =>
    hooks.write(() => backing.claimOutbox(room, options)),
  commitProjectionCursor: (room, consumer, update) =>
    hooks.write(() => backing.commitProjectionCursor(room, consumer, update)),
  deletedIds: (room, ids) => hooks.read(() => backing.deletedIds(room, ids)),
  discardDeadLetter: (room, options) =>
    hooks.write(() => backing.discardDeadLetter(room, options)),
  entries: (room, version, throughVersion) =>
    hooks.read(() => backing.entries(room, version, throughVersion)),
  getProjectionCursor: (room, consumer) =>
    hooks.read(() => backing.getProjectionCursor(room, consumer)),
  lastSeq: (room, writer) => hooks.read(() => backing.lastSeq(room, writer)),
  listActorLeases: (room, now) =>
    hooks.read(() => backing.listActorLeases(room, now)),
  listOutbox: (room, options) =>
    hooks.read(() => backing.listOutbox(room, options)),
  listOutboxRooms: (now, limit) =>
    hooks.read(() => backing.listOutboxRooms(now, limit)),
  load: (room, create) => hooks.write(() => backing.load(room, create)),
  logged: (room, version) => hooks.read(() => backing.logged(room, version)),
  mark: (room, writer) => hooks.read(() => backing.mark(room, writer)),
  nackOutbox: (room, options) =>
    hooks.write(() => backing.nackOutbox(room, options)),
  nextLeaseDeadline: (room) =>
    hooks.read(() => backing.nextLeaseDeadline(room)),
  nextOutboxDeadline: (room, now) =>
    hooks.read(() => backing.nextOutboxDeadline(room, now)),
  owners: (room, changes) => hooks.read(() => backing.owners(room, changes)),
  peek: (room) => hooks.read(() => backing.peek(room)),
  pruneActorLeases: (room, now) =>
    hooks.write(() => backing.pruneActorLeases(room, now)),
  putActorLease: (room, input) =>
    hooks.write(() => backing.putActorLease(room, input)),
  reach: (room, limit) => hooks.read(() => backing.reach(room, limit)),
  readProjectionDelta: (room, consumer, options) =>
    hooks.read(() => backing.readProjectionDelta(room, consumer, options)),
  readSnapshot: (room, version) =>
    hooks.read(() => backing.readSnapshot(room, version)),
  receipt: (room, key) => hooks.read(() => backing.receipt(room, key)),
  removeActorLease: (room, peer, expectedGeneration) =>
    hooks.write(() => backing.removeActorLease(room, peer, expectedGeneration)),
  replayDeadLetter: (room, options) =>
    hooks.write(() => backing.replayDeadLetter(room, options)),
  reset: (room, create, expected) =>
    hooks.write(() => backing.reset(room, create, expected)),
  scopes: (room, scopes) => hooks.read(() => backing.scopes(room, scopes)),
  settle: (room, settlement) =>
    hooks.write(() => backing.settle(room, settlement), true),
  turnReceipt: (room, epoch, actor, idempotencyKey) =>
    hooks.read(() => backing.turnReceipt(room, epoch, actor, idempotencyKey)),
  updateSchema: (room, update) =>
    hooks.write(() => backing.updateSchema(room, update)),
});

/**
 * Wraps a `StorageAdapter` (default `memoryStorageAdapter()`) with deterministic
 * I/O latency, read/write error injection, commit-then-lost-reply faults, crash
 * aborts, and concurrent-writer watermark tracking.
 */
export const createSimStorage = (
  base: StorageAdapter = memoryStorageAdapter(),
  options: CreateSimStorageOptions = {}
): SimFaultedStorageAdapter => {
  const rng = options.rng ?? createSimRng(1);
  const { clock } = options;
  let faults: SimStorageFaults = { ...options.faults };
  let reads = 0;
  let writes = 0;
  let errors = 0;
  let activeWriters = 0;
  let concurrentWritersMax = 0;
  const pending = new Set<PendingReject>();

  const runRead = async <T>(op: () => Promise<T>): Promise<T> => {
    reads += 1;
    await waitDelay(pickLatency(faults, rng), clock, pending);
    if ((faults.failReadRate ?? 0) > 0 && rng.bool(faults.failReadRate)) {
      errors += 1;
      throw new Error('sim-storage: injected read failure');
    }

    return op();
  };

  const runWrite = async <T>(op: () => Promise<T>): Promise<T> => {
    writes += 1;
    activeWriters += 1;
    if (activeWriters > concurrentWritersMax) {
      concurrentWritersMax = activeWriters;
    }
    try {
      await waitDelay(pickLatency(faults, rng), clock, pending);
      if ((faults.failWriteRate ?? 0) > 0 && rng.bool(faults.failWriteRate)) {
        errors += 1;
        throw new Error('sim-storage: injected write failure');
      }
      const result = await op();

      if ((faults.lostReplyRate ?? 0) > 0 && rng.bool(faults.lostReplyRate)) {
        errors += 1;
        throw new Error('sim-storage: injected lost write reply');
      }

      return result;
    } finally {
      activeWriters -= 1;
    }
  };

  return Object.freeze({
    crash: () => {
      for (const abort of [...pending]) {
        errors += 1;
        abort(new Error('sim-storage: crashed during pending I/O'));
      }
    },
    load: (key) => runRead(() => base.load(key)),
    loadRange: (prefix) => runRead(() => base.loadRange(prefix)),
    remove: (key) => runWrite(() => base.remove(key)),
    removeRange: (prefix) => runWrite(() => base.removeRange(prefix)),
    save: (key, data) => runWrite(() => base.save(key, data)),
    setFaults: (patch) => {
      faults = { ...faults, ...patch };
    },
    stats: () =>
      Object.freeze({
        concurrentWritersMax,
        errors,
        reads,
        writes,
      }),
  });
};

/**
 * Wraps a `SyncStorage` (default deterministic memory storage bound to `clock`)
 * with deterministic I/O latency, read/write failures, commit-then-lost-reply
 * faults, and crash aborts.
 */
export const createSimSyncStorage = (
  base?: SyncStorage,
  options: CreateSimStorageOptions = {}
): SimFaultedSyncStorage => {
  const rng = options.rng ?? createSimRng(1);
  const { clock } = options;
  const backing = base ?? createMemoryStorageWithClock({}, clock);
  let faults: SimStorageFaults = { ...options.faults };
  let reads = 0;
  let settles = 0;
  let errors = 0;
  const pending = new Set<PendingReject>();

  const runRead = async <T>(op: () => Promise<T>): Promise<T> => {
    reads += 1;
    await waitDelay(pickLatency(faults, rng), clock, pending);
    if ((faults.failReadRate ?? 0) > 0 && rng.bool(faults.failReadRate)) {
      errors += 1;
      throw new Error('sim-sync-storage: injected read failure');
    }

    return op();
  };

  const runWrite = async <T>(
    op: () => Promise<T>,
    isSettle = false
  ): Promise<T> => {
    if (isSettle) settles += 1;
    await waitDelay(pickLatency(faults, rng), clock, pending);
    if ((faults.failWriteRate ?? 0) > 0 && rng.bool(faults.failWriteRate)) {
      errors += 1;
      throw new Error('sim-sync-storage: injected write failure');
    }
    const result = await op();

    if ((faults.lostReplyRate ?? 0) > 0 && rng.bool(faults.lostReplyRate)) {
      errors += 1;
      throw new Error('sim-sync-storage: injected lost write reply');
    }

    return result;
  };

  return Object.freeze({
    ...wrapSyncStorage(backing, { read: runRead, write: runWrite }),
    crash: () => {
      for (const abort of [...pending]) {
        errors += 1;
        abort(new Error('sim-sync-storage: crashed during pending I/O'));
      }
    },
    setFaults: (patch) => {
      faults = { ...faults, ...patch };
    },
    stats: () =>
      Object.freeze({
        errors,
        reads,
        settles,
      }),
  });
};
