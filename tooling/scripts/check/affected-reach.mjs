import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, matchesGlob, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TEST_FAST_IGNORE_PATTERNS,
  TEST_FILE_PATTERNS,
} from '../../config/test-suites.mjs';
import { mentionsOutsideComments } from '../import-graph.mjs';
import { trackedFiles } from '../private-files.mjs';

export const root = fileURLToPath(new URL('../../..', import.meta.url));

export const touches =
  (...prefixes) =>
  (files) =>
    files.some((file) => prefixes.some((prefix) => file.startsWith(prefix)));
export const matches = (path, file) =>
  path.endsWith('/') ? file.startsWith(path) : file === path;

const UNLINTED_PATHS = [
  '.agents/',
  '.claude/',
  '.codex/',
  'AGENTS.md',
  'docs/',
  'skills/',
];
export const PROSE = /\.(?:md|mdc|tsv)$/u;
const unlinted = (file) =>
  PROSE.test(file) && UNLINTED_PATHS.some((path) => matches(path, file));
export const isProse = (file) =>
  PROSE.test(file) && (!file.includes('/') || unlinted(file));
export const FORMATTER_ONLY = new Set(['skills-lock.json']);
const isPrivateApp = (file) => file.startsWith('private-apps/');
const FORMAL_INVARIANT_SCRIPT =
  /^(?:apps|packages)\/[^/]+\/scripts\/[^/]*invariants(?:[./-]|$)/u;
const isFormalInvariantScript = (file) => FORMAL_INVARIANT_SCRIPT.test(file);
export const formatted = (files) =>
  files.some((file) => !unlinted(file) && !isPrivateApp(file));
export const CODE = /\.(?:[cm]?[jt]sx?|sh)$/u;
export const RESOLVER_CONFIG = /(?:^|\/)(?:tsconfig[^/]*|package)\.json$/u;
export const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const BUILD_CONFIG = /(?:^|\/)(?:package|turbo|tsconfig[\w.-]*)\.json$/u;

const ALL_TEST_PATTERNS_MATCH_TEST = TEST_FILE_PATTERNS.every((pattern) =>
  /\.(?:test|spec)\./u.test(pattern)
);
export const inTestSuite = (file) =>
  (!ALL_TEST_PATTERNS_MATCH_TEST || TEST.test(file)) &&
  TEST_FILE_PATTERNS.some((pattern) => matchesGlob(file, pattern)) &&
  !TEST_FAST_IGNORE_PATTERNS.some((pattern) => matchesGlob(file, pattern));

let trackedFilesCache;
export const repoTrackedFiles = () =>
  (trackedFilesCache ??= trackedFiles(root, { untracked: true }));
const isToolingScript = (file) =>
  CODE.test(file) &&
  (file.startsWith('tooling/scripts/') ||
    file.startsWith('tooling/entrypoints/') ||
    file.startsWith('.agents/'));
const isAgentFile = (file) => file.startsWith('.agents/') && !isProse(file);

const CLASSIFIED = new RegExp(`(?:${CODE.source}|${BUILD_CONFIG.source})`, 'u');
let reachSources;
export const sources = () =>
  (reachSources ??= repoTrackedFiles().flatMap((file) => {
    if (file.startsWith('docs/') || !CLASSIFIED.test(file)) return [];
    try {
      return [{ bytes: readFileSync(join(root, file)), file, text: null }];
    } catch {
      return [];
    }
  }));
export const latin1Text = (source) =>
  (source.text ??= source.bytes.toString('latin1'));
const DOTTED_TOKEN = /[\w.-]+\.[\w.-]+/gu;
export const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const namePattern = (paths) =>
  new RegExp(
    `(?<![\\w.-])(?:${[...new Set(paths.map((path) => basename(path)))].map(literal).join('|')})(?![\\w.-])`,
    'u'
  );
const PATH_PREFIX_CHAR = /[\w./-]/u;
const pathMatcher = (paths) => {
  const byBase = new Map();
  for (const target of paths) {
    const name = basename(target);
    const list = byBase.get(name);
    if (list) list.push(target);
    else byBase.set(name, [target]);
  }
  return (hit) => {
    const hitDir = dirname(hit);
    return (match, text) => {
      const candidates = byBase.get(match[0]);
      if (!candidates) return false;
      let start = match.index;
      while (start > 0 && PATH_PREFIX_CHAR.test(text[start - 1])) start -= 1;
      const rawPrefix = text.slice(start, match.index);
      if (!rawPrefix.endsWith('/')) return true;
      const token = `${rawPrefix}${match[0]}`;
      if (rawPrefix.startsWith('./') || rawPrefix.startsWith('../')) {
        const fromHit = posix.normalize(posix.join(hitDir, token));
        const fromRoot = posix.normalize(token);
        return candidates.some(
          (target) => target === fromHit || target === fromRoot
        );
      }
      const clean = posix.normalize(token.replace(/^\/+/u, ''));
      return candidates.some(
        (target) => target === clean || target.endsWith(`/${clean}`)
      );
    };
  };
};
let reachIndexCache;
const reachIndex = () => {
  if (reachIndexCache) return reachIndexCache;
  const tracked = repoTrackedFiles();
  const dottedNames = new Set();
  const byPrefix = new Map();
  const plainNames = [];
  for (const file of tracked) {
    if (!isToolingScript(file) && !isAgentFile(file)) continue;
    const name = basename(file);
    if (
      /^[\w.-]+$/u.test(name) &&
      name.includes('.') &&
      !name.startsWith('.') &&
      !name.endsWith('.')
    ) {
      dottedNames.add(name);
      const prefix = name.slice(0, name.indexOf('.'));
      let list = byPrefix.get(prefix);
      if (!list) {
        list = [];
        byPrefix.set(prefix, list);
      }
      list.push(name);
    } else {
      plainNames.push(name);
    }
  }
  const byName = new Map();
  const addHit = (name, file) => {
    let list = byName.get(name);
    if (!list) {
      list = [];
      byName.set(name, list);
    }
    list.push(file);
  };
  const indexed = new Set([...dottedNames, ...plainNames]);
  const plainChecks = plainNames.map((name) => ({
    name,
    needle: Buffer.from(name),
    pattern: new RegExp(`(?<![\\w.-])${literal(name)}`, 'u'),
  }));
  const files = [];
  for (const source of sources()) {
    const { bytes, file } = source;
    files.push(file);
    const getText = () => latin1Text(source);
    if (dottedNames.size > 0) {
      const seen = new Set();
      for (const match of getText().matchAll(DOTTED_TOKEN)) {
        const token = match[0];
        if (dottedNames.has(token) && !seen.has(token)) {
          seen.add(token);
          addHit(token, file);
        }
        const dot = token.indexOf('.');
        const candidates = dot > 0 ? byPrefix.get(token.slice(0, dot)) : null;
        if (candidates) {
          for (const candidate of candidates) {
            if (token.startsWith(candidate) && !seen.has(candidate)) {
              seen.add(candidate);
              addHit(candidate, file);
            }
          }
        }
      }
    }
    for (const { name, needle, pattern } of plainChecks) {
      if (bytes.includes(needle) && pattern.test(getText())) {
        addHit(name, file);
      }
    }
  }
  reachIndexCache = { byName, files, indexed };
  return reachIndexCache;
};
const hitsFor = (level, pattern) => {
  const { byName, files, indexed } = reachIndex();
  const hits = new Set();
  const unindexed = [];
  for (const entry of level) {
    const name = basename(entry);
    if (indexed.has(name)) {
      for (const file of byName.get(name) ?? []) hits.add(file);
    } else {
      unindexed.push(Buffer.from(name));
    }
  }
  if (unindexed.length > 0) {
    for (const file of files) {
      if (hits.has(file)) continue;
      try {
        const bytes = readFileSync(join(root, file));
        if (
          unindexed.some((needle) => bytes.includes(needle)) &&
          pattern.test(bytes.toString('latin1'))
        ) {
          hits.add(file);
        }
      } catch {
        // Ignore files removed after trackedFiles() ran.
      }
    }
  }
  return [...hits];
};
const GENERIC_AGENT_BASENAMES = new Set([
  'index.js',
  'index.mjs',
  'index.ts',
  'package.json',
  'tsconfig.json',
]);
// test-suite.mjs imports mock-module and storedGraph helpers from
// import-graph.mjs without reading entrypoint dependency edges.
const TEST_SUITE_NON_RUNNER_SOURCES = new Set([
  'tooling/entrypoints/entrypoint-dag.mjs',
]);
const isTestSuiteNonRunnerSource = (file) =>
  TEST_SUITE_NON_RUNNER_SOURCES.has(file) ||
  file.startsWith('tooling/entrypoints/dag/');
const toolingReaches = new Map();
export const toolingReach = (file) => {
  if (!isToolingScript(file) && !isAgentFile(file)) return null;
  if (toolingReaches.has(file)) return toolingReaches.get(file);
  if (TEST.test(file)) {
    const reach = {
      product: false,
      scripts: new Set(),
      tests: new Set([file]),
    };
    toolingReaches.set(file, reach);
    return reach;
  }
  if (isAgentFile(file) && GENERIC_AGENT_BASENAMES.has(basename(file))) {
    const reach = {
      product: false,
      scripts: new Set([file]),
      tests: new Set(),
    };
    toolingReaches.set(file, reach);
    return reach;
  }
  const reach = {
    product: false,
    scripts: new Set([file]),
    tests: new Set(),
  };
  const dataImport = CODE.test(file)
    ? null
    : new RegExp(
        `(?:\\bfrom\\s*|\\b(?:import|require)\\s*\\(\\s*)['"][^'"]*(?<![\\w.-])${literal(basename(file))}['"]`,
        'u'
      );
  const typeCarriers = new Set([file]);
  let first = true;
  let level = [file];
  while (level.length > 0) {
    const pattern = namePattern(level);
    const acceptLevel = pathMatcher(level);
    const carriers = level.filter((path) => typeCarriers.has(path));
    const carrierPattern = carriers.length > 0 ? namePattern(carriers) : null;
    const acceptCarrier = carriers.length > 0 ? pathMatcher(carriers) : null;
    const hits = hitsFor(level, pattern);
    const named = (hit) =>
      mentionsOutsideComments(join(root, hit), pattern, acceptLevel(hit));
    const importsData = (hit) => {
      try {
        return dataImport.test(readFileSync(join(root, hit), 'latin1'));
      } catch {
        return false;
      }
    };
    const namesCarrier = (hit) =>
      carrierPattern !== null &&
      mentionsOutsideComments(
        join(root, hit),
        carrierPattern,
        acceptCarrier(hit)
      );
    const carriesTypes = first && dataImport ? importsData : namesCarrier;
    level = [];
    for (const hit of hits) {
      if (TEST.test(hit)) {
        if (!reach.tests.has(hit) && named(hit)) {
          reach.tests.add(hit);
        }
      } else if (isToolingScript(hit)) {
        if (
          (hit === 'tooling/scripts/test-suite.mjs' ||
            hit === 'tooling/scripts/test-suite/test-suite-jobs.mjs') &&
          isTestSuiteNonRunnerSource(file)
        ) {
          continue;
        }
        if (typeCarriers.has(hit) || !named(hit)) continue;
        const fresh = !reach.scripts.has(hit);
        const carries = carriesTypes(hit);
        reach.scripts.add(hit);
        if (carries) typeCarriers.add(hit);
        if (fresh || carries) level.push(hit);
      } else if (
        !reach.product &&
        hit !== 'package.json' &&
        !isPrivateApp(hit) &&
        !isFormalInvariantScript(hit) &&
        !hit.startsWith('tooling/gauntlet/') &&
        (CODE.test(hit) || BUILD_CONFIG.test(hit))
      ) {
        reach.product = first ? named(hit) : carriesTypes(hit);
      }
    }
    first = false;
  }
  toolingReaches.set(file, reach);
  return reach;
};
export const reachesProduct = (file) => toolingReach(file)?.product ?? true;
// tsc, oxlint and the audits this rule gates read only scripts and JSON, so
// another file reaches them only once deleted, when code may still import it.
// A step that reads more, such as plite-docs, names those paths itself.
export const TYPED = /\.(?:[cm]?[jt]sx?|sh|json)$/u;
export const source = (files) =>
  files.some(
    (file) =>
      !isProse(file) &&
      !isPrivateApp(file) &&
      !FORMATTER_ONLY.has(file) &&
      (TYPED.test(file) || !existsSync(join(root, file))) &&
      reachesProduct(file)
  );
