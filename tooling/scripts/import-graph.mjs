import fs from 'node:fs';
import path from 'node:path';

import { entrypointDags } from '../entrypoints/entrypoint-dag.mjs';
import { openStoredGraph } from './import-graph-store.mjs';
import {
  moduleSpecifiers,
  parseModule,
  parseSource,
  parsesAsModule,
} from './import-graph/parse-module.mjs';
import {
  isFile,
  loadTypeScript,
  preloadAliases,
  readCompilerOptions,
  repoRoot,
  resolveImport,
  resolveWith,
} from './import-graph/resolve.mjs';

export {
  evictsModules,
  passesRegistry,
} from './import-graph/effect-detectors.mjs';
export {
  mentionsOutsideComments,
  moduleEffects,
  moduleSpecifiers,
} from './import-graph/parse-module.mjs';
export { resolveImport, tsconfigChain } from './import-graph/resolve.mjs';

const testSidePattern =
  /\/__tests__\/|(?:\.(?:spec|test)|-contract)\.[cm]?[jt]sx?$/u;
const packageSourceRoots = Object.values(entrypointDags).map(
  (definition) => `${path.join(repoRoot, definition.packageRoot, 'src')}/`
);

export const isTypecheckedSource = (filename) =>
  packageSourceRoots.some((root) => filename.startsWith(root)) &&
  !testSidePattern.test(filename);

/**
 * `moduleSpecifiers` and `resolveImport` for a scan of the whole checkout at
 * `root` that remembers, under `directory`, what it learned. Each file's
 * specifiers are kept by the file's content, and in-root resolutions are kept
 * repo-relatively so worktrees share both without duplicating heavy cache
 * directories. Each checkout keeps only its file stat stamps and any
 * out-of-root resolutions. Every stored resolution records the file system
 * questions it asked and is reused only while every question gets the same
 * answer. `save` writes what this scan learned and enforces the store's TTL
 * and byte cap.
 */
export const storedGraph = (directory, root, options = {}) =>
  openStoredGraph(directory, root, options, {
    graphModuleUrl: import.meta.url,
    isFile,
    loadTypeScript,
    parseSource,
    parsesAsModule,
    preloadAliases,
    readCompilerOptions,
    repoRoot,
    resolveWith,
  });

export const importClosure = (
  files,
  follows = () => true,
  specifiersOf = moduleSpecifiers,
  resolve = resolveImport
) => {
  const seen = new Set();
  const pending = [...files];

  while (pending.length > 0) {
    const filename = pending.pop();

    if (seen.has(filename)) continue;

    seen.add(filename);
    if (!follows(filename)) continue;

    for (const specifier of specifiersOf(filename)) {
      const resolved = resolve(filename, specifier);

      if (resolved) pending.push(resolved);
    }
  }

  return [...seen];
};

// The modules that loading `files` runs, leaving out type-only imports.
export const runtimeClosure = (
  files,
  {
    resolveImport: resolve = resolveImport,
    valueSpecifiers = (filename) => parseModule(filename).valueSpecifiers,
  } = {}
) => importClosure(files, () => true, valueSpecifiers, resolve);

export const createMockModuleDetector = ({
  moduleSpecifiers: specifiersOf = moduleSpecifiers,
  resolveImport: resolve = resolveImport,
} = {}) => {
  const directMockCache = new Map();
  const knownNoMock = new Set();

  const hasDirectMock = (filename) => {
    let hit = directMockCache.get(filename);
    if (hit === undefined) {
      hit = fs.readFileSync(filename, 'utf-8').includes('mock.module(');
      directMockCache.set(filename, hit);
    }
    return hit;
  };

  return (file) => {
    if (knownNoMock.has(file)) return false;
    const seen = new Set();
    const pending = [file];

    while (pending.length > 0) {
      const filename = pending.pop();

      if (seen.has(filename) || knownNoMock.has(filename)) continue;
      if (hasDirectMock(filename)) return true;

      seen.add(filename);
      if (isTypecheckedSource(filename)) continue;

      for (const specifier of specifiersOf(filename)) {
        const resolved = resolve(filename, specifier);

        if (resolved && !seen.has(resolved) && !knownNoMock.has(resolved)) {
          pending.push(resolved);
        }
      }
    }

    for (const filename of seen) knownNoMock.add(filename);
    return false;
  };
};

const defaultMockModuleDetector = createMockModuleDetector();

export const usesMockModule = (file) => defaultMockModuleDetector(file);
