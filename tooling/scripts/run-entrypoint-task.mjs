#!/usr/bin/env node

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

import {
  TEST_TIMEOUT_MS,
  vitestSuiteOf,
  vitestSuites,
} from '../config/test-suites.mjs';
import { entrypointDags } from '../entrypoints/entrypoint-dag.mjs';
import {
  getPackageRuntimeTestFiles,
  repoRoot,
} from '../entrypoints/entrypoint-turbo.mjs';
import {
  BUN_SHARD_PRELOAD_PATH,
  planBunTestShards,
} from './bun-test-shard.mjs';
import { commonDir } from './check-steps.mjs';
import {
  createMockModuleDetector,
  storedGraph,
  usesMockModule,
} from './import-graph.mjs';
import { runTraced } from './load-trace.mjs';
import {
  partitionVitestShard,
  vitestShardFileWeight,
} from './platejs-test-shards.mjs';

const repoBun = path.join(repoRoot, 'node_modules/.bin/bun');
const bunBin = existsSync(repoBun) ? repoBun : 'bun';

// Bun gives a module its test globals when it transpiles it, and reuses a
// transpile a plain `bun` run cached for a file over 4 KB. Keeping a cache
// directory used only by `bun test` avoids plain-vs-test cache poisoning
// while preserving warm transpiles across test runs.
const bunTestTranspilerCacheDir = (() => {
  const explicit = process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  if (explicit !== undefined && explicit !== '') return explicit;
  const base =
    commonDir(repoRoot) ?? path.join(repoRoot, 'node_modules/.cache');
  const dir = path.join(base, 'plate-bun-test-transpiler');
  mkdirSync(dir, { recursive: true });
  return dir;
})();

const [command, packageName, partitionList = '', ...onlyFiles] =
  process.argv.slice(2);
const definition = entrypointDags[packageName];
const partitionNames = partitionList.split(',');

if (
  command !== 'test' ||
  !definition ||
  !partitionNames.every((name) => name in definition.taskPartitions)
) {
  console.error(
    'Usage: run-entrypoint-task.mjs test <package> <partition>[,<partition>...] [test files]'
  );
  process.exit(1);
}

const packageRoot = path.join(repoRoot, definition.packageRoot);
const relativePackageFiles = (files) =>
  files.map((filename) => path.relative(packageRoot, filename));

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

const runProcessAsync = (
  executable,
  args,
  cwd = packageRoot,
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

const runTests = async (
  runtimeTestFiles,
  partitionOf,
  traceEnv,
  graph = null
) => {
  const files = relativePackageFiles(runtimeTestFiles);

  if (files.length === 0) return 0;

  const junitDir = process.env.PLATE_TEST_JUNIT_DIR;
  const reports = [];
  // Bun names each file relative to its cwd, so reports.json pairs each
  // report with the cwd its batch ran in.
  const reporterArgs = (runner, cwd = packageRoot) => {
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

  const parsedCheckCores = Number(process.env.CHECK_CORES);
  const coreBudget =
    Number.isInteger(parsedCheckCores) && parsedCheckCores > 0
      ? Math.min(parsedCheckCores, availableParallelism())
      : null;

  const recordedTimes = (() => {
    const common = commonDir(repoRoot);
    if (!common) return {};
    try {
      return JSON.parse(
        readFileSync(path.join(common, 'plate-test-times.json'), 'utf-8')
      );
    } catch {
      return {};
    }
  })();

  const recordedBatchMs = (testFiles) =>
    testFiles.reduce(
      (sum, filename) =>
        sum + (recordedTimes[path.join(definition.packageRoot, filename)] ?? 0),
      0
    );

  const bunParallelWorkers = (
    fileCount,
    { batchMs = 0, isolated = false } = {}
  ) => {
    if (fileCount < (isolated ? 2 : 4)) return 1;

    const cpus = coreBudget ?? availableParallelism();
    // Turbo runs multiple partitions concurrently, so bound per-batch workers
    // tightly under Turbo to avoid CPU oversubscription and test timeouts, and
    // stay single-process on <= 4-core budgets except on large or heavy batches.
    const turboCap = isolated
      ? 2
      : fileCount >= 35 || batchMs >= 15_000
        ? 3
        : 2;
    let maxWorkers;
    if (!process.env.TURBO_HASH) {
      maxWorkers = Math.min(6, Math.floor(cpus / 2));
    } else if (coreBudget === null) {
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
      maxWorkers = Math.min(turboCap, Math.max(2, Math.floor(coreBudget / 2)));
    }

    if (maxWorkers <= 1) return 1;

    return isolated || batchMs >= 15_000
      ? Math.min(maxWorkers, fileCount)
      : Math.min(maxWorkers, Math.floor(fileCount / 2));
  };

  const parseShardSpec = (raw) => {
    if (!raw?.trim()) return null;
    const match = /^(\d+)\/(\d+)$/u.exec(raw.trim());
    if (!match) {
      throw new Error(
        `Invalid VITEST_SHARD: ${raw} (expected <index>/<total>)`
      );
    }
    const index = Number(match[1]);
    const total = Number(match[2]);
    if (index < 1 || total < 1 || index > total) {
      throw new Error(`Invalid VITEST_SHARD: ${raw}`);
    }
    return { index, total };
  };
  const vitestShard = parseShardSpec(process.env.VITEST_SHARD);

  const vitestParallelArgs = (suite) => {
    if (
      (!process.env.TURBO_HASH && !vitestShard) ||
      suite.browser ||
      suite.config !== 'vitest.config.mjs'
    ) {
      return [];
    }

    const workers =
      coreBudget !== null
        ? vitestShard && coreBudget >= 4
          ? Math.min(4, coreBudget - 1)
          : Math.max(1, Math.min(4, Math.floor(coreBudget / 2)))
        : Math.max(1, Math.min(6, Math.floor(availableParallelism() / 3)));

    return [`--maxWorkers=${workers}`];
  };

  const batches = [];
  const queueBatch = (
    configFile,
    executable,
    args,
    cwd = packageRoot,
    { env: extraEnv = null, estimatedMs = 0, slots = 1 } = {}
  ) => {
    const tracedEnv = traceEnv([executable, ...args].join(' '), configFile);
    batches.push({
      args,
      cwd,
      env: extraEnv ? { ...tracedEnv, ...extraEnv } : tracedEnv,
      estimatedMs,
      executable,
      slots,
    });
  };

  const shardPoolCapacity = () => {
    const cpus = availableParallelism();
    if (!process.env.TURBO_HASH) {
      return Math.max(4, Math.min(8, Math.floor(cpus / 2)));
    }
    if (coreBudget === null) {
      return Math.max(4, Math.min(8, Math.floor(cpus / 3)));
    }
    return Math.max(2, Math.min(8, coreBudget + (coreBudget >= 4 ? 2 : 0)));
  };

  const queueShardedBunFile = ({ absFile, file, recordedMs, shardCount }) => {
    const priorityMs = recordedMs + recordedMs / shardCount;
    for (let shardIndex = 0; shardIndex < shardCount; shardIndex += 1) {
      const shardEnv = {
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: bunTestTranspilerCacheDir,
        PLATE_BUN_TEST_SHARD: `${shardIndex}/${shardCount}`,
        PLATE_BUN_TEST_SHARD_FILE: absFile,
      };
      if (packageName === 'platejs') {
        queueBatch(
          path.join(repoRoot, 'bunfig.toml'),
          bunBin,
          [
            `--config=${path.join(repoRoot, 'bunfig.toml')}`,
            `--cwd=${repoRoot}`,
            'test',
            '--preload',
            BUN_SHARD_PRELOAD_PATH,
            `--timeout=${TEST_TIMEOUT_MS}`,
            ...reporterArgs('bun', repoRoot),
            `./${path.join(definition.packageRoot, file)}`,
          ],
          repoRoot,
          { env: shardEnv, estimatedMs: priorityMs, slots: 1 }
        );
      } else {
        queueBatch(
          path.join(packageRoot, 'bunfig.toml'),
          bunBin,
          [
            'test',
            '--preload',
            BUN_SHARD_PRELOAD_PATH,
            `--timeout=${TEST_TIMEOUT_MS}`,
            ...reporterArgs(),
            `--preload=${path.join(repoRoot, 'config/plite-source-test-setup.ts')}`,
            `./${file}`,
          ],
          packageRoot,
          { env: shardEnv, estimatedMs: priorityMs, slots: 1 }
        );
      }
    }
  };

  const queueBunTestBatch = (
    testFiles,
    { isolated = false, maxWorkersOverride = null } = {}
  ) => {
    const batchMs = recordedBatchMs(testFiles);
    const maxFileMs = testFiles.reduce(
      (max, filename) =>
        Math.max(
          max,
          recordedTimes[path.join(definition.packageRoot, filename)] ?? 0
        ),
      0
    );
    const baseWorkers = bunParallelWorkers(testFiles.length, {
      batchMs,
      isolated,
    });
    const workers =
      maxWorkersOverride === null
        ? baseWorkers
        : Math.max(1, Math.min(baseWorkers, maxWorkersOverride));
    const parallelArgs =
      workers > 1
        ? [
            `--parallel=${workers}`,
            '--parallel-delay=0',
            isolated ? '--isolate=modules' : '--no-isolate',
          ]
        : [];
    // Multi-file batches also pay per-file startup and tail latency from their
    // slowest unsharded file; scheduling them ahead of smaller single-file
    // shards avoids a late tail once single-slot shards drain.
    const batchMeta = {
      env: {
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: bunTestTranspilerCacheDir,
      },
      estimatedMs:
        Math.max(maxFileMs, batchMs / Math.max(1, workers)) +
        testFiles.length * 150,
      slots: Math.max(1, Math.min(workers, 3)),
    };

    if (packageName === 'platejs') {
      queueBatch(
        path.join(repoRoot, 'bunfig.toml'),
        bunBin,
        [
          `--config=${path.join(repoRoot, 'bunfig.toml')}`,
          `--cwd=${repoRoot}`,
          'test',
          ...parallelArgs,
          `--timeout=${TEST_TIMEOUT_MS}`,
          ...reporterArgs('bun', repoRoot),
          // Without `./`, bun treats each path as a substring filter and scans the whole repository for matching test files.
          ...testFiles.map(
            (filename) => `./${path.join(definition.packageRoot, filename)}`
          ),
        ],
        repoRoot,
        batchMeta
      );
      return;
    }

    // Bun reads bunfig.toml from its cwd.
    queueBatch(
      path.join(packageRoot, 'bunfig.toml'),
      bunBin,
      [
        'test',
        ...parallelArgs,
        `--timeout=${TEST_TIMEOUT_MS}`,
        ...reporterArgs(),
        `--preload=${path.join(repoRoot, 'config/plite-source-test-setup.ts')}`,
        ...testFiles.map((filename) => `./${filename}`),
      ],
      packageRoot,
      batchMeta
    );
  };

  // Schedule slowest files first (LPT) so large late-alphabet specs do not
  // create tail latency at the end of a `--parallel` Bun batch.
  const orderByWeight = (testFiles) =>
    [...testFiles].sort((left, right) => {
      const leftKey = path.join(definition.packageRoot, left);
      const rightKey = path.join(definition.packageRoot, right);
      const leftTime = recordedTimes[leftKey] ?? 0;
      const rightTime = recordedTimes[rightKey] ?? 0;

      if (leftTime !== rightTime) return rightTime - leftTime;

      const leftSize =
        statSync(path.join(packageRoot, left), { throwIfNoEntry: false })
          ?.size ?? 0;
      const rightSize =
        statSync(path.join(packageRoot, right), { throwIfNoEntry: false })
          ?.size ?? 0;

      return rightSize - leftSize || left.localeCompare(right);
    });

  const queueBunTests = (testFiles) => {
    if (testFiles.length <= 1) {
      for (const filename of testFiles) queueBunTestBatch([filename]);
      return;
    }
    const detectsMockModule = graph
      ? createMockModuleDetector(graph)
      : usesMockModule;
    const isolatedFiles = orderByWeight(
      testFiles.filter((filename) =>
        detectsMockModule(path.join(packageRoot, filename))
      )
    );
    const sharedFiles = orderByWeight(
      testFiles.filter((filename) => !isolatedFiles.includes(filename))
    );

    if (sharedFiles.length > 0) {
      const poolCapacity = shardPoolCapacity();
      const { sharded, unsharded } = planBunTestShards(sharedFiles, {
        maxShards: poolCapacity,
        recordedMsOf: (filename) =>
          recordedTimes[path.join(definition.packageRoot, filename)] ?? 0,
        resolveFile: (filename) => path.join(packageRoot, filename),
      });
      const totalShards = sharded.reduce(
        (sum, entry) => sum + entry.shardCount,
        0
      );
      for (const entry of sharded) queueShardedBunFile(entry);
      if (unsharded.length > 0) {
        const maxWorkersOverride =
          totalShards > 0 && poolCapacity > totalShards
            ? Math.max(1, poolCapacity - totalShards)
            : null;
        queueBunTestBatch(unsharded, { maxWorkersOverride });
      }
    }

    if (
      isolatedFiles.length > 1 &&
      bunParallelWorkers(isolatedFiles.length, { isolated: true }) > 1
    ) {
      queueBunTestBatch(isolatedFiles, { isolated: true });
    } else {
      // Bun module mocks outlive an individual test file in a shared process.
      for (const filename of isolatedFiles) queueBunTestBatch([filename]);
    }
  };

  const suiteOf = (filename) =>
    vitestSuiteOf(
      packageName,
      partitionOf.get(path.join(packageRoot, filename)),
      filename
    );
  const bunFiles = files.filter((filename) => !suiteOf(filename));
  if (bunFiles.length > 0) queueBunTests(bunFiles);

  for (const suite of vitestSuites[packageName] ?? []) {
    const matchedFiles = files
      .filter((filename) => suiteOf(filename) === suite)
      .sort((left, right) => left.localeCompare(right));
    const vitestFiles = vitestShard
      ? partitionVitestShard(
          matchedFiles,
          vitestShard.index,
          vitestShard.total,
          (filename) => vitestShardFileWeight(packageRoot, filename)
        )
      : matchedFiles;

    if (vitestFiles.length === 0) continue;

    queueBatch(path.join(packageRoot, suite.config), 'pnpm', [
      'exec',
      'vitest',
      'run',
      '--config',
      `./${suite.config}`,
      `--testTimeout=${TEST_TIMEOUT_MS}`,
      ...vitestParallelArgs(suite),
      ...reporterArgs('vitest'),
      ...suite.args,
      ...vitestFiles,
    ]);
  }

  const buffered = batches.length > 1;
  const capacity = shardPoolCapacity();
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

const runTestTask = async () => {
  const only = new Set(onlyFiles.map((file) => path.resolve(repoRoot, file)));
  const partitionOf = new Map(
    partitionNames.flatMap((name) =>
      getPackageRuntimeTestFiles(packageName, name)
        .filter((file) => only.size === 0 || only.has(file))
        .map((file) => [file, name])
    )
  );
  const filesOutsidePartitions = onlyFiles.filter(
    (file) => !partitionOf.has(path.resolve(repoRoot, file))
  );

  if (filesOutsidePartitions.length > 0) {
    for (const file of filesOutsidePartitions) {
      const fromRoot = path.relative(repoRoot, path.resolve(packageRoot, file));

      console.error(
        `No test file of ${packageName} ${partitionList} is at ${file}. Name each file from the repository root${existsSync(path.join(repoRoot, fromRoot)) ? `, such as ${fromRoot}` : ''}.`
      );
    }

    return 1;
  }

  const testFiles = [...partitionOf.keys()];
  const common = commonDir(repoRoot);
  const sharedGraph =
    common && testFiles.length > 1
      ? storedGraph(path.join(common, 'plate-imports'), repoRoot, {
          scope: 'load-trace',
        })
      : null;
  const run = (traceEnv) =>
    runTests(testFiles, partitionOf, traceEnv, sharedGraph);
  // Turbo only caches whole-partition runs without file filters or shards.
  const turboTaskId =
    onlyFiles.length === 0 &&
    partitionNames.length === 1 &&
    !process.env.VITEST_SHARD?.trim()
      ? `${packageName}#test:partition:${partitionNames[0]}`
      : null;

  try {
    return turboTaskId
      ? await runTraced(
          { graph: sharedGraph, taskId: turboTaskId, testFiles },
          run
        )
      : await run(() => process.env);
  } finally {
    sharedGraph?.save();
  }
};

process.exit(await runTestTask());
