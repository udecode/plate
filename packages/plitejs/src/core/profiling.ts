import {
  getActiveTelemetrySink,
  internCoreProfileDetailId,
  isTelemetryActive,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';

type LegacyGlobalProfiler = {
  acceptsCoreDuration?: (id: string) => boolean;
  record?: (event: { duration: number; id: string; kind: 'core-time' }) => void;
};

const getLegacyProfiler = (): LegacyGlobalProfiler | undefined =>
  (
    globalThis as typeof globalThis & {
      __EDITOR_REACT_RENDER_PROFILER__?: LegacyGlobalProfiler;
    }
  ).__EDITOR_REACT_RENDER_PROFILER__;

const now = () => globalThis.performance?.now?.() ?? Date.now();

/** Fast guard preventing dynamic label template-string allocation when profiling is off. */
export const isCoreProfilingActive = (): boolean =>
  isTelemetryActive() || getLegacyProfiler() !== undefined;

export const profileCoreDuration = <T>(id: string, callback: () => T): T => {
  const sink = getActiveTelemetrySink();
  const profiler = getLegacyProfiler();

  if (sink === null && profiler === undefined) {
    return callback();
  }

  const recordLegacy =
    profiler !== undefined && profiler.acceptsCoreDuration?.(id) !== false;

  if (sink === null && !recordLegacy) {
    return callback();
  }

  if (sink !== null) {
    const spanId = sink.enterSyncSpan();
    const startMs = sink.now();
    const legacyStart = recordLegacy ? now() : 0;
    let statusByte: 0 | 1 = 0;

    try {
      return callback();
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      sink.exitSyncSpan(
        spanId,
        TelemetryOp.CoreProfile,
        startMs,
        statusByte,
        0,
        internCoreProfileDetailId(id)
      );
      if (recordLegacy) {
        profiler.record?.({
          duration: now() - legacyStart,
          id,
          kind: 'core-time',
        });
      }
    }
  }

  const start = now();

  try {
    return callback();
  } finally {
    profiler?.record?.({
      duration: now() - start,
      id,
      kind: 'core-time',
    });
  }
};
