import type { RoomStorage } from './platform';

const META_EXTERNAL_ALARM = 'external_alarm';

export type AlarmMetaStore = Readonly<{
  getMeta: (key: string) => number | null;
  setMeta: (key: string, value: number | null) => void;
}>;

/** Creates a lazy SQLite key-value store for DO alarm metadata. */
export const createSqliteAlarmMetaStore = (
  storage: RoomStorage,
  tableName: string
): AlarmMetaStore => {
  let ready = false;
  const ensure = () => {
    if (ready) return;
    storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${tableName}" (key TEXT PRIMARY KEY, value INTEGER)`
    );
    ready = true;
  };

  return {
    getMeta: (key) => {
      try {
        ensure();
        const rows = storage.sql
          .exec(`SELECT value FROM "${tableName}" WHERE key = ? LIMIT 1`, key)
          .toArray();
        const value = rows[0]?.value;

        return typeof value === 'number' && Number.isFinite(value)
          ? value
          : null;
      } catch {
        return null;
      }
    },
    setMeta: (key, value) => {
      try {
        ensure();
        if (value === null) {
          storage.sql.exec(`DELETE FROM "${tableName}" WHERE key = ?`, key);
        } else {
          storage.sql.exec(
            `INSERT INTO "${tableName}" (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
            key,
            value
          );
        }
      } catch {
        // Best-effort metadata persistence.
      }
    },
  };
};

export type AlarmScheduler = Readonly<{
  ensureAlarm: (deadlineMs: number) => Promise<void>;
  epoch: () => number;
  rearmAfterAlarm: (
    nowMs: number,
    computeNextDeadline: () => Promise<number | null> | number | null,
    scanStartEpoch?: number
  ) => Promise<void>;
}>;

/**
 * Serialized Cloudflare Durable Object alarm multiplexer shared by `SyncRoomHost`
 * and `BlindRelayRoomHost`. Preserves subclass/external alarms when host deadlines
 * preempt them and never resurrects deleted or superseded external alarms.
 */
export const createAlarmScheduler = (
  storage: RoomStorage,
  meta: AlarmMetaStore,
  hostAlarmMetaKey: string
): AlarmScheduler => {
  let alarmChain: Promise<void> = Promise.resolve();
  let alarmEpoch = 0;

  const runStep = (step: () => Promise<void>): Promise<void> => {
    const next = alarmChain.catch(() => undefined).then(step);

    alarmChain = next.then(
      () => undefined,
      () => undefined
    );

    return next;
  };

  return {
    ensureAlarm: (deadlineMs) => {
      if (typeof storage.setAlarm !== 'function') {
        return Promise.resolve();
      }

      return runStep(async () => {
        try {
          const current = await storage.getAlarm?.();
          const lastHostAlarm = meta.getMeta(hostAlarmMetaKey);

          if (current === null || current === undefined) {
            if (lastHostAlarm !== null && lastHostAlarm > Date.now()) {
              meta.setMeta(META_EXTERNAL_ALARM, null);
            }
          } else if (current !== lastHostAlarm) {
            meta.setMeta(META_EXTERNAL_ALARM, current);
          }

          if (
            current === null ||
            current === undefined ||
            deadlineMs < current
          ) {
            await storage.setAlarm?.(deadlineMs);
            meta.setMeta(hostAlarmMetaKey, deadlineMs);
            alarmEpoch += 1;
          }
        } catch {
          // Best-effort alarm scheduling; never fail a message or upgrade turn.
        }
      });
    },
    epoch: () => alarmEpoch,
    rearmAfterAlarm: (nowMs, computeNextDeadline, scanStartEpoch) => {
      if (typeof storage.setAlarm !== 'function') {
        return Promise.resolve();
      }

      return runStep(async () => {
        try {
          const lastHostAlarm = meta.getMeta(hostAlarmMetaKey);
          const savedExternal = meta.getMeta(META_EXTERNAL_ALARM);
          const current = await storage.getAlarm?.();
          let nextHost = await computeNextDeadline();

          // Preserve any earlier host alarm installed concurrently while `alarm()` awaited async checks.
          if (
            scanStartEpoch !== undefined &&
            alarmEpoch !== scanStartEpoch &&
            lastHostAlarm !== null &&
            lastHostAlarm > nowMs &&
            (nextHost === null || lastHostAlarm < nextHost)
          ) {
            nextHost = lastHostAlarm;
          }

          // Only restore a saved external alarm when it wasn't superseded or deleted before our alarm fired.
          const externalLikelyCancelled =
            (current === null || current === undefined) &&
            lastHostAlarm !== null &&
            nowMs + 1000 < lastHostAlarm;
          let futureExternal: number | null =
            !externalLikelyCancelled &&
            savedExternal !== null &&
            savedExternal > nowMs
              ? savedExternal
              : null;

          if (
            current !== null &&
            current !== undefined &&
            current > nowMs &&
            current !== lastHostAlarm
          ) {
            futureExternal = current;
          }

          if (
            nextHost !== null &&
            (futureExternal === null || nextHost <= futureExternal)
          ) {
            meta.setMeta(META_EXTERNAL_ALARM, futureExternal);
            await storage.setAlarm?.(nextHost);
            meta.setMeta(hostAlarmMetaKey, nextHost);
          } else if (futureExternal !== null) {
            await storage.setAlarm?.(futureExternal);
            meta.setMeta(META_EXTERNAL_ALARM, null);
            meta.setMeta(hostAlarmMetaKey, null);
          } else {
            meta.setMeta(META_EXTERNAL_ALARM, null);
            meta.setMeta(hostAlarmMetaKey, null);
          }
        } catch {
          // Best-effort alarm re-arming.
        }
      });
    },
  };
};
