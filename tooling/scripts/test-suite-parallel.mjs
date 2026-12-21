export const SHARED_PARALLEL_MIN_FILES = 8;
export const SHARED_PARALLEL_MIN_MS = 6000;
export const SHARED_WORKERS_MAX = 4;
export const SHARED_SLOW_WORKERS_MAX = 6;

export function selectSharedBatchParallelArgs({
  bailEnabled = false,
  budget,
  estimatedMs = 0,
  fileCount,
  lane = null,
  shouldWatch = false,
}) {
  if (shouldWatch || bailEnabled || budget < 2 || fileCount < 2) {
    return [];
  }

  const meetsThreshold =
    fileCount >= SHARED_PARALLEL_MIN_FILES ||
    lane === 'slow' ||
    estimatedMs >= SHARED_PARALLEL_MIN_MS;
  if (!meetsThreshold) {
    return [];
  }

  const workerCap =
    lane === 'slow' ? SHARED_SLOW_WORKERS_MAX : SHARED_WORKERS_MAX;
  const workers = Math.min(fileCount, Math.min(workerCap, budget));
  if (workers < 2) return [];

  return [`--parallel=${workers}`, '--no-isolate', '--parallel-delay=0'];
}
