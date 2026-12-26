import path from 'node:path';

import { vitestSuiteOf } from '../config/test-suites.mjs';
import {
  entrypointDags,
  entrypointTaskPartition,
  normalizePath,
} from './entrypoint-dag.mjs';
import {
  partitionExternalTestOwnerGlobs,
  partitionSourceOwnerGlobs,
} from './turbo-globs.mjs';
import {
  cachedTsconfigChain,
  collectSourceTaskDependencies,
  declaredEffects,
  effectInputs,
  rootInput,
  runnerInputs,
  saveEntrypointImportGraph,
  sourceTaskFor,
  taskImportClosure,
} from './turbo-import-cache.mjs';
import {
  classifyPackageFile,
  compareStrings,
  entrypointPackageNames,
  packageRelativePath,
  packageRoot,
  partitionOwnsFile,
  repoRoot,
  runtimeTestPattern,
  sourceFilePattern,
  sourceTestInputNegations,
  testPreloadFiles,
  walkFiles,
} from './turbo-paths.mjs';

export {
  cachedTsconfigChain,
  classifyPackageFile,
  collectSourceTaskDependencies,
  compareStrings,
  declaredEffects,
  effectInputs,
  entrypointPackageNames,
  packageRelativePath,
  packageRoot,
  partitionExternalTestOwnerGlobs,
  partitionOwnsFile,
  partitionSourceOwnerGlobs,
  repoRoot,
  rootInput,
  runnerInputs,
  runtimeTestPattern,
  saveEntrypointImportGraph,
  sourceFilePattern,
  sourceTaskFor,
  sourceTestInputNegations,
  taskImportClosure,
  testPreloadFiles,
  walkFiles,
};

const sourceTestPattern = /(?:\.(?:spec|test)|-contract)\.[cm]?[jt]sx?$/u;

const typecheckedExternalTestFiles = {
  platejs: [],
};

const externalRuntimeTestFiles = {
  '@platejs/playwright': {
    root: ['tooling/device/device-query.browser.test.ts'],
  },
};

const sourceFileCategory = (packageName, filename) => {
  if (
    packageName === 'platejs' &&
    normalizePath(filename).includes('/__tests__/') &&
    !sourceTestPattern.test(filename)
  ) {
    return 'ignored';
  }

  return sourceTestPattern.test(filename) ||
    normalizePath(filename).includes('/__tests__/')
    ? 'tests'
    : 'source';
};

const packageSourceFilesCache = new Map();
const packagePartitionSourceFilesCache = new Map();
const packageRuntimeTestFilesCache = new Map();

export const getPackageSourceFiles = (
  packageName,
  { entrypointName, tests = false } = {}
) => {
  const baseKey = `${packageName}:${tests ? 'tests' : 'source'}`;
  let base = packageSourceFilesCache.get(baseKey);
  if (!base) {
    base = walkFiles(path.join(packageRoot(packageName), 'src'))
      .filter((filename) => sourceFilePattern.test(filename))
      .filter(
        (filename) =>
          sourceFileCategory(packageName, filename) ===
          (tests ? 'tests' : 'source')
      )
      .sort(compareStrings);
    packageSourceFilesCache.set(baseKey, base);
  }
  if (entrypointName === undefined) return [...base];
  return base.filter(
    (filename) => classifyPackageFile(packageName, filename) === entrypointName
  );
};

export const getPackagePartitionSourceFiles = (
  packageName,
  partitionName,
  { tests = false } = {}
) => {
  const groupKey = `${packageName}:${tests ? 'tests' : 'source'}`;
  let byPartition = packagePartitionSourceFilesCache.get(groupKey);
  if (!byPartition) {
    byPartition = new Map();
    const definition = entrypointDags[packageName];
    for (const part of Object.keys(definition.taskPartitions)) {
      byPartition.set(part, []);
    }
    for (const filename of getPackageSourceFiles(packageName, { tests })) {
      const part = entrypointTaskPartition(
        packageName,
        classifyPackageFile(packageName, filename)
      );
      byPartition.get(part)?.push(filename);
    }
    packagePartitionSourceFilesCache.set(groupKey, byPartition);
  }
  return [...(byPartition.get(partitionName) ?? [])];
};

export const getPackageRuntimeTestFiles = (packageName, partitionName) => {
  let byPartition = packageRuntimeTestFilesCache.get(packageName);
  if (!byPartition) {
    byPartition = new Map();
    const definition = entrypointDags[packageName];
    for (const part of Object.keys(definition.taskPartitions)) {
      byPartition.set(part, []);
    }
    const all = [
      ...walkFiles(path.join(packageRoot(packageName), 'src')),
      ...walkFiles(path.join(packageRoot(packageName), 'test')),
    ]
      .filter((filename) => runtimeTestPattern.test(filename))
      .sort(compareStrings);
    for (const filename of all) {
      const part = entrypointTaskPartition(
        packageName,
        classifyPackageFile(packageName, filename)
      );
      byPartition.get(part)?.push(filename);
    }
    for (const [part, extraFiles] of Object.entries(
      externalRuntimeTestFiles[packageName] ?? {}
    )) {
      const target = byPartition.get(part);
      if (!target) continue;
      for (const rel of extraFiles) {
        const abs = path.join(repoRoot, rel);
        if (!target.includes(abs)) target.push(abs);
      }
      target.sort(compareStrings);
    }
    packageRuntimeTestFilesCache.set(packageName, byPartition);
  }
  return [...(byPartition.get(partitionName) ?? [])];
};

export const packageTestFiles = () => {
  const files = new Map();
  for (const [packageName, definition] of Object.entries(entrypointDags)) {
    for (const partitionName of Object.keys(definition.taskPartitions)) {
      for (const file of getPackageRuntimeTestFiles(
        packageName,
        partitionName
      )) {
        files.set(path.relative(repoRoot, file), {
          browser: Boolean(
            vitestSuiteOf(
              packageName,
              partitionName,
              packageRelativePath(packageName, file)
            )?.browser
          ),
          packageName,
          partitionName,
        });
      }
    }
  }
  return files;
};

export const getTypecheckedExternalTestFiles = (packageName) =>
  (typecheckedExternalTestFiles[packageName] ?? []).map((filename) =>
    path.join(packageRoot(packageName), filename)
  );
