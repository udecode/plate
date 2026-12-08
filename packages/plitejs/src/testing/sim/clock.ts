import { markDeterministicClock, type SyncClock } from '../../sync/wire/clock';
import { createSimRng, type SimRng } from '../core/rng';
import { flushAsyncTurns } from './turn';

/** Owner-scoped virtual clock handle whose timers cancel immediately on `kill()`. */
export type SimClockScope = SyncClock &
  Readonly<{
    /** Cancels all pending timers armed on this scope and ignores future `wait()` calls. */
    kill: () => void;
  }>;

/** Options for `createSimClock`. */
export type CreateSimClockOptions = Readonly<{
  /** Optional deterministic RNG powering `clock.random()` (defaults to `createSimRng(1)`). */
  rng?: SimRng;
  /** Initial virtual epoch timestamp in milliseconds (default `1_700_000_000_000`). */
  startMs?: number;
}>;

/** Deterministic virtual monotonic clock implementing `SyncClock`. */
export type SimClock = SyncClock &
  Readonly<{
    /**
     * Advances virtual time by `ms` milliseconds, firing all due timers in
     * deterministic `(dueAt, seq)` order and settling async turns between fires.
     * Returns the number of timers fired.
     */
    advance: (ms: number) => Promise<number>;
    /**
     * Repeatedly jumps virtual time to the next scheduled timer until no timers
     * remain or `maxTicks` / `maxMs` is reached. Returns timers fired.
     */
    drain: (
      options?: Readonly<{ maxMs?: number; maxTicks?: number }>
    ) => Promise<number>;
    /** Creates a child clock scope whose timers can be killed atomically on actor crash. */
    scope: () => SimClockScope;
  }>;

type ScheduledTimer = {
  cancelled: boolean;
  dueAt: number;
  fire: () => void;
  scopeId: number;
  seq: number;
};

const DEFAULT_START_MS = 1_700_000_000_000;

/**
 * Creates a pure-TS deterministic virtual clock implementing `SyncClock`.
 * Never mutates global `Date.now`, `Math.random`, or `setTimeout`.
 */
export const createSimClock = (
  options: CreateSimClockOptions = {}
): SimClock => {
  const rng = options.rng ?? createSimRng(1);
  let now =
    options.startMs !== undefined && Number.isFinite(options.startMs)
      ? Math.floor(options.startMs)
      : DEFAULT_START_MS;
  let nextSeq = 0;
  let nextScopeId = 1;
  const killedScopes = new Set<number>();
  const timers: ScheduledTimer[] = [];

  const scheduleForScope = (
    scopeId: number,
    ms: number,
    fire: () => void
  ): (() => void) => {
    if (scopeId !== 0 && killedScopes.has(scopeId)) {
      return () => {};
    }
    const delay = Number.isFinite(ms) ? Math.ceil(Math.max(0, ms)) : 0;
    const entry: ScheduledTimer = {
      cancelled: false,
      dueAt: now + delay,
      fire,
      scopeId,
      seq: nextSeq,
    };

    nextSeq += 1;
    timers.push(entry);

    return () => {
      entry.cancelled = true;
    };
  };

  const popNextDue = (upToMs: number): ScheduledTimer | null => {
    let bestIndex = -1;
    let best: ScheduledTimer | null = null;

    for (let index = timers.length - 1; index >= 0; index -= 1) {
      const candidate = timers[index];

      if (
        candidate.cancelled ||
        (candidate.scopeId !== 0 && killedScopes.has(candidate.scopeId))
      ) {
        timers.splice(index, 1);
        if (bestIndex > index) {
          bestIndex -= 1;
        }
        continue;
      }
      if (candidate.dueAt > upToMs) continue;
      if (
        best === null ||
        candidate.dueAt < best.dueAt ||
        (candidate.dueAt === best.dueAt && candidate.seq < best.seq)
      ) {
        best = candidate;
        bestIndex = index;
      }
    }

    if (best === null || bestIndex === -1) return null;
    timers.splice(bestIndex, 1);

    return best;
  };

  const peekNextDueAt = (): number | null => {
    let earliest: number | null = null;

    for (let index = timers.length - 1; index >= 0; index -= 1) {
      const candidate = timers[index];

      if (
        candidate.cancelled ||
        (candidate.scopeId !== 0 && killedScopes.has(candidate.scopeId))
      ) {
        timers.splice(index, 1);
        continue;
      }
      if (earliest === null || candidate.dueAt < earliest) {
        earliest = candidate.dueAt;
      }
    }

    return earliest;
  };

  const advance = async (ms: number): Promise<number> => {
    const delta = Number.isFinite(ms) ? Math.ceil(Math.max(0, ms)) : 0;
    const target = now + delta;
    let fired = 0;

    await flushAsyncTurns();
    while (true) {
      const next = popNextDue(target);

      if (!next) break;
      now = Math.max(now, next.dueAt);
      fired += 1;
      next.fire();
      await flushAsyncTurns();
    }
    now = Math.max(now, target);

    return fired;
  };

  const drain = async (
    drainOptions: Readonly<{ maxMs?: number; maxTicks?: number }> = {}
  ): Promise<number> => {
    const maxTicks = Math.max(1, Math.floor(drainOptions.maxTicks ?? 10_000));
    const maxMs = Math.max(0, drainOptions.maxMs ?? 600_000);
    const deadline = now + maxMs;
    let fired = 0;

    await flushAsyncTurns();
    while (fired < maxTicks) {
      const earliest = peekNextDueAt();

      if (earliest === null || earliest > deadline) break;
      const next = popNextDue(earliest);

      if (!next) break;
      now = Math.max(now, next.dueAt);
      fired += 1;
      next.fire();
      await flushAsyncTurns();
    }

    return fired;
  };

  const scope = (): SimClockScope => {
    const scopeId = nextScopeId;

    nextScopeId += 1;
    const scopeRng = rng.fork(`clock-scope:${scopeId}`);

    return markDeterministicClock(
      Object.freeze({
        kill: () => {
          killedScopes.add(scopeId);
          for (let index = timers.length - 1; index >= 0; index -= 1) {
            if (timers[index].scopeId === scopeId) {
              timers[index].cancelled = true;
              timers.splice(index, 1);
            }
          }
        },
        now: () => now,
        random: () => scopeRng.next(),
        wait: (ms, fire) => scheduleForScope(scopeId, ms, fire),
      })
    );
  };

  return markDeterministicClock(
    Object.freeze({
      advance,
      drain,
      now: () => now,
      random: () => rng.next(),
      scope,
      wait: (ms, fire) => scheduleForScope(0, ms, fire),
    })
  );
};
