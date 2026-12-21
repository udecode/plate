import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { vitestSuiteOf } from '../config/test-suites.mjs';
import { commonDir } from '../scripts/check-steps.mjs';
import {
  isTypecheckedSource,
  moduleSpecifiers,
  resolveImport,
  storedGraph,
  tsconfigChain,
} from '../scripts/import-graph.mjs';
import {
  classifyEntrypoint,
  entrypointDags,
  entrypointTaskPartition,
  normalizePath,
  normalizeSourcePath,
  partitionSourceHashTask,
} from './entrypoint-dag.mjs';
import { testModuleEffects } from './test-module-effects.mjs';

const toolingRoot = path.dirname(fileURLToPath(import.meta.url));

export const repoRoot = path.resolve(toolingRoot, '../..');

export const compareStrings = (left, right) => left.localeCompare(right, 'en');

export const entrypointPackageNames = Object.freeze(
  Object.keys(entrypointDags).sort(compareStrings)
);

export const sourceFilePattern = /\.[cm]?[jt]sx?$/u;
export const runtimeTestPattern = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;
const sourceTestPattern = /(?:\.(?:spec|test)|-contract)\.[cm]?[jt]sx?$/u;
const ignoredDirectoryNames = new Set([
  '.cache',
  '.turbo',
  'coverage',
  'dist',
  'node_modules',
]);
export const sourceTestInputNegations = [
  '!src/**/*.spec.*',
  '!src/**/*.test.*',
  '!src/**/*-contract.*',
  '!src/**/__tests__/**',
];

// The preloads import package source, so the walk starts from them too.
export const testPreloadFiles = [
  'config/plite-source-aliases.ts',
  'config/plite-source-test-setup.ts',
  'tooling/config/bunTestSetup.ts',
].map((filename) => path.join(repoRoot, filename));

const typecheckedExternalTestFiles = {
  platejs: [],
};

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

const walkFilesCache = new Map();

export const walkFiles = (directory) => {
  if (walkFilesCache.has(directory)) return walkFilesCache.get(directory);
  if (!fs.existsSync(directory)) {
    walkFilesCache.set(directory, []);
    return [];
  }

  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredDirectoryNames.has(entry.name)) continue;

    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...walkFiles(entryPath));
    } else if (entry.isFile()) {
      files.push(entryPath);
    }
  }

  walkFilesCache.set(directory, files);
  return files;
};

export const packageRoot = (packageName) =>
  path.join(repoRoot, entrypointDags[packageName].packageRoot);

export const packageRelativePath = (packageName, filename) =>
  normalizePath(path.relative(packageRoot(packageName), filename));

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

const externalTestCandidatesCache = new WeakMap();

const externalTestCandidates = (definition) => {
  let cached = externalTestCandidatesCache.get(definition);
  if (!cached) {
    cached = Object.entries(definition.entrypoints)
      .filter(([, entrypoint]) => entrypoint.sourceKind !== 'root')
      .toSorted(
        ([, left], [, right]) => right.source.length - left.source.length
      );
    externalTestCandidatesCache.set(definition, cached);
  }
  return cached;
};

const classifyExternalTest = (definition, relativePath) => {
  const normalizedRelativePath = normalizeSourcePath(relativePath);
  for (const [entrypointName, entrypoint] of externalTestCandidates(
    definition
  )) {
    if (
      normalizedRelativePath === entrypoint.source ||
      normalizedRelativePath.startsWith(`${entrypoint.source}/`) ||
      normalizedRelativePath.startsWith(`${entrypoint.source}.`) ||
      normalizedRelativePath.startsWith(`${entrypoint.source}-`)
    ) {
      return entrypointName;
    }
  }

  return 'root';
};

const classifyFileCache = new Map();

export const classifyPackageFile = (packageName, filename) => {
  let perPackage = classifyFileCache.get(packageName);
  if (!perPackage) {
    perPackage = new Map();
    classifyFileCache.set(packageName, perPackage);
  }
  const cached = perPackage.get(filename);
  if (cached !== undefined) return cached;

  const definition = entrypointDags[packageName];
  const relativePath = packageRelativePath(packageName, filename);
  let result = 'root';
  if (relativePath.startsWith('src/')) {
    result = classifyEntrypoint(definition, relativePath.slice('src/'.length));
  } else if (relativePath.startsWith('test/')) {
    result = classifyExternalTest(
      definition,
      relativePath.slice('test/'.length)
    );
  }
  perPackage.set(filename, result);
  return result;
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

const partitionEntrypoints = (packageName, partitionName) =>
  entrypointDags[packageName].taskPartitions[partitionName];

export const partitionOwnsFile = (packageName, partitionName, filename) =>
  partitionEntrypoints(packageName, partitionName).includes(
    classifyPackageFile(packageName, filename)
  );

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

const sourceOwnerGlobs = (definition, entrypointName, prefix = 'src') => {
  const entrypoint = definition.entrypoints[entrypointName];
  const globs = [];

  if (entrypoint.sourceKind === 'root') {
    globs.push(`${prefix}/**`);
  } else if (entrypoint.sourceKind === 'directory') {
    globs.push(`${prefix}/${entrypoint.source}/**`);
  } else {
    globs.push(`${prefix}/${entrypoint.source}.*`);
  }

  for (const [source, owner] of Object.entries(definition.sourceOwners ?? {})) {
    if (owner === entrypointName) {
      globs.push(`${prefix}/${source}.*`);
    } else if (
      entrypoint.sourceKind === 'root' ||
      source.startsWith(`${entrypoint.source}/`)
    ) {
      globs.push(`!${prefix}/${source}.*`);
    }
  }

  for (const [otherName, other] of Object.entries(definition.entrypoints)) {
    if (otherName === entrypointName || other.sourceKind === 'root') continue;

    const isNested =
      entrypoint.sourceKind === 'root' ||
      (entrypoint.sourceKind === 'directory' &&
        other.source.startsWith(`${entrypoint.source}/`));

    if (!isNested) continue;

    globs.push(
      other.sourceKind === 'directory'
        ? `!${prefix}/${other.source}/**`
        : `!${prefix}/${other.source}.*`
    );
  }

  return globs;
};

const externalTestGlobs = (source) => [
  `test/${source}/**`,
  `test/${source}.*`,
  `test/${source}-*`,
];

const externalTestOwnerGlobs = (definition, entrypointName) => {
  const entrypoint = definition.entrypoints[entrypointName];
  const ownsUnmatchedTests =
    entrypointName === 'root' || entrypoint.sourceKind === 'root';
  const globs = ownsUnmatchedTests
    ? ['test/**']
    : externalTestGlobs(entrypoint.source);

  for (const [otherName, other] of Object.entries(definition.entrypoints)) {
    if (otherName === entrypointName || other.sourceKind === 'root') continue;

    const winsLongestPrefix =
      ownsUnmatchedTests ||
      (other.source.length > entrypoint.source.length &&
        other.source.startsWith(entrypoint.source));

    if (!winsLongestPrefix) continue;

    globs.push(...externalTestGlobs(other.source).map((glob) => `!${glob}`));
  }

  return globs;
};

const partitionOwnerGlobs = (definition, partitionName, ownerGlob, prefix) => {
  const globs = definition.taskPartitions[partitionName].flatMap(
    (entrypointName) => ownerGlob(definition, entrypointName, prefix)
  );
  const ownedGlobs = new Set(globs.filter((glob) => !glob.startsWith('!')));

  return [
    ...new Set(
      globs.filter(
        (glob) => !glob.startsWith('!') || !ownedGlobs.has(glob.slice(1))
      )
    ),
  ];
};

export const partitionSourceOwnerGlobs = (
  definition,
  partitionName,
  prefix = 'src'
) => partitionOwnerGlobs(definition, partitionName, sourceOwnerGlobs, prefix);

export const partitionExternalTestOwnerGlobs = (definition, partitionName) =>
  partitionOwnerGlobs(definition, partitionName, externalTestOwnerGlobs);

const entrypointPackageOf = (filename) =>
  entrypointPackageNames.find(
    (packageName) =>
      !packageRelativePath(packageName, filename).startsWith('../')
  );

export const sourceTaskFor = (filename, currentPackageName) => {
  const packageName = entrypointPackageOf(filename);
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
