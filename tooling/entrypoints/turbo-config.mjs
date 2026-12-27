import path from 'node:path';

import { PLATEJS_TEST_SHARDS } from '../scripts/platejs-test-shards.mjs';
import { entrypointDags, partitionSourceHashTask } from './entrypoint-dag.mjs';
import {
  cachedTsconfigChain,
  collectSourceTaskDependencies,
  compareStrings,
  effectInputs,
  getPackagePartitionSourceFiles,
  getPackageRuntimeTestFiles,
  packageRoot,
  partitionExternalTestOwnerGlobs,
  partitionSourceOwnerGlobs,
  rootInput,
  runnerInputs,
  sourceTestInputNegations,
} from './turbo-files.mjs';
import {
  reduceSourceTaskDependencies,
  runtimeTestTaskGraph,
  sharedTestHarnessInputs,
} from './turbo-test-graph.mjs';
import {
  createPackageContractsTsconfig,
  createPackageTestsTsconfig,
  createPartitionTsconfig,
  packageTsconfigs,
} from './turbo-tsconfigs.mjs';

// Strict env mode hides any variable a task does not declare, so a replay
// seed, a run count or the plitejs law switch would never reach the test.
const partitionTestEnv = (packageName) => [
  'BENCH_MEASURE',
  'CI',
  'FAST_CHECK_SEED',
  ...({
    '@platejs/playwright': ['PLATE_BROWSER_*', 'PLATE_CLIPBOARD_LOCK_PATH'],
    platejs: ['FILL_LAW_*', 'NODE_ENV', 'PLATE_*', 'PLITE_*', 'TZ'],
  }[packageName] ?? []),
];

const partitionTestPassThroughEnv = (packageName) =>
  packageName === '@platejs/playwright' ? ['PLATE_PW_SHARED_BROWSER_*'] : [];

const aggregateTaskInputs = () =>
  runnerInputs('tooling/scripts/run-entrypoint-package-task.mjs');
const TEST_HARNESS_TASK = 'source-hash:test-harness';
const TSCONFIG_HASH_TASK = 'source-hash:tsconfig';
const testInputsHashTask = (partitionName) =>
  `source-hash:test-inputs:${partitionName}`;
const testFilesHashTask = (partitionName) =>
  `source-hash:test-files:${partitionName}`;

const packageTaskInputs = (definition, partitionName) => [
  ...partitionSourceOwnerGlobs(definition, partitionName),
  ...partitionExternalTestOwnerGlobs(definition, partitionName),
];

const packageTsconfigInputs = (packageName) =>
  [
    ...new Set(
      cachedTsconfigChain(
        path.join(packageRoot(packageName), 'tsconfig.json')
      ).map(rootInput)
    ),
  ].sort(compareStrings);

const packageBuildInputs = (packageName) =>
  packageName === 'platejs'
    ? [
        'src/**',
        ...sourceTestInputNegations,
        'scripts/build-vnext.mjs',
        'scripts/build-initializers.mjs',
        'scripts/subpath-source-map.json',
        'tsconfig.json',
      ]
    : [
        'src/**',
        ...sourceTestInputNegations,
        '$TURBO_ROOT$/tooling/scripts/build-bun-package.mjs',
        '$TURBO_ROOT$/tooling/scripts/check-package-build-artifacts.mjs',
        '$TURBO_ROOT$/tooling/scripts/check-package-runtime-graph.mjs',
        'tsconfig.build.json',
        'build.mjs',
      ];

export const createPackageTurboConfig = (packageName) => {
  const definition = entrypointDags[packageName];
  const partitionNames = Object.keys(definition.taskPartitions).sort(
    compareStrings
  );
  const tasks = {
    build: {
      cache: true,
      dependsOn: ['^build'],
      env: ['CI'],
      inputs: packageBuildInputs(packageName),
      outputLogs: 'errors-only',
      outputs: ['dist/**'],
    },
  };
  const testTasks = [];
  const partitionTaskDependencies = new Map();
  const sharedTestInputs = sharedTestHarnessInputs(packageName);
  const sharedTestInputsSet = new Set(sharedTestInputs);
  const baseTsconfigInputs = packageTsconfigInputs(packageName);
  const baseTsconfigInputsSet = new Set(baseTsconfigInputs);

  tasks[TSCONFIG_HASH_TASK] = {
    cache: true,
    dependsOn: [],
    inputs: baseTsconfigInputs,
    outputLogs: 'errors-only',
    outputs: [],
  };

  for (const partitionName of partitionNames) {
    const sourceFiles = getPackagePartitionSourceFiles(
      packageName,
      partitionName
    );
    const runtimeTestFiles = getPackageRuntimeTestFiles(
      packageName,
      partitionName
    );
    const testTask = `test:partition:${partitionName}`;

    if (runtimeTestFiles.length > 0) {
      const testGraph = runtimeTestTaskGraph(
        packageName,
        partitionName,
        runtimeTestFiles,
        sharedTestInputsSet
      );
      const baseInputs = packageTaskInputs(definition, partitionName);
      // Turbo applies `!` negations across a task's entire `inputs` list, so
      // explicit cross-partition helpers and effect globs go in a
      // negation-free dependency task whenever `baseInputs` has exclusions.
      const testInputsTask =
        testGraph.inputs.length > 0 &&
        baseInputs.some((glob) => glob.startsWith('!'))
          ? testInputsHashTask(partitionName)
          : null;

      if (testInputsTask) {
        tasks[testInputsTask] = {
          cache: true,
          dependsOn: [],
          inputs: testGraph.inputs,
          outputLogs: 'errors-only',
          outputs: [],
        };
      }

      testTasks.push(testTask);
      tasks[testTask] = {
        cache: true,
        dependsOn: [
          ...reduceSourceTaskDependencies(packageName, testGraph.dependsOn),
          TEST_HARNESS_TASK,
          ...(testInputsTask ? [testInputsTask] : []),
        ].sort(compareStrings),
        inputs: testInputsTask
          ? baseInputs
          : [...baseInputs, ...testGraph.inputs],
        env: partitionTestEnv(packageName),
        ...(partitionTestPassThroughEnv(packageName).length > 0
          ? { passThroughEnv: partitionTestPassThroughEnv(packageName) }
          : {}),
        outputLogs: 'errors-only',
        outputs: [],
      };
    }
    const sourceTaskDependencies = collectSourceTaskDependencies(
      packageName,
      sourceFiles,
      { currentPartitionName: partitionName }
    );

    partitionTaskDependencies.set(partitionName, sourceTaskDependencies);
    tasks[partitionSourceHashTask(partitionName)] = {
      cache: true,
      dependsOn: [
        ...reduceSourceTaskDependencies(packageName, sourceTaskDependencies),
        TSCONFIG_HASH_TASK,
      ].sort(compareStrings),
      inputs: [
        ...partitionSourceOwnerGlobs(definition, partitionName),
        ...sourceTestInputNegations,
        ...[
          ...new Set([
            ...effectInputs(sourceFiles),
            ...sourceFiles.flatMap(cachedTsconfigChain).map(rootInput),
          ]),
        ]
          .filter((input) => !baseTsconfigInputsSet.has(input))
          .sort(compareStrings),
      ],
      outputLogs: 'errors-only',
      outputs: [],
    };
  }

  if (testTasks.length > 0) {
    tasks[TEST_HARNESS_TASK] = {
      cache: true,
      dependsOn: [],
      inputs: sharedTestInputs,
      outputLogs: 'errors-only',
      outputs: [],
    };
  }

  if (packageName === 'platejs') {
    for (const shard of PLATEJS_TEST_SHARDS) {
      if (!shard.shardTask) continue;
      const runnablePartitions = shard.partitions.filter(
        (partitionName) =>
          getPackageRuntimeTestFiles(packageName, partitionName).length > 0
      );
      if (runnablePartitions.length < 2) continue;
      const shardDependsOn = new Set();
      for (const partitionName of runnablePartitions) {
        const partTask = tasks[`test:partition:${partitionName}`];
        if (!partTask) continue;
        for (const dep of partTask.dependsOn ?? []) shardDependsOn.add(dep);
        const filesHashTask = testFilesHashTask(partitionName);
        if (!tasks[filesHashTask]) {
          tasks[filesHashTask] = {
            cache: true,
            dependsOn: [],
            inputs: partTask.inputs,
            outputLogs: 'errors-only',
            outputs: [],
          };
        }
        shardDependsOn.add(filesHashTask);
      }
      tasks[shard.shardTask] = {
        cache: true,
        dependsOn: [...shardDependsOn].sort(compareStrings),
        env: partitionTestEnv(packageName),
        inputs: [],
        outputLogs: 'errors-only',
        outputs: [],
      };
    }
  }

  tasks.test = {
    cache: true,
    dependsOn: testTasks,
    inputs: aggregateTaskInputs(),
    outputLogs: 'errors-only',
    outputs: [],
    passThroughEnv: [
      ...partitionTestEnv(packageName),
      ...partitionTestPassThroughEnv(packageName),
    ],
  };
  tasks.typecheck = {
    cache: false,
    dependsOn: [],
    outputLogs: 'errors-only',
    outputs: [],
  };

  const createTsconfig = {
    contracts: () => createPackageContractsTsconfig(packageName),
    partition: (partitionName) =>
      createPartitionTsconfig(
        packageName,
        partitionName,
        partitionTaskDependencies.get(partitionName)
      ),
    tests: () => createPackageTestsTsconfig(packageName),
  };

  return {
    config: {
      $schema: 'https://turbo.build/schema.json',
      extends: ['//'],
      tasks: Object.fromEntries(
        Object.entries(tasks).sort(([left], [right]) =>
          compareStrings(left, right)
        )
      ),
    },
    tsconfigs: Object.fromEntries(
      packageTsconfigs(packageName).map(({ file, kind, partitionName }) => [
        file,
        createTsconfig[kind](partitionName),
      ])
    ),
  };
};
