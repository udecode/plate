import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';

import { commonDir } from './check-steps.mjs';

export const resolveBunBin = (repoRoot) => {
  const repoBun = path.join(repoRoot, 'node_modules/.bin/bun');
  return existsSync(repoBun) ? repoBun : 'bun';
};

export const resolveVitestCommand = (packageRoot, repoRoot, args) => {
  for (const dir of [packageRoot, repoRoot]) {
    const bin = path.join(dir, 'node_modules/.bin/vitest');
    if (existsSync(bin)) return { args, executable: bin };
  }
  return { args: ['exec', 'vitest', ...args], executable: 'pnpm' };
};

// Bun gives a module its test globals when it transpiles it, and reuses a
// transpile a plain `bun` run cached for a file over 4 KB. Keeping a cache
// directory used only by `bun test` avoids plain-vs-test cache poisoning
// while preserving warm transpiles across test runs.
export const resolveBunTestTranspilerCacheDir = (repoRoot) => {
  const explicit = process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  if (explicit !== undefined && explicit !== '') return explicit;
  const base =
    commonDir(repoRoot) ?? path.join(repoRoot, 'node_modules/.cache');
  const dir = path.join(base, 'plate-bun-test-transpiler');
  mkdirSync(dir, { recursive: true });
  return dir;
};

// Bun names each file relative to its cwd, so reports.json pairs each
// report with the cwd its batch ran in.
export const createJunitReporterArgs = (junitDir, defaultCwd) => {
  const reports = [];
  return (runner, cwd = defaultCwd) => {
    if (!junitDir) return [];
    const outfile = path.join(junitDir, `batch-${reports.length + 1}.xml`);
    reports.push({ cwd, path: outfile });
    writeFileSync(path.join(junitDir, 'reports.json'), JSON.stringify(reports));
    return runner === 'vitest'
      ? [
          '--reporter=default',
          '--reporter=junit',
          `--outputFile.junit=${outfile}`,
        ]
      : ['--reporter=junit', `--reporter-outfile=${outfile}`];
  };
};

const writeStream = (stream, chunks) =>
  chunks.length === 0
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
        stream.write(Buffer.concat(chunks), (error) => {
          if (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          } else {
            resolve();
          }
        });
      });

let flushQueue = Promise.resolve();

const flushBufferedOutput = (stdout, stderr) => {
  const flush = flushQueue.then(async () => {
    await writeStream(process.stdout, stdout);
    await writeStream(process.stderr, stderr);
  });

  flushQueue = flush.catch(() => {});

  return flush;
};

export const runProcessAsync = (
  executable,
  args,
  cwd,
  env = process.env,
  { buffered = false } = {}
) =>
  new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      stdio: buffered ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    });
    const stdout = [];
    const stderr = [];

    if (buffered) {
      child.stdout.on('data', (chunk) => stdout.push(chunk));
      child.stderr.on('data', (chunk) => stderr.push(chunk));
    }

    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === null && signal) {
        const message = `${executable} terminated by signal ${signal}\n`;

        if (buffered) stderr.push(Buffer.from(message));
        else process.stderr.write(message);
      }

      if (!buffered) {
        resolve(code ?? 1);
        return;
      }

      flushBufferedOutput(stdout, stderr).then(
        () => resolve(code ?? 1),
        reject
      );
    });
  });

export const readRecordedTestTimes = (repoRoot) => {
  const common = commonDir(repoRoot);
  if (!common) return {};
  try {
    return JSON.parse(
      readFileSync(path.join(common, 'plate-test-times.json'), 'utf-8')
    );
  } catch {
    return {};
  }
};

export const computeCoreBudget = (env = process.env) => {
  const parsedCheckCores = Number(env.CHECK_CORES);
  return Number.isInteger(parsedCheckCores) && parsedCheckCores > 0
    ? Math.min(parsedCheckCores, availableParallelism())
    : null;
};

export const computeBunParallelWorkers = (
  fileCount,
  {
    batchMs = 0,
    coreBudget,
    env = process.env,
    isolated = false,
    singleTask = false,
  } = {}
) => {
  if (fileCount < (isolated ? 2 : 4)) return 1;

  const cpus = coreBudget ?? availableParallelism();
  // Turbo runs multiple partitions concurrently, so bound per-batch workers
  // tightly under Turbo to avoid CPU oversubscription and test timeouts, and
  // stay single-process on <= 4-core budgets except on large, heavy, or
  // single-task shard batches.
  const turboCap = isolated
    ? 2
    : coreBudget != null &&
        coreBudget >= 6 &&
        (fileCount >= 35 || batchMs >= 15_000)
      ? 4
      : fileCount >= 35 || batchMs >= 15_000
        ? 3
        : 2;
  let maxWorkers;
  if (!env.TURBO_HASH) {
    maxWorkers = Math.min(6, Math.floor(cpus / 2));
  } else if (singleTask && !isolated) {
    maxWorkers =
      coreBudget != null
        ? Math.max(1, Math.min(coreBudget, 6))
        : Math.min(4, Math.max(2, Math.floor(cpus / 3)));
  } else if (coreBudget == null) {
    maxWorkers = Math.min(turboCap, Math.floor(cpus / 6));
  } else if (coreBudget <= 4) {
    if (
      !isolated &&
      coreBudget >= 4 &&
      (fileCount >= 40 || batchMs >= 100_000)
    ) {
      maxWorkers = 3;
    } else {
      maxWorkers =
        !isolated && coreBudget >= 2 && (fileCount >= 35 || batchMs >= 40_000)
          ? 2
          : 1;
    }
  } else {
    maxWorkers = Math.min(
      turboCap,
      Math.max(2, Math.floor((coreBudget * 2) / 3))
    );
  }

  if (maxWorkers <= 1) return 1;

  return isolated || batchMs >= 15_000
    ? Math.min(maxWorkers, fileCount)
    : Math.min(maxWorkers, Math.floor(fileCount / 2));
};

export const parseShardSpec = (raw) => {
  if (!raw?.trim()) return null;
  const match = /^(\d+)\/(\d+)$/u.exec(raw.trim());
  if (!match) {
    throw new Error(`Invalid VITEST_SHARD: ${raw} (expected <index>/<total>)`);
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (index < 1 || total < 1 || index > total) {
    throw new Error(`Invalid VITEST_SHARD: ${raw}`);
  }
  return { index, total };
};

export const computeVitestParallelArgs = (
  suite,
  { coreBudget, env = process.env, vitestShard } = {}
) => {
  if (
    (!env.TURBO_HASH && !vitestShard) ||
    suite.browser ||
    suite.config !== 'vitest.config.mjs'
  ) {
    return [];
  }

  const workers =
    coreBudget != null
      ? vitestShard && coreBudget >= 4
        ? Math.min(4, coreBudget - 1)
        : Math.max(1, Math.min(4, Math.floor(coreBudget / 2)))
      : Math.max(1, Math.min(6, Math.floor(availableParallelism() / 3)));

  return [`--maxWorkers=${workers}`];
};

export const computeShardPoolCapacity = ({
  coreBudget,
  env = process.env,
} = {}) => {
  const cpus = availableParallelism();
  if (!env.TURBO_HASH) {
    return Math.max(4, Math.min(8, Math.floor(cpus / 2)));
  }
  if (coreBudget == null) {
    return Math.max(4, Math.min(8, Math.floor(cpus / 3)));
  }
  return Math.max(2, Math.min(8, coreBudget + (coreBudget >= 4 ? 2 : 0)));
};

export const buildBunCommandSpec = ({
  extraArgs,
  packageName,
  packageRoot,
  packageRootRel,
  repoRoot,
  reporterArgs,
  testFiles,
  timeoutMs,
}) => {
  if (packageName === 'platejs') {
    return {
      args: [
        `--config=${path.join(repoRoot, 'bunfig.toml')}`,
        `--cwd=${repoRoot}`,
        'test',
        ...extraArgs,
        `--timeout=${timeoutMs}`,
        ...reporterArgs('bun', repoRoot),
        // Without `./`, bun treats each path as a substring filter and scans the whole repository for matching test files.
        ...testFiles.map(
          (filename) => `./${path.join(packageRootRel, filename)}`
        ),
      ],
      configFile: path.join(repoRoot, 'bunfig.toml'),
      cwd: repoRoot,
    };
  }

  // Bun reads bunfig.toml from its cwd.
  return {
    args: [
      'test',
      ...extraArgs,
      `--timeout=${timeoutMs}`,
      ...reporterArgs(),
      `--preload=${path.join(repoRoot, 'config/plite-source-test-setup.ts')}`,
      ...testFiles.map((filename) => `./${filename}`),
    ],
    configFile: path.join(packageRoot, 'bunfig.toml'),
    cwd: packageRoot,
  };
};

// Schedule slowest files first (LPT) so large late-alphabet specs do not
// create tail latency at the end of a `--parallel` Bun batch. Unrecorded files
// fall back to a byte-size estimate so new large specs never sort behind 1ms
// recorded files.
export const orderTestFilesByWeight = (
  testFiles,
  { packageRoot, packageRootRel, recordedTimes }
) => {
  const weightOf = (filename) => {
    const recorded = recordedTimes[path.join(packageRootRel, filename)];
    if (Number.isFinite(recorded) && recorded > 0) return recorded;
    const size =
      statSync(path.join(packageRoot, filename), { throwIfNoEntry: false })
        ?.size ?? 0;
    return Math.max(1, Math.round(size / 25));
  };

  return [...testFiles].sort((left, right) => {
    const diff = weightOf(right) - weightOf(left);
    return diff !== 0 ? diff : left.localeCompare(right);
  });
};

export const executeBatchesWithSlotPool = async (batches, capacity) => {
  const buffered = batches.length > 1;
  const pending = [...batches].sort(
    (left, right) => right.estimatedMs - left.estimatedMs
  );
  let activeSlots = 0;
  let firstFailure = 0;

  await new Promise((resolveAll, rejectAll) => {
    let inFlight = 0;
    let settled = false;

    const launchNext = () => {
      if (settled) return;
      if (pending.length === 0 && inFlight === 0) {
        settled = true;
        resolveAll();
        return;
      }

      while (pending.length > 0) {
        const nextIndex = pending.findIndex(
          (batch) => inFlight === 0 || activeSlots + batch.slots <= capacity
        );
        if (nextIndex === -1) break;
        const [batch] = pending.splice(nextIndex, 1);
        activeSlots += batch.slots;
        inFlight += 1;

        runProcessAsync(batch.executable, batch.args, batch.cwd, batch.env, {
          buffered,
        }).then(
          (status) => {
            activeSlots -= batch.slots;
            inFlight -= 1;
            if (status !== 0 && firstFailure === 0) firstFailure = status;
            launchNext();
          },
          (error) => {
            if (!settled) {
              settled = true;
              rejectAll(
                error instanceof Error ? error : new Error(String(error))
              );
            }
          }
        );
      }
    };

    launchNext();
  });

  return firstFailure;
};
