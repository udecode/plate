import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const INTRA_FILE_SHARD_MIN_MS = 12_000;
export const UNSATURATED_SHARD_MIN_MS = 5000;
export const INTRA_FILE_SHARD_COUNT = 4;
export const INTRA_FILE_SHARD_MIN_TESTS_PER_SHARD = 4;
export const MAX_BATCH_FILE_MS = 6000;
export const MAX_BATCH_MS = 10_000;

const NODE_TEST_IMPORT_RE = /from ['"]node:test['"]/u;
const UNSHARDABLE_NODE_TEST_HOOKS_RE =
  /(?<!\.)\b(?:before|after|beforeEach|afterEach|describe|suite)\s*\(/u;
const TOP_LEVEL_NODE_TEST_CALL_RE = /^test\s*\(/gmu;
const PROCESS_SIGNAL_RE = /\b(?:process\.kill|SIGINT|SIGTERM)\b/u;
const UNSAFE_BATCH_RE =
  /\b(?:process\.(?:kill|chdir|exit)|SIGINT|SIGTERM|mock\.module|globalThis\.)|(?:\bprocess\.env(?:\.[A-Za-z0-9_$]+|\[[^\]]+\])\s*=|\bdelete\s+process\.env\b)/u;
const CHECK_MODULE_IMPORT_RE = /['"]\.\/check(?:\.mjs|\/)/u;

export const canDisableNodeIsolation = (source) =>
  !PROCESS_SIGNAL_RE.test(source);

export const canBatchNodeTest = (source) =>
  NODE_TEST_IMPORT_RE.test(source) &&
  !UNSHARDABLE_NODE_TEST_HOOKS_RE.test(source) &&
  !UNSAFE_BATCH_RE.test(source);

const packBatches = (entries, maxPerBatch, maxBatchMs = MAX_BATCH_MS) => {
  if (entries.length === 0) return [];
  const sorted = [...entries].sort(
    (left, right) =>
      right.recordedMs - left.recordedMs || left.file.localeCompare(right.file)
  );
  const bins = [];
  for (const entry of sorted) {
    let target = null;
    for (const bin of bins) {
      if (
        bin.files.length < maxPerBatch &&
        bin.estimatedMs + entry.recordedMs <= maxBatchMs &&
        (!target || bin.estimatedMs < target.estimatedMs)
      ) {
        target = bin;
      }
    }
    if (!target) {
      target = { estimatedMs: 0, files: [] };
      bins.push(target);
    }
    target.files.push(entry.file);
    target.estimatedMs += entry.recordedMs;
  }
  return bins.map((bin) => ({
    estimatedMs: bin.estimatedMs,
    file: bin.files[0],
    files: bin.files,
    isolationNone: true,
    shardCount: 1,
    shardIndex: 0,
    slots: 1,
  }));
};

export const appendGitTestEnv = (env) => {
  const next = { ...env };
  const entries = [
    ['commit.gpgsign', 'false'],
    ['core.fsync', 'none'],
    ['gc.auto', '0'],
  ];
  let count = Number(next.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isInteger(count) || count < 0) count = 0;
  for (const [key, value] of entries) {
    next[`GIT_CONFIG_KEY_${count}`] = key;
    next[`GIT_CONFIG_VALUE_${count}`] = value;
    count += 1;
  }
  next.GIT_CONFIG_COUNT = String(count);
  return next;
};

export const selectIntraFileShardCount = ({
  budget,
  maxShards = INTRA_FILE_SHARD_COUNT,
  minMs = INTRA_FILE_SHARD_MIN_MS,
  minTestsPerShard = INTRA_FILE_SHARD_MIN_TESTS_PER_SHARD,
  recordedMs = 0,
  source,
}) => {
  if (budget < 2 || maxShards < 2 || recordedMs < minMs) {
    return 1;
  }
  if (!NODE_TEST_IMPORT_RE.test(source)) return 1;
  if (UNSHARDABLE_NODE_TEST_HOOKS_RE.test(source)) return 1;
  const topLevelCalls = source.match(TOP_LEVEL_NODE_TEST_CALL_RE)?.length ?? 0;
  if (topLevelCalls < minTestsPerShard * 2) return 1;

  const byTime = Math.max(2, Math.ceil(recordedMs / INTRA_FILE_SHARD_MIN_MS));
  const byTests = Math.floor(topLevelCalls / minTestsPerShard);
  return Math.min(maxShards, INTRA_FILE_SHARD_COUNT, budget, byTime, byTests);
};

export const planSlowNodeJobs = ({
  budget,
  files,
  readSource = (file) => {
    try {
      return readFileSync(resolve(file), 'utf-8');
    } catch {
      return '';
    }
  },
  recordedTimes = {},
}) => {
  // Saturated pools with many files already keep all workers busy, so cap
  // intra-file sharding on medium files while still splitting true tail giants,
  // and co-locate pure single-file tests to share cold V8 + module graph init.
  const saturated = files.length > budget * 3;
  const jobs = [];
  const checkBatch = [];
  const generalBatch = [];
  for (const file of files) {
    const recordedMs = recordedTimes[file] ?? 0;
    const source = readSource(file);
    const maxShards =
      saturated && recordedMs < 40_000 ? 2 : INTRA_FILE_SHARD_COUNT;
    const shardCount = selectIntraFileShardCount({
      budget,
      maxShards,
      minMs: saturated ? INTRA_FILE_SHARD_MIN_MS : UNSATURATED_SHARD_MIN_MS,
      minTestsPerShard: saturated ? INTRA_FILE_SHARD_MIN_TESTS_PER_SHARD : 3,
      recordedMs,
      source,
    });
    const isolationNone = canDisableNodeIsolation(source);
    if (
      saturated &&
      shardCount === 1 &&
      recordedMs < MAX_BATCH_FILE_MS &&
      canBatchNodeTest(source)
    ) {
      const target = CHECK_MODULE_IMPORT_RE.test(source)
        ? checkBatch
        : generalBatch;
      target.push({ file, recordedMs });
      continue;
    }
    const shardMs = recordedMs / shardCount;
    for (let shardIndex = 0; shardIndex < shardCount; shardIndex += 1) {
      jobs.push({
        estimatedMs: shardMs,
        file,
        files: [file],
        isolationNone,
        shardCount,
        shardIndex,
        slots: 1,
      });
    }
  }
  jobs.push(...packBatches(checkBatch, 4), ...packBatches(generalBatch, 3));
  return jobs.sort(
    (left, right) =>
      right.estimatedMs - left.estimatedMs ||
      left.file.localeCompare(right.file) ||
      left.shardIndex - right.shardIndex
  );
};
