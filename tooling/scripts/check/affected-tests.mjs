import { existsSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import { mentionsOutsideComments } from '../import-graph.mjs';
import {
  directPackageImporters,
  directPackageTestImporters,
  directWorkspaceImporters,
  importGraph,
} from './affected-package-tests.mjs';
import {
  CODE,
  inTestSuite,
  latin1Text,
  literal,
  reachesProduct,
  repoTrackedFiles,
  root,
  sources,
  TEST,
  toolingReach,
  touches,
} from './affected-reach.mjs';

export {
  directPackageImporters,
  directPackageTestImporters,
  directWorkspaceImporters,
};

// ci-workflow.test.mjs lists tooling/scripts to find check scripts that no
// step runs, so it reaches that folder without naming each file.
const CHECK_SCRIPT = /^tooling\/scripts\/(?:check-.*|.*-check)\.mjs$/u;

let testImporters;
const fastTestImporters = () => {
  if (testImporters) return testImporters;
  const { edgesOf, real, relPath } = importGraph();
  testImporters = new Map();
  for (const test of repoTrackedFiles().filter(inTestSuite)) {
    const seen = new Set();
    const pending = [join(real, test)];
    while (pending.length > 0) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      pending.push(...edgesOf(file));
    }
    for (const file of seen) {
      const loaded = relPath(file);
      if (!testImporters.has(loaded)) testImporters.set(loaded, new Set());
      testImporters.get(loaded).add(test);
    }
  }
  return testImporters;
};

const namingTestsCache = new Map();
const namingTests = (file) => {
  if (namingTestsCache.has(file)) return namingTestsCache.get(file);
  const folder = dirname(file);
  const fileBaseNeedle = Buffer.from(basename(file));
  const folderBaseNeedle = folder.includes('/')
    ? Buffer.from(basename(folder))
    : null;
  const names = (dir) => {
    const folders = folder.includes('/') ? [folder] : [];
    if (dir === '.') return { files: [file], folders };
    const near = folder === dir || folder.startsWith(`${dir}/`);
    return {
      files: [file, relative(dir, file), ...(near ? [basename(file)] : [])],
      folders: [
        ...folders,
        ...(near && folder !== dir ? [folder.slice(dir.length + 1)] : []),
      ],
    };
  };
  const patterns = new Map();
  const patternFor = (dir) => {
    if (!patterns.has(dir)) {
      const { files, folders } = names(dir);
      const parts = [
        `(?:${files.map(literal).join('|')})(?![\\w.-])`,
        ...(folders.length > 0
          ? [`(?:${folders.map(literal).join('|')})(?![\\w.-]|\\/[\\w.-])`]
          : []),
      ];
      patterns.set(dir, new RegExp(`(?<![\\w.-])(?:${parts.join('|')})`, 'u'));
    }
    return patterns.get(dir);
  };
  const found = [
    ...new Set(
      sources().flatMap((script) => {
        if (
          !script.bytes.includes(fileBaseNeedle) &&
          !(
            folderBaseNeedle !== null && script.bytes.includes(folderBaseNeedle)
          )
        ) {
          return [];
        }
        const pattern = patternFor(dirname(script.file));
        return pattern.test(latin1Text(script)) &&
          mentionsOutsideComments(join(root, script.file), pattern)
          ? [...(fastTestImporters().get(script.file) ?? [])]
          : [];
      })
    ),
  ];
  namingTestsCache.set(file, found);
  return found;
};

const SCRIPT_TEST_DIR =
  /^(?:apps\/(?:browser-harness|www)\/scripts|tooling\/(?:device|oxlint))\//u;
let scriptDirImporters;
const scriptDirTests = (file) => {
  if (!scriptDirImporters) {
    const { edgesOf, real, relPath } = importGraph();
    scriptDirImporters = new Map();
    const scripts = repoTrackedFiles().filter(
      (candidate) =>
        SCRIPT_TEST_DIR.test(candidate) &&
        CODE.test(candidate) &&
        !TEST.test(candidate)
    );
    for (const script of scripts) {
      const seen = new Set();
      const pending = [join(real, script)];
      while (pending.length > 0) {
        const current = pending.pop();
        if (seen.has(current)) continue;
        seen.add(current);
        pending.push(...edgesOf(current));
      }
      for (const loaded of seen) {
        const rel = relPath(loaded);
        if (!SCRIPT_TEST_DIR.test(rel)) continue;
        if (!scriptDirImporters.has(rel)) {
          scriptDirImporters.set(rel, new Set());
        }
        scriptDirImporters.get(rel).add(script);
      }
    }
  }
  const scripts = scriptDirImporters.get(file) ?? new Set([file]);
  return [...new Set([...scripts].flatMap((script) => namingTests(script)))];
};

const isVersionOnlyPackageJsonText = (before, after) => {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  let prev;
  let next;
  try {
    prev = JSON.parse(before);
    next = JSON.parse(after);
  } catch {
    return false;
  }
  if (
    !prev ||
    !next ||
    typeof prev !== 'object' ||
    typeof next !== 'object' ||
    Array.isArray(prev) ||
    Array.isArray(next)
  ) {
    return false;
  }
  const prevKeys = Object.keys(prev).sort();
  const nextKeys = Object.keys(next).sort();
  if (
    prevKeys.length !== nextKeys.length ||
    prevKeys.some((k, idx) => k !== nextKeys[idx])
  ) {
    return false;
  }
  const DEP_FIELDS = new Set([
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]);
  for (const key of prevKeys) {
    if (key === 'version') continue;
    if (DEP_FIELDS.has(key)) {
      const a = prev[key];
      const b = next[key];
      if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
        if (JSON.stringify(a) !== JSON.stringify(b)) return false;
        continue;
      }
      const aKeys = Object.keys(a).sort();
      const bKeys = Object.keys(b).sort();
      if (
        aKeys.length !== bKeys.length ||
        aKeys.some((k, idx) => k !== bKeys[idx])
      ) {
        return false;
      }
      const VERSION_SPEC_RE =
        /^(?:workspace:(?:[*^~]|[\^~]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)|(?:>=|[\^~])?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/u;
      for (const dep of aKeys) {
        if (a[dep] === b[dep]) continue;
        // Only treat plain workspace/semver bumps on platejs / @platejs/* as version-only.
        if (
          !/^(?:platejs|@platejs\/)/u.test(dep) ||
          typeof a[dep] !== 'string' ||
          typeof b[dep] !== 'string' ||
          !VERSION_SPEC_RE.test(a[dep]) ||
          !VERSION_SPEC_RE.test(b[dep])
        ) {
          return false;
        }
      }
      continue;
    }
    if (JSON.stringify(prev[key]) !== JSON.stringify(next[key])) return false;
  }
  return true;
};

export const isVersionOnlyPackageJson = (file, versions) => {
  if (!/^packages\/[^/]+\/package\.json$/u.test(file) || !versions) {
    return false;
  }
  const pairs = versions(file);
  if (!Array.isArray(pairs) || pairs.length === 0) return false;
  return pairs.every(([before, after]) =>
    isVersionOnlyPackageJsonText(before, after)
  );
};

// A test that loads a file through a computed path is missed here, and Local
// CI's full run catches it on next after landing. Bun ignores the www
// Playwright specs, so editing one cannot change the tests.
// Bun reads nearest package.json and tsconfig.json at test runtime; turbo.json
// and auxiliary tsconfigs (tsconfig.typecheck.json, tsconfig.entrypoints/*)
// do not alter fast-lane test resolution.
const TEST_BUILD_CONFIG = /(?:^|\/)(?:package|tsconfig)\.json$/u;
const PACKAGE_TURBO_CONFIG = /^packages\/[^/]+\/turbo\.json$/u;
const reachesTestsDetailCache = new WeakMap();

export const reachesTestsDetail = (files, versions = null) => {
  if (!versions && reachesTestsDetailCache.has(files)) {
    return reachesTestsDetailCache.get(files);
  }
  const product = files.filter(
    (file) =>
      touches(
        '.agents/rules/',
        '.github/workflows/',
        'apps/',
        'benchmarks/',
        'content/',
        'packages/',
        'tooling/'
      )([file]) &&
      reachesProduct(file) &&
      !file.startsWith('apps/www/tests/browser/')
  );
  const matched = new Set();
  for (const file of product) {
    if (!existsSync(join(root, file))) {
      // Deleting a test file cannot break unrelated tests unless another test
      // explicitly mentions it (checked via namingTests).
      if (TEST.test(file)) {
        for (const test of namingTests(file)) matched.add(test);
        continue;
      }
      const detail = { fallback: 'missing-file', tests: null };
      if (!versions) reachesTestsDetailCache.set(files, detail);
      return detail;
    }
    if (TEST_BUILD_CONFIG.test(file)) {
      if (isVersionOnlyPackageJson(file, versions)) continue;
      const detail = { fallback: 'build-config', tests: null };
      if (!versions) reachesTestsDetailCache.set(files, detail);
      return detail;
    }
    const importers = fastTestImporters().get(file);
    if (importers) {
      for (const test of importers) matched.add(test);
    }
    if (SCRIPT_TEST_DIR.test(file)) {
      for (const test of scriptDirTests(file)) matched.add(test);
    } else if (!importers && !CODE.test(file)) {
      for (const test of namingTests(file)) matched.add(test);
    }
  }
  for (const file of files) {
    for (const test of [
      ...(toolingReach(file)?.tests ?? []),
      ...(CHECK_SCRIPT.test(file)
        ? [
            'tooling/scripts/ci-contracts.test.mjs',
            'tooling/scripts/ci-workflow.test.mjs',
          ]
        : []),
      ...(PACKAGE_TURBO_CONFIG.test(file)
        ? ['tooling/scripts/entrypoint-turbo.test.mjs']
        : []),
    ].filter(inTestSuite)) {
      matched.add(test);
    }
  }
  const detail = {
    fallback: null,
    tests: [...matched].filter((test) => existsSync(join(root, test))),
  };
  if (!versions) reachesTestsDetailCache.set(files, detail);
  return detail;
};

export const reachesTests = (files, _retargeted = [], versions = null) => {
  const detail = reachesTestsDetail(files, versions);
  return detail.fallback ? true : detail.tests;
};
