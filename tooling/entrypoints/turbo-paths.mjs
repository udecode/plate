import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classifyEntrypoint,
  entrypointDags,
  normalizePath,
  normalizeSourcePath,
} from './entrypoint-dag.mjs';

const toolingRoot = path.dirname(fileURLToPath(import.meta.url));

export const repoRoot = path.resolve(toolingRoot, '../..');

export const compareStrings = (left, right) => left.localeCompare(right, 'en');

export const entrypointPackageNames = Object.freeze(
  Object.keys(entrypointDags).sort(compareStrings)
);

export const sourceFilePattern = /\.[cm]?[jt]sx?$/u;
export const runtimeTestPattern = /\.(?:spec|test)\.[cm]?[jt]sx?$/u;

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

const partitionEntrypoints = (packageName, partitionName) =>
  entrypointDags[packageName].taskPartitions[partitionName];

export const partitionOwnsFile = (packageName, partitionName, filename) =>
  partitionEntrypoints(packageName, partitionName).includes(
    classifyPackageFile(packageName, filename)
  );
