import type { JsonEditorValue } from '../../core/change/tokens';
import {
  getAttachedTelemetrySink,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../../telemetry/internal';
import { TelemetryOp } from '../../telemetry/types';
import { documentOf } from '../wire/protocol';
import type { SyncServerHostHooks } from './server-types';
import type {
  Checkpoint,
  ClaimedOutboxIntent,
  OutboxIntent,
  StoredEntry,
  SyncActorLease,
  SyncOutboxAckOptions,
  SyncOutboxAckResult,
  SyncOutboxClaimOptions,
  SyncOutboxDiscardOptions,
  SyncOutboxDiscardResult,
  SyncOutboxListOptions,
  SyncOutboxNackOptions,
  SyncOutboxNackResult,
  SyncOutboxReplayOptions,
  SyncOutboxReplayResult,
  SyncProjectionCursor,
  SyncProjectionCursorCommit,
  SyncProjectionCursorCommitResult,
  SyncProjectionDelta,
  SyncStorage,
} from './storage';

export type ServerOutboxApiDeps = Readonly<{
  getTelemetryHost: () => object;
  hostHooks?: SyncServerHostHooks;
  nowMs: () => number;
  replayEntries: (
    name: string,
    checkpoint: Checkpoint,
    entries: readonly StoredEntry[],
    version: number
  ) => Readonly<{ baseValue: JsonEditorValue }>;
  storage: SyncStorage;
}>;

export const createServerOutboxApi = (deps: ServerOutboxApiDeps) => {
  const { getTelemetryHost, hostHooks, nowMs, replayEntries, storage } = deps;

  const listActorLeases = (name: string): Promise<readonly SyncActorLease[]> =>
    storage.listActorLeases(name, nowMs());

  const listOutbox = (
    name: string,
    options?: SyncOutboxListOptions
  ): Promise<readonly OutboxIntent[]> =>
    storage.listOutbox(name, {
      ...options,
      now: options?.now ?? nowMs(),
    });

  const claimOutbox = async (
    name: string,
    options: SyncOutboxClaimOptions
  ): Promise<readonly ClaimedOutboxIntent[]> => {
    const sink = getAttachedTelemetrySink(getTelemetryHost());
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;
    let claimedCount = 0;

    try {
      const claimed = await storage.claimOutbox(name, {
        ...options,
        now: options.now ?? nowMs(),
      });

      claimedCount = claimed.length;
      if (sink && claimedCount > 0) {
        sink.countWorkByIndex(
          TELEMETRY_WORK_COUNTER_INDEX.outboxIntentsClaimed,
          claimedCount
        );
      }

      if (claimed.length > 0) {
        await hostHooks?.onOutboxDeadline?.(name, claimed[0].claimExpiresAt);
      }

      return claimed;
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.OutboxClaim,
          startMs,
          sink.now(),
          statusByte,
          claimedCount,
          0,
          0
        );
      }
    }
  };

  const ackOutbox = async (
    name: string,
    options: SyncOutboxAckOptions
  ): Promise<SyncOutboxAckResult> => {
    const sink = getAttachedTelemetrySink(getTelemetryHost());
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;

    try {
      return await storage.ackOutbox(name, {
        ...options,
        now: options.now ?? nowMs(),
      });
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.OutboxAck,
          startMs,
          sink.now(),
          statusByte,
          1,
          0,
          0
        );
      }
    }
  };

  const nackOutbox = async (
    name: string,
    options: SyncOutboxNackOptions
  ): Promise<SyncOutboxNackResult> => {
    const sink = getAttachedTelemetrySink(getTelemetryHost());
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;

    try {
      const result = await storage.nackOutbox(name, {
        ...options,
        now: options.now ?? nowMs(),
      });

      if (result.nextAttemptAt !== null) {
        await hostHooks?.onOutboxDeadline?.(name, result.nextAttemptAt);
      }

      return result;
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.OutboxNack,
          startMs,
          sink.now(),
          statusByte,
          1,
          0,
          0
        );
      }
    }
  };

  const replayDeadLetter = async (
    name: string,
    options?: SyncOutboxReplayOptions
  ): Promise<SyncOutboxReplayResult> => {
    const result = await storage.replayDeadLetter(name, {
      ...options,
      now: options?.now ?? nowMs(),
    });

    if (result.replayed.length > 0) {
      await hostHooks?.onOutboxPending?.(name);
    }

    return result;
  };

  const discardDeadLetter = (
    name: string,
    options?: SyncOutboxDiscardOptions
  ): Promise<SyncOutboxDiscardResult> =>
    storage.discardDeadLetter(name, {
      ...options,
      now: options?.now ?? nowMs(),
    });

  const nextOutboxDeadline = (
    name: string,
    now?: number
  ): Promise<number | null> => storage.nextOutboxDeadline(name, now ?? nowMs());

  const listOutboxRooms = (limit?: number): Promise<readonly string[]> =>
    storage.listOutboxRooms(nowMs(), limit);

  const getProjectionCursor = (
    name: string,
    consumer: string
  ): Promise<SyncProjectionCursor | null> =>
    storage.getProjectionCursor(name, consumer);

  const commitProjectionCursor = (
    name: string,
    consumer: string,
    cursorUpdate: SyncProjectionCursorCommit
  ): Promise<SyncProjectionCursorCommitResult> =>
    storage.commitProjectionCursor(name, consumer, cursorUpdate);

  const readProjectionDelta = async (
    name: string,
    consumer: string,
    options?: Readonly<{ limit?: number }>
  ): Promise<SyncProjectionDelta | null> => {
    const read = await storage.readProjectionDelta(name, consumer, options);

    if (!read) return null;
    if (read.kind !== 'snapshot') return read;

    const { baseValue } = replayEntries(
      name,
      read.checkpoint,
      read.entries,
      read.version
    );

    return {
      cursor: read.cursor,
      document: documentOf(baseValue),
      epoch: read.epoch,
      floor: read.floor,
      kind: 'snapshot',
      room: read.room,
      ...(read.schema === undefined ? {} : { schema: read.schema }),
      version: read.version,
    };
  };

  return {
    ackOutbox,
    claimOutbox,
    commitProjectionCursor,
    discardDeadLetter,
    getProjectionCursor,
    listActorLeases,
    listOutbox,
    listOutboxRooms,
    nackOutbox,
    nextOutboxDeadline,
    readProjectionDelta,
    replayDeadLetter,
  };
};
