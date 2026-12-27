#!/usr/bin/env node

import { existsSync } from 'node:fs';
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
  buildBunCommandSpec,
  computeBunParallelWorkers,
  computeCoreBudget,
  computeShardPoolCapacity,
  computeVitestParallelArgs,
  createJunitReporterArgs,
  executeBatchesWithSlotPool,
  orderTestFilesByWeight,
  parseShardSpec,
  readRecordedTestTimes,
  resolveBunBin,
  resolveBunTestTranspilerCacheDir,
  resolveVitestCommand,
} from './entrypoint-task-runner.mjs';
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

const bunBin = resolveBunBin(repoRoot);
const bunTestTranspilerCacheDir = resolveBunTestTranspilerCacheDir(repoRoot);

const [command, packageName, partitionList = '', ...restArgs] =
  process.argv.slice(2);
let shardTaskName = null;
const onlyFiles = [];
for (const arg of restArgs) {
  if (arg.startsWith('--shard-task=')) {
    shardTaskName = arg.slice('--shard-task='.length) || null;
  } else {
    onlyFiles.push(arg);
  }
}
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

const runTests = async (
  runtimeTestFiles,
  partitionOf,
  traceEnv,
  graph = null
) => {
  const files = relativePackageFiles(runtimeTestFiles);
  if (files.length === 0) return 0;

  const reporterArgs = createJunitReporterArgs(
    process.env.PLATE_TEST_JUNIT_DIR,
    packageRoot
  );
  const coreBudget = computeCoreBudget();
  const recordedTimes = readRecordedTestTimes(repoRoot);
  const vitestShard = parseShardSpec(process.env.VITEST_SHARD);
  const poolCapacity = computeShardPoolCapacity({ coreBudget });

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

  const queueShardedBunFile = ({ absFile, file, recordedMs, shardCount }) => {
    const priorityMs = Math.round(recordedMs / shardCount);
    for (let shardIndex = 0; shardIndex < shardCount; shardIndex += 1) {
      const shardEnv = {
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: bunTestTranspilerCacheDir,
        PLATE_BUN_TEST_SHARD: `${shardIndex}/${shardCount}`,
        PLATE_BUN_TEST_SHARD_FILE: absFile,
      };
      const spec = buildBunCommandSpec({
        extraArgs: ['--preload', BUN_SHARD_PRELOAD_PATH],
        packageName,
        packageRoot,
        packageRootRel: definition.packageRoot,
        repoRoot,
        reporterArgs,
        testFiles: [file],
        timeoutMs: TEST_TIMEOUT_MS,
      });
      queueBatch(spec.configFile, bunBin, spec.args, spec.cwd, {
        env: shardEnv,
        estimatedMs: priorityMs,
        slots: 1,
      });
    }
  };

  const queueBunTestBatch = (
    testFiles,
    { isolated = false, maxWorkersOverride = null } = {}
  ) => {
    const batchMs = testFiles.reduce((sum, filename) => {
      const recorded =
        recordedTimes[path.join(definition.packageRoot, filename)];
      if (Number.isFinite(recorded) && recorded > 0) return sum + recorded;
      return sum + 1000;
    }, 0);
    const maxFileMs = testFiles.reduce((max, filename) => {
      const recorded =
        recordedTimes[path.join(definition.packageRoot, filename)];
      return Math.max(
        max,
        Number.isFinite(recorded) && recorded > 0 ? recorded : 1000
      );
    }, 0);
    const baseWorkers = computeBunParallelWorkers(testFiles.length, {
      batchMs,
      coreBudget,
      isolated,
      singleTask: Boolean(shardTaskName),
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
      slots: Math.max(1, Math.min(workers, 4)),
    };
    const spec = buildBunCommandSpec({
      extraArgs: parallelArgs,
      packageName,
      packageRoot,
      packageRootRel: definition.packageRoot,
      repoRoot,
      reporterArgs,
      testFiles,
      timeoutMs: TEST_TIMEOUT_MS,
    });
    queueBatch(spec.configFile, bunBin, spec.args, spec.cwd, batchMeta);
  };

  const orderByWeight = (testFiles) =>
    orderTestFilesByWeight(testFiles, {
      packageRoot,
      packageRootRel: definition.packageRoot,
      recordedTimes,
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
      const shardPoolBudget =
        sharedFiles.length > 3 ? Math.max(2, poolCapacity - 2) : poolCapacity;
      const { sharded, unsharded } = planBunTestShards(sharedFiles, {
        maxShards: shardPoolBudget,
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
      computeBunParallelWorkers(isolatedFiles.length, {
        coreBudget,
        isolated: true,
      }) > 1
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

    const vitestCommand = resolveVitestCommand(packageRoot, repoRoot, [
      'run',
      '--config',
      `./${suite.config}`,
      `--testTimeout=${TEST_TIMEOUT_MS}`,
      ...computeVitestParallelArgs(suite, { coreBudget, vitestShard }),
      ...reporterArgs('vitest'),
      ...suite.args,
      ...vitestFiles,
    ]);
    queueBatch(
      path.join(packageRoot, suite.config),
      vitestCommand.executable,
      vitestCommand.args
    );
  }

  return executeBatchesWithSlotPool(batches, poolCapacity);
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
  // Turbo only caches whole-partition or whole-shard runs without file filters or shards.
  const turboTaskId =
    onlyFiles.length === 0 && !process.env.VITEST_SHARD?.trim()
      ? shardTaskName
        ? `${packageName}#${shardTaskName}`
        : partitionNames.length === 1
          ? `${packageName}#test:partition:${partitionNames[0]}`
          : null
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
