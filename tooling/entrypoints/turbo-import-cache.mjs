import fs from 'node:fs';
import path from 'node:path';

import { commonDir } from '../scripts/check-steps.mjs';
import {
  isTypecheckedSource,
  moduleSpecifiers,
  resolveImport,
  storedGraph,
  tsconfigChain,
} from '../scripts/import-graph.mjs';
import {
  entrypointTaskPartition,
  normalizePath,
  partitionSourceHashTask,
} from './entrypoint-dag.mjs';
import { testModuleEffects } from './test-module-effects.mjs';
import {
  classifyPackageFile,
  compareStrings,
  entrypointPackageNames,
  packageRelativePath,
  partitionOwnsFile,
  repoRoot,
} from './turbo-paths.mjs';

let graphStore;
const resolvedEdgesCache = new Map();

const getGraphStore = () => {
  if (graphStore !== undefined) return graphStore;
  const common = commonDir(repoRoot);
  graphStore = common
    ? storedGraph(
        path.join(common, 'plate-imports'),
        fs.realpathSync(repoRoot),
        {
          scope: 'entrypoint-turbo',
        }
      )
    : null;
  if (graphStore) {
    process.once('exit', () => {
      graphStore?.save();
    });
  }
  return graphStore;
};

export const saveEntrypointImportGraph = () => {
  graphStore?.save();
};

const resolvedEdgesOf = (filename) => {
  let edges = resolvedEdgesCache.get(filename);
  if (edges) return edges;
  const store = getGraphStore();
  const specifiersOf = store ? store.moduleSpecifiers : moduleSpecifiers;
  const resolve = store ? store.resolveImport : resolveImport;
  edges = [];
  for (const specifier of specifiersOf(filename)) {
    const resolved = resolve(filename, specifier);
    if (resolved) edges.push(resolved);
  }
  resolvedEdgesCache.set(filename, edges);
  return edges;
};

const cachedImportClosure = (files, follows = () => true) => {
  const seen = new Set();
  const pending = [...files];
  while (pending.length > 0) {
    const filename = pending.pop();
    if (seen.has(filename)) continue;
    seen.add(filename);
    if (!follows(filename)) continue;
    for (const resolved of resolvedEdgesOf(filename)) {
      if (!seen.has(resolved)) pending.push(resolved);
    }
  }
  return [...seen];
};

const tsconfigChainCache = new Map();

export const cachedTsconfigChain = (filename) => {
  const directory = path.dirname(filename);
  if (!tsconfigChainCache.has(directory)) {
    tsconfigChainCache.set(directory, tsconfigChain(filename));
  }
  return tsconfigChainCache.get(directory);
};

export const rootInput = (filename) =>
  `$TURBO_ROOT$/${normalizePath(path.relative(repoRoot, filename))}`;

export const runnerInputs = (...runners) =>
  cachedImportClosure(runners.map((runner) => path.join(repoRoot, runner)))
    .map(rootInput)
    .sort(compareStrings);

export const declaredEffects = (filename) => {
  const effects =
    testModuleEffects[normalizePath(path.relative(repoRoot, filename))];

  return typeof effects === 'object' ? effects : {};
};

export const effectInputs = (files) =>
  files.flatMap((filename) => {
    const { reads = [], runs = [] } = declaredEffects(filename);

    return [...reads, ...runs].map((glob) => `$TURBO_ROOT$/${glob}`);
  });

const entrypointPackageOf = (filename) =>
  entrypointPackageNames.find(
    (packageName) =>
      !packageRelativePath(packageName, filename).startsWith('../')
  );

export const sourceTaskFor = (filename, currentPackageName) => {
  const packageName = entrypointPackageOf(filename);
  if (!packageName) return null;
  const taskName = partitionSourceHashTask(
    entrypointTaskPartition(
      packageName,
      classifyPackageFile(packageName, filename)
    )
  );

  return packageName === currentPackageName
    ? taskName
    : `${packageName}#${taskName}`;
};

export const taskImportClosure = (
  packageName,
  initialFiles,
  currentPartitionName
) =>
  cachedImportClosure(
    initialFiles,
    (filename) =>
      !isTypecheckedSource(filename) ||
      (currentPartitionName !== undefined &&
        entrypointPackageOf(filename) === packageName &&
        partitionOwnsFile(packageName, currentPartitionName, filename))
  );

export const collectSourceTaskDependencies = (
  packageName,
  initialFiles,
  { currentPartitionName, includeInitialOwners = false } = {}
) => {
  const dependencies = new Set(
    [
      ...taskImportClosure(
        packageName,
        initialFiles,
        currentPartitionName
      ).filter(isTypecheckedSource),
      ...(includeInitialOwners ? initialFiles : []),
    ].map((filename) => sourceTaskFor(filename, packageName))
  );

  if (currentPartitionName && !includeInitialOwners) {
    dependencies.delete(partitionSourceHashTask(currentPartitionName));
  }

  return [...dependencies].sort(compareStrings);
};
