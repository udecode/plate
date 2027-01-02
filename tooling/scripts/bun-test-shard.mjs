import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const BUN_INTRA_FILE_SHARD_MIN_MS = 8500;
export const BUN_INTRA_FILE_SHARD_TARGET_MS = 2000;
export const BUN_INTRA_FILE_SHARD_MIN_TESTS = 16;
export const BUN_INTRA_FILE_SHARD_FALLBACK_TESTS = 80;
export const BUN_INTRA_FILE_SHARD_MAX = 6;
export const BUN_SHARD_PRELOAD_PATH = path.resolve(
  import.meta.dirname,
  '../config/bun-test-shard-preload.mjs'
);

const UNSAFE_SHARD_PATTERNS = [
  /(?<!\.)\b(?:beforeAll|afterAll)\s*\(/u,
  /\b(?:describe|it|test)\.serial\b/u,
  /\b(?:describe|it|test)\.only\s*\(/u,
  /\b(?:mock\.module|vi\.mock|jest\.mock)\s*\(/u,
  /\b(?:it|test)(?:\.\w+)*\.each\s*`/u,
  /\b(?:const|let|var|function)\s+(?:it|test)\b/u,
];

const TEST_CALL_PATTERN =
  /(?<!\.)\b(?:it|test)(?:\.(?:concurrent|each|failing|if|skip|skipIf|todo))*\s*\(/gu;
const TEST_EACH_CALL_PATTERN =
  /(?<!\.)\b(?:it|test)(?:\.(?:concurrent|failing|if|skip|skipIf|todo))*\.each\s*\(/gu;

export function analyzeBunTestShardCandidate(absFile, recordedMs) {
  const hasRecordedTime = Number.isFinite(recordedMs) && recordedMs > 0;
  if (hasRecordedTime && recordedMs < BUN_INTRA_FILE_SHARD_MIN_MS) {
    return { eligible: false, testCalls: 0 };
  }

  let source;
  try {
    source = readFileSync(absFile, 'utf-8');
  } catch {
    return { eligible: false, testCalls: 0 };
  }

  if (UNSAFE_SHARD_PATTERNS.some((pattern) => pattern.test(source))) {
    return { eligible: false, testCalls: 0 };
  }

  const rawCalls = source.match(TEST_CALL_PATTERN)?.length ?? 0;
  const eachCalls = source.match(TEST_EACH_CALL_PATTERN)?.length ?? 0;
  const testCalls = rawCalls + eachCalls;
  const minTests = hasRecordedTime
    ? BUN_INTRA_FILE_SHARD_MIN_TESTS
    : BUN_INTRA_FILE_SHARD_FALLBACK_TESTS;
  return { eligible: testCalls >= minTests, testCalls };
}

export function canShardBunTestFile(absFile, recordedMs) {
  return analyzeBunTestShardCandidate(absFile, recordedMs).eligible;
}

export function computeBunFileShardCount(
  recordedMs,
  maxShards = BUN_INTRA_FILE_SHARD_MAX,
  testCalls = 0
) {
  if (maxShards < 2) return 1;
  const byTime =
    Number.isFinite(recordedMs) && recordedMs >= BUN_INTRA_FILE_SHARD_MIN_MS
      ? Math.ceil(recordedMs / BUN_INTRA_FILE_SHARD_TARGET_MS)
      : 0;
  const byCount =
    testCalls >= BUN_INTRA_FILE_SHARD_FALLBACK_TESTS
      ? Math.ceil(testCalls / 45)
      : 0;
  const desired = Math.max(2, byTime, byCount);
  return Math.min(maxShards, BUN_INTRA_FILE_SHARD_MAX, desired);
}

export function planBunTestShards(
  files,
  {
    maxShards = BUN_INTRA_FILE_SHARD_MAX,
    recordedMsOf,
    resolveFile = (file) => file,
  }
) {
  const sharded = [];
  const unsharded = [];

  if (maxShards < 2 || !existsSync(BUN_SHARD_PRELOAD_PATH)) {
    return { sharded, unsharded: [...files] };
  }

  for (const file of files) {
    const absFile = resolveFile(file);
    const recordedMs = recordedMsOf(file) ?? 0;
    const { eligible, testCalls } = analyzeBunTestShardCandidate(
      absFile,
      recordedMs
    );
    if (eligible) {
      sharded.push({
        absFile,
        file,
        recordedMs: recordedMs > 0 ? recordedMs : testCalls * 200,
        shardCount: computeBunFileShardCount(recordedMs, maxShards, testCalls),
      });
    } else {
      unsharded.push(file);
    }
  }

  // Keep total shards across multiple large files within the pool capacity so
  // one partition does not serialize waves of redundant Bun process startups.
  if (sharded.length > 1) {
    const budget = Math.max(sharded.length * 2, maxShards);
    let total = sharded.reduce((sum, entry) => sum + entry.shardCount, 0);
    while (total > budget) {
      let best = null;
      for (const entry of sharded) {
        if (entry.shardCount <= 2) continue;
        if (
          !best ||
          entry.recordedMs / entry.shardCount <
            best.recordedMs / best.shardCount
        ) {
          best = entry;
        }
      }
      if (!best) break;
      best.shardCount -= 1;
      total -= 1;
    }
  }

  return { sharded, unsharded };
}
