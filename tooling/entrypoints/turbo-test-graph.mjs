import path from 'node:path';

import { vitestSuiteOf, vitestSuites } from '../config/test-suites.mjs';
import { isTypecheckedSource } from '../scripts/import-graph.mjs';
import { entrypointDags, partitionSourceHashTask } from './entrypoint-dag.mjs';
import {
  cachedTsconfigChain,
  collectSourceTaskDependencies,
  compareStrings,
  declaredEffects,
  effectInputs,
  getPackagePartitionSourceFiles,
  packageRelativePath,
  packageRoot,
  partitionOwnsFile,
  repoRoot,
  rootInput,
  runnerInputs,
  sourceTaskFor,
  taskImportClosure,
  testPreloadFiles,
} from './turbo-files.mjs';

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

export const runtimeTestTaskGraph = (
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
        [...loadedFiles.filter(isTypecheckedSource), ...runtimeTestFiles]
          .map((filename) => sourceTaskFor(filename, packageName))
          .filter(Boolean)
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

export const sharedTestHarnessInputs = (packageName) => {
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
export const reduceSourceTaskDependencies = (packageName, deps) => {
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
