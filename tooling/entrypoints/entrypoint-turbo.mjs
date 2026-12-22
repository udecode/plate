import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { vitestSuiteOf, vitestSuites } from '../config/test-suites.mjs';
import { isTypecheckedSource } from '../scripts/import-graph.mjs';
import { entrypointDags, partitionSourceHashTask } from './entrypoint-dag.mjs';
import {
  cachedTsconfigChain,
  classifyPackageFile,
  collectSourceTaskDependencies,
  compareStrings,
  declaredEffects,
  effectInputs,
  entrypointPackageNames,
  getPackagePartitionSourceFiles,
  getPackageRuntimeTestFiles,
  getPackageSourceFiles,
  getTypecheckedExternalTestFiles,
  packageRelativePath,
  packageRoot,
  packageTestFiles,
  partitionExternalTestOwnerGlobs,
  partitionOwnsFile,
  partitionSourceOwnerGlobs,
  repoRoot,
  rootInput,
  runnerInputs,
  saveEntrypointImportGraph,
  sourceTaskFor,
  sourceTestInputNegations,
  taskImportClosure,
  testPreloadFiles,
} from './turbo-files.mjs';
import {
  createPackageContractsTsconfig,
  createPackageTestsTsconfig,
  createPartitionTsconfig,
  getEntrypointTypecheckProjects,
  packageTsconfigs,
  testsTsconfigDrift,
} from './turbo-tsconfigs.mjs';

export {
  classifyPackageFile,
  entrypointPackageNames,
  getEntrypointTypecheckProjects,
  getPackagePartitionSourceFiles,
  getPackageRuntimeTestFiles,
  getPackageSourceFiles,
  getTypecheckedExternalTestFiles,
  packageTestFiles,
  repoRoot,
  saveEntrypointImportGraph,
  testPreloadFiles,
  testsTsconfigDrift,
};

// Bun and Vitest read their config files without importing them, so the
// load trace cannot report them.
// Top-level files only: Playwright writes its results under tooling/config,
// and incremental typechecks write gitignored *.tsbuildinfo caches beside tsconfigs.
const runtimeTestHarnessInputs = () => [
  ...runnerInputs('tooling/scripts/run-entrypoint-task.mjs'),
  '$TURBO_ROOT$/bunfig.toml',
  '$TURBO_ROOT$/config/*',
  '!$TURBO_ROOT$/config/*.tsbuildinfo',
  '$TURBO_ROOT$/tooling/config/*',
  '!$TURBO_ROOT$/tooling/config/*.tsbuildinfo',
  'bunfig.toml',
  'vitest.config.*',
];

// Strict env mode hides any variable a task does not declare, so a replay
// seed, a run count or the plitejs law switch would never reach the test.
const partitionTestEnv = (packageName) => [
  'BENCH_MEASURE',
  'CI',
  'FAST_CHECK_SEED',
  ...({
    '@platejs/test': ['PLATE_CLIPBOARD_LOCK_PATH'],
    platejs: ['FILL_LAW_*', 'NODE_ENV', 'PLATE_*', 'PLITE_*', 'TZ'],
  }[packageName] ?? []),
];

const aggregateTaskInputs = () =>
  runnerInputs('tooling/scripts/run-entrypoint-package-task.mjs');
const TEST_HARNESS_TASK = 'source-hash:test-harness';
const TSCONFIG_HASH_TASK = 'source-hash:tsconfig';
const testInputsHashTask = (partitionName) =>
  `source-hash:test-inputs:${partitionName}`;

const managedScriptPattern = /^(?:lint|test)(?::partition:|$)|^typecheck$/u;
const managedCommandPattern =
  /run-entrypoint-(?:package-)?task\.mjs|tooling\/scripts\/typecheck\.mjs/u;

export const createManagedPackageScripts = (packageName) => {
  const definition = entrypointDags[packageName];
  const scripts = {
    lint: 'node ../../tooling/scripts/plate-pkg.cjs p:lint',
    test: `node ../../tooling/scripts/run-entrypoint-package-task.mjs ${packageName} test`,
    typecheck: `node ../../tooling/scripts/typecheck.mjs ${packageName}`,
  };

  for (const partitionName of Object.keys(definition.taskPartitions).sort(
    compareStrings
  )) {
    if (getPackageRuntimeTestFiles(packageName, partitionName).length > 0) {
      scripts[`test:partition:${partitionName}`] =
        `node ../../tooling/scripts/run-entrypoint-task.mjs test ${packageName} ${partitionName}`;
    }
  }

  return Object.fromEntries(
    Object.entries(scripts).sort(([left], [right]) =>
      compareStrings(left, right)
    )
  );
};

export const withManagedPackageScripts = (packageName, manifest) => {
  const scripts = Object.fromEntries(
    Object.entries(manifest.scripts ?? {}).filter(
      ([scriptName, command]) =>
        !managedScriptPattern.test(scriptName) &&
        !managedCommandPattern.test(command)
    )
  );

  return {
    ...manifest,
    scripts: Object.fromEntries(
      Object.entries({
        ...scripts,
        ...createManagedPackageScripts(packageName),
      }).sort(([left], [right]) => compareStrings(left, right))
    ),
  };
};

const packageTaskInputs = (definition, partitionName) => [
  ...partitionSourceOwnerGlobs(definition, partitionName),
  ...partitionExternalTestOwnerGlobs(definition, partitionName),
];

const runtimeTestClosure = (packageName, partitionName, roots) => {
  const files = taskImportClosure(packageName, roots, partitionName);
  const children = files
    .filter((filename) => !isTypecheckedSource(filename))
    .flatMap((filename) => declaredEffects(filename).runs ?? [])
    .map((runs) => path.join(repoRoot, runs))
    .filter((filename) => !files.includes(filename));

  return children.length === 0
    ? files
    : runtimeTestClosure(packageName, partitionName, [...files, ...children]);
};

// Vitest loads its config's setup files by path, so the walk starts from the
// config and its test-module-effects.mjs entry.
const vitestConfigFiles = (packageName, partitionName, runtimeTestFiles) =>
  (vitestSuites[packageName] ?? [])
    .filter((suite) =>
      runtimeTestFiles.some(
        (filename) =>
          vitestSuiteOf(
            packageName,
            partitionName,
            packageRelativePath(packageName, filename)
          ) === suite
      )
    )
    .map((suite) => path.join(packageRoot(packageName), suite.config));

const runtimeTestTaskGraph = (
  packageName,
  partitionName,
  runtimeTestFiles,
  sharedInputsSet
) => {
  const loadedFiles = runtimeTestClosure(packageName, partitionName, [
    ...runtimeTestFiles,
    ...testPreloadFiles,
    ...vitestConfigFiles(packageName, partitionName, runtimeTestFiles),
  ]);
  const testSideFiles = loadedFiles.filter(
    (filename) => !isTypecheckedSource(filename)
  );

  return {
    dependsOn: [
      ...new Set(
        [...loadedFiles.filter(isTypecheckedSource), ...runtimeTestFiles].map(
          (filename) => sourceTaskFor(filename, packageName)
        )
      ),
    ].sort(compareStrings),
    inputs: [
      ...new Set([
        ...testSideFiles.flatMap((filename) => {
          const relativePath = packageRelativePath(packageName, filename);

          if (relativePath.startsWith('../')) return [rootInput(filename)];

          return partitionOwnsFile(packageName, partitionName, filename)
            ? []
            : [relativePath];
        }),
        ...effectInputs(testSideFiles),
        ...loadedFiles.flatMap(cachedTsconfigChain).map(rootInput),
      ]),
    ]
      .filter((input) => !sharedInputsSet.has(input))
      .sort(compareStrings),
  };
};

const sharedTestHarnessInputs = (packageName) => {
  const preloadLoaded = runtimeTestClosure(
    packageName,
    undefined,
    testPreloadFiles
  );
  const preloadTestSide = preloadLoaded.filter(
    (filename) => !isTypecheckedSource(filename)
  );

  return [
    ...new Set([
      ...runtimeTestHarnessInputs(),
      ...preloadTestSide.flatMap((filename) => {
        const relativePath = packageRelativePath(packageName, filename);

        return relativePath.startsWith('../') ? [rootInput(filename)] : [];
      }),
      ...effectInputs(preloadTestSide),
      ...preloadLoaded.flatMap(cachedTsconfigChain).map(rootInput),
    ]),
  ].sort(compareStrings);
};

const packageTsconfigInputs = (packageName) =>
  [
    ...new Set(
      cachedTsconfigChain(
        path.join(packageRoot(packageName), 'tsconfig.json')
      ).map(rootInput)
    ),
  ].sort(compareStrings);

const canonicalTaskId = (packageName, taskRef) =>
  taskRef.includes('#') ? taskRef : `${packageName}#${taskRef}`;

let cachedSourcePartitionReachability = null;

const getSourcePartitionReachability = () => {
  if (cachedSourcePartitionReachability) {
    return cachedSourcePartitionReachability;
  }

  const directGraph = new Map();

  for (const pkgName of Object.keys(entrypointDags)) {
    for (const partName of Object.keys(
      entrypointDags[pkgName].taskPartitions
    )) {
      const id = `${pkgName}#${partitionSourceHashTask(partName)}`;
      const deps = collectSourceTaskDependencies(
        pkgName,
        getPackagePartitionSourceFiles(pkgName, partName),
        { currentPartitionName: partName }
      ).map((dep) => canonicalTaskId(pkgName, dep));

      directGraph.set(id, deps);
    }
  }

  const reachableFrom = new Map();
  const computeReachable = (startId) => {
    if (reachableFrom.has(startId)) return reachableFrom.get(startId);

    const seen = new Set();
    const visit = (currentId) => {
      for (const nextId of directGraph.get(currentId) ?? []) {
        if (seen.has(nextId)) continue;
        seen.add(nextId);
        visit(nextId);
      }
    };

    visit(startId);
    reachableFrom.set(startId, seen);
    return seen;
  };

  for (const id of directGraph.keys()) {
    computeReachable(id);
  }

  cachedSourcePartitionReachability = reachableFrom;
  return reachableFrom;
};

// Turbo hashes the transitive closure of `dependsOn`, so keeping only the
// transitive reduction of acyclic `source-hash:partition:*` edges preserves the
// exact task closure while stopping upstream import edits from churning every
// downstream task's `dependsOn` array.
const reduceSourceTaskDependencies = (packageName, deps) => {
  const reachability = getSourcePartitionReachability();
  const canonical = deps.map((dep) => ({
    id: canonicalTaskId(packageName, dep),
    raw: dep,
  }));

  return canonical
    .filter(
      ({ id }) =>
        !canonical.some(
          (other) => other.id !== id && reachability.get(other.id)?.has(id)
        )
    )
    .map(({ raw }) => raw)
    .sort(compareStrings);
};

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

  tasks.test = {
    cache: true,
    dependsOn: testTasks,
    inputs: aggregateTaskInputs(),
    outputLogs: 'errors-only',
    outputs: [],
    passThroughEnv: partitionTestEnv(packageName),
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

const readJson = (filename) => JSON.parse(fs.readFileSync(filename, 'utf-8'));

export const expectedEntrypointTurboState = (packageName) => {
  const root = packageRoot(packageName);
  const manifestPath = path.join(root, 'package.json');
  const generated = createPackageTurboConfig(packageName);

  return {
    manifest: withManagedPackageScripts(packageName, readJson(manifestPath)),
    manifestPath,
    tsconfigs: generated.tsconfigs,
    turboConfig: generated.config,
    turboPath: path.join(root, 'turbo.json'),
  };
};

const stableJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

export const assertEntrypointTurboGenerated = (packageName) => {
  const expected = expectedEntrypointTurboState(packageName);
  const actualManifest = readJson(expected.manifestPath);
  const actualTurbo = fs.existsSync(expected.turboPath)
    ? readJson(expected.turboPath)
    : null;

  if (!isDeepStrictEqual(actualManifest, expected.manifest)) {
    throw new Error(
      `${packageName} package scripts are stale. Run pnpm entrypoint:turbo:generate.`
    );
  }
  if (!isDeepStrictEqual(actualTurbo, expected.turboConfig)) {
    throw new Error(
      `${packageName} turbo.json is stale. Run pnpm entrypoint:turbo:generate.`
    );
  }

  for (const [configPath, config] of Object.entries(expected.tsconfigs)) {
    if (
      !fs.existsSync(configPath) ||
      !isDeepStrictEqual(readJson(configPath), config)
    ) {
      throw new Error(
        `${packageName} entrypoint tsconfig is stale. Run pnpm entrypoint:turbo:generate.`
      );
    }
  }
};

const writeJsonIfChanged = (filename, value) => {
  if (fs.existsSync(filename) && isDeepStrictEqual(readJson(filename), value)) {
    return false;
  }
  fs.writeFileSync(filename, stableJson(value));
  return true;
};

export const writeEntrypointTurboGenerated = (packageName) => {
  const expected = expectedEntrypointTurboState(packageName);
  const changed = [];

  if (writeJsonIfChanged(expected.manifestPath, expected.manifest)) {
    changed.push(path.relative(repoRoot, expected.manifestPath));
  }
  if (writeJsonIfChanged(expected.turboPath, expected.turboConfig)) {
    changed.push(path.relative(repoRoot, expected.turboPath));
  }

  const tsconfigDirectory = path.join(
    packageRoot(packageName),
    'tsconfig.entrypoints'
  );

  fs.mkdirSync(tsconfigDirectory, { recursive: true });

  for (const [configPath, config] of Object.entries(expected.tsconfigs)) {
    if (writeJsonIfChanged(configPath, config)) {
      changed.push(path.relative(repoRoot, configPath));
    }
  }

  const expectedConfigPaths = new Set(Object.keys(expected.tsconfigs));

  for (const filename of fs.readdirSync(tsconfigDirectory)) {
    const configPath = path.join(tsconfigDirectory, filename);

    if (filename.endsWith('.json') && !expectedConfigPaths.has(configPath)) {
      fs.rmSync(configPath);
    }
  }

  return changed;
};
