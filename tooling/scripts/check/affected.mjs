import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { cpus, freemem } from 'node:os';
import { basename, dirname, join, matchesGlob, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TEST_FAST_IGNORE_PATTERNS,
  TEST_FILE_PATTERNS,
} from '../../config/test-suites.mjs';
import { packageTestFiles } from '../../entrypoints/entrypoint-turbo.mjs';
import { commonDir } from '../check-steps.mjs';
import { mentionsOutsideComments, storedGraph } from '../import-graph.mjs';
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
export const formatted = (files) =>
  files.some((file) => !unlinted(file) && !isPrivateApp(file));
export const CODE = /\.(?:[cm]?[jt]sx?|sh)$/u;
export const RESOLVER_CONFIG = /(?:^|\/)(?:tsconfig[^/]*|package)\.json$/u;
// Resolution never tries a prose extension, and an import that names one by
// its full path could not resolve before the file was added.
export const canRetargetImports = (files, retargeted) =>
  retargeted.some((file) => !PROSE.test(file)) ||
  touches(
    '.gitprivate',
    'tooling/scripts/import-graph-store.mjs',
    'tooling/scripts/import-graph.mjs',
    'tooling/scripts/private-files.mjs'
  )(files) ||
  files.some((file) => RESOLVER_CONFIG.test(file));
let runtimeImports;
const runtimeImportGraph = () => {
  if (runtimeImports) return runtimeImports;
  const real = realpathSync(root);
  const { resolveImport, save, valueSpecifiers } = storedGraph(
    join(commonDir(root), 'plate-imports'),
    real,
    { scope: 'formal-runtime' }
  );
  const edges = new Map();
  const edgesOf = (file) => {
    if (!edges.has(file)) {
      let specifiers = [];
      try {
        specifiers = valueSpecifiers(file);
      } catch {
        // Unparseable modules fail typecheck/tests directly.
      }
      edges.set(
        file,
        specifiers
          .map((specifier) => resolveImport(file, specifier))
          .filter(Boolean)
      );
    }
    return edges.get(file);
  };
  const closureOf = (entry) => {
    const seen = new Set();
    const pending = [entry];
    while (pending.length > 0) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      pending.push(...edgesOf(file));
    }
    return seen;
  };
  runtimeImports = { closureOf, real, save };
  return runtimeImports;
};
// A formal check is one Bun script under the source aliases, so a source file
// reaches it only through that script's runtime imports. A public checkout
// lacks the private scripts, and drops their steps before any runs.
export const runsScript = (script, ...paths) => {
  let closure;
  return (files, retargeted) => {
    if (
      canRetargetImports(
        files,
        retargeted.filter((file) => !TEST.test(file))
      )
    ) {
      return true;
    }
    if (touches(script, 'config/plite-source-aliases.ts', ...paths)(files)) {
      return true;
    }
    if (!closure) {
      const target = join(root, script);
      if (existsSync(target)) {
        const { closureOf, real } = runtimeImportGraph();
        closure = new Set(
          [...closureOf(join(real, script))].map((file) => relative(real, file))
        );
      } else {
        closure = new Set();
      }
    }
    return files.some((file) => closure.has(file));
  };
};
export const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const BUILD_CONFIG = /(?:^|\/)(?:package|turbo|tsconfig[\w.-]*)\.json$/u;
export const saveRuntimeImports = () => {
  runtimeImports?.save();
};

export const inTestSuite = (file) =>
  TEST_FILE_PATTERNS.some((pattern) => matchesGlob(file, pattern)) &&
  !TEST_FAST_IGNORE_PATTERNS.some((pattern) => matchesGlob(file, pattern));
const isToolingScript = (file) =>
  CODE.test(file) &&
  (file.startsWith('tooling/scripts/') ||
    file.startsWith('tooling/entrypoints/') ||
    file.startsWith('.agents/'));
const isAgentFile = (file) => file.startsWith('.agents/') && !isProse(file);

const CLASSIFIED = new RegExp(`(?:${CODE.source}|${BUILD_CONFIG.source})`, 'u');
let reachSources;
const sources = () =>
  (reachSources ??= trackedFiles(root, { untracked: true }).flatMap((file) => {
    if (file.startsWith('docs/') || !CLASSIFIED.test(file)) return [];
    try {
      return [{ bytes: readFileSync(join(root, file)), file, text: null }];
    } catch {
      return [];
    }
  }));
const latin1Text = (source) =>
  (source.text ??= source.bytes.toString('latin1'));
const DOTTED_TOKEN = /[\w.-]+\.[\w.-]+/gu;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const namePattern = (paths) =>
  new RegExp(
    `(?<![\\w.-])(?:${paths.map((path) => literal(basename(path))).join('|')})`,
    'u'
  );
let reachIndexCache;
const reachIndex = () => {
  if (reachIndexCache) return reachIndexCache;
  const tracked = trackedFiles(root, { untracked: true });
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
  for (const file of tracked) {
    if (file.startsWith('docs/') || !CLASSIFIED.test(file)) continue;
    let bytes;
    try {
      bytes = readFileSync(join(root, file));
    } catch {
      continue;
    }
    files.push(file);
    let text = null;
    const getText = () => (text ??= bytes.toString('latin1'));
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
// test-suite.mjs imports only usesMockModule from import-graph.mjs, which
// never reads import-graph-store.mjs or entrypoint dependency edges.
const TEST_SUITE_NON_RUNNER_SOURCES = new Set([
  'tooling/entrypoints/entrypoint-dag.mjs',
  'tooling/scripts/import-graph-store.mjs',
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
    const carriers = level.filter((path) => typeCarriers.has(path));
    const carrierPattern = carriers.length > 0 ? namePattern(carriers) : null;
    const hits = hitsFor(level, pattern);
    const named = (hit) => mentionsOutsideComments(join(root, hit), pattern);
    const importsData = (hit) => {
      try {
        return dataImport.test(readFileSync(join(root, hit), 'latin1'));
      } catch {
        return false;
      }
    };
    const namesCarrier = (hit) =>
      carrierPattern !== null &&
      mentionsOutsideComments(join(root, hit), carrierPattern);
    const carriesTypes = first && dataImport ? importsData : namesCarrier;
    level = [];
    for (const hit of hits) {
      if (TEST.test(hit)) {
        if (!reach.tests.has(hit) && named(hit)) {
          reach.tests.add(hit);
        }
      } else if (isToolingScript(hit)) {
        if (
          hit === 'tooling/scripts/test-suite.mjs' &&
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

// A change to one of these can reach every step, so --affected runs them all.
export const GLOBAL_PATHS = [
  'bunfig.toml',
  'config/',
  'package.json',
  'pnpm-workspace.yaml',
  'tooling/config/bunTestSetup.ts',
  'tooling/config/global.d.ts',
  'tooling/config/memoryCeiling.ts',
  'tooling/config/package.json',
  'tooling/config/test-suites.mjs',
  'tooling/config/tsconfig.base.json',
  'tooling/config/tsconfig.test.json',
  'tooling/config/withoutUnaskedIds.ts',
  'tsconfig.json',
  'turbo.json',
];

// pnpm-lock.yaml lists each workspace package's dependencies under
// `importers:` and the packages they resolve to under `packages:` and
// `snapshots:`. A change that edits only importers, and adds or drops whole
// resolved packages, reaches only those importers' manifests; any other
// change can reach every step.
export const LOCKFILE = 'pnpm-lock.yaml';
const RESOLVED = new Set(['packages', 'snapshots']);
const LOCKFILE_KEY = /^ *("[^"]*"|'(?:[^']|'')*'|[^\s"':][^:]*?):(?: |$)/u;
/** Each top-level key's entries, keyed by name, or null on a line it cannot read. */
const lockfileSections = (text) => {
  const sections = new Map();
  let entries = null;
  let entry = '';
  for (const line of text.split('\n')) {
    const top = /^\S/u.test(line);
    if (top || (entries && /^ {2}\S/u.test(line))) {
      const key = LOCKFILE_KEY.exec(line);
      if (!key) return null;
      const value = line.slice(key[0].length);
      entry = top ? '' : key[1];
      if (top) {
        entries = new Map();
        sections.set(key[1], entries);
      }
      entries.set(entry, value ? `${value}\n` : '');
    } else if (entries && line.trim()) {
      entries.set(entry, `${entries.get(entry)}${line}\n`);
    }
  }
  return sections;
};
const lockfileChange = (before, after) => {
  const [was, now] = [lockfileSections(before), lockfileSections(after)];
  if (!was || !now) return null;
  const manifests = [];
  for (const name of new Set([...was.keys(), ...now.keys()])) {
    const [a, b] = [was.get(name), now.get(name)];
    if (!a || !b) return null;
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      if (a.get(key) === b.get(key)) continue;
      if (name === 'importers' && key) {
        const dir = key.replace(/^'(.*)'$/u, '$1');
        manifests.push(dir === '.' ? 'package.json' : `${dir}/package.json`);
      } else if (!RESOLVED.has(name) || !key || a.has(key) === b.has(key)) {
        return null;
      }
    }
  }
  return manifests;
};
const lockfileChanges = new Map();
/** The manifests that lockfile changes reach, or null for every step. */
export const lockfileReach = (pairs) => {
  if (!pairs?.length) return null;
  const manifests = new Set();
  for (const [before, after] of pairs) {
    if (before === null || after === null) return null;
    let change = lockfileChanges.get(before)?.get(after);
    if (change === undefined) {
      change = lockfileChange(before, after);
      lockfileChanges.set(
        before,
        (lockfileChanges.get(before) ?? new Map()).set(after, change)
      );
    }
    if (change === null) return null;
    for (const manifest of change) manifests.add(manifest);
  }
  return [...manifests];
};

// ci-workflow.test.mjs lists tooling/scripts to find check scripts that no
// step runs, and plite-browser-shards.test.mjs lists apps/plite/tests/plite-browser
// to verify shard coverage, so both reach those folders without naming each file.
const CHECK_SCRIPT = /^tooling\/scripts\/(?:check-.*|.*-check)\.mjs$/u;
const PLITE_BROWSER_SPEC =
  /^apps\/plite\/tests\/plite-browser\/.*\.(?:spec|test)\.tsx?$/u;

export const packageDiff = () =>
  spawnSync(
    'bash',
    [
      '-c',
      'git diff --no-ext-diff -- packages; git ls-files --others --exclude-standard -- packages',
    ],
    { cwd: root, encoding: 'utf-8', maxBuffer: 1024 * 1024 * 256 }
  ).stdout;

// Steps run side by side within the worker share that land.mjs reserves for
// its checks. `cores` is how many of those slots a step occupies, default 1,
// passed to its command as CHECK_CORES. Two steps that name the
// same folder in `holds` never overlap, because one of them writes it. An
// `alone` step runs after every other step, one at a time, for the reason its
// value gives. Under --affected, the `quick` steps run first and the rest
// start only once every one of them passes, and no step starts after one
// fails, so a type, lint or citation error fails a landing before any slow
// step starts. Under --affected, which every landing runs, only the `land`
// steps run. Local CI runs every other step on next after landing. A formal
// check's `light` command runs a smaller bound of the same check, the one a
// session runs before a diff panel, and --light runs it in place of `run`.
// `light: true` marks a check whose gate already runs in under two minutes at
// its 90th percentile, so its light run is the gate.
let imports;
const importGraph = () => {
  if (imports) return imports;
  const real = realpathSync(root);
  const { moduleSpecifiers, resolveImport, save } = storedGraph(
    join(commonDir(root), 'plate-imports'),
    real
  );
  const edges = new Map();
  const edgesOf = (file) => {
    if (!edges.has(file)) {
      let specifiers = [];
      try {
        specifiers = moduleSpecifiers(file);
      } catch {
        // A file that does not parse has no imports to follow; typecheck and
        // the test that loads it report the parse error.
      }
      edges.set(
        file,
        specifiers
          .map((specifier) => resolveImport(file, specifier))
          .filter(Boolean)
      );
    }
    return edges.get(file);
  };
  imports = { edgesOf, real, save };
  return imports;
};
let testImporters;
const fastTestImporters = () => {
  if (testImporters) return testImporters;
  const { edgesOf, real, save } = importGraph();
  testImporters = new Map();
  for (const test of trackedFiles(root, { untracked: true }).filter(
    inTestSuite
  )) {
    const seen = new Set();
    const pending = [join(real, test)];
    while (pending.length > 0) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      pending.push(...edgesOf(file));
    }
    for (const file of seen) {
      const loaded = relative(real, file);
      if (!testImporters.has(loaded)) testImporters.set(loaded, new Set());
      testImporters.get(loaded).add(test);
    }
  }
  save();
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
  /^(?:apps\/(?:plite|www)\/scripts|tooling\/(?:device|oxlint))\//u;
let scriptDirImporters;
const scriptDirTests = (file) => {
  if (!scriptDirImporters) {
    const { edgesOf, real, save } = importGraph();
    scriptDirImporters = new Map();
    const scripts = trackedFiles(root, { untracked: true }).filter(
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
        const rel = relative(real, loaded);
        if (!SCRIPT_TEST_DIR.test(rel)) continue;
        if (!scriptDirImporters.has(rel)) {
          scriptDirImporters.set(rel, new Set());
        }
        scriptDirImporters.get(rel).add(script);
      }
    }
    save();
  }
  const scripts = scriptDirImporters.get(file) ?? new Set([file]);
  return [...new Set([...scripts].flatMap((script) => namingTests(script)))];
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
export const reachesTestsDetail = (files) => {
  if (reachesTestsDetailCache.has(files)) {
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
      const detail = { fallback: 'missing-file', tests: null };
      reachesTestsDetailCache.set(files, detail);
      return detail;
    }
    if (TEST_BUILD_CONFIG.test(file)) {
      const detail = { fallback: 'build-config', tests: null };
      reachesTestsDetailCache.set(files, detail);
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
      ...(PLITE_BROWSER_SPEC.test(file)
        ? ['tooling/scripts/plite-browser-shards.test.mjs']
        : []),
    ].filter(inTestSuite)) {
      matched.add(test);
    }
  }
  const detail = {
    fallback: null,
    tests: [...matched].filter((test) => existsSync(join(root, test))),
  };
  reachesTestsDetailCache.set(files, detail);
  return detail;
};
export const reachesTests = (files) => {
  const detail = reachesTestsDetail(files);
  return detail.fallback ? true : detail.tests;
};

const PACKAGE_ROOT_BARRELS = new Set([
  'packages/platejs/src/core.tsx',
  'packages/platejs/src/facade.ts',
  'packages/platejs/src/index.ts',
  'packages/platejs/src/index.tsx',
  'packages/platejs/src/react/core.tsx',
  'packages/platejs/src/react/index.tsx',
  'packages/plitejs/src/index.ts',
  'packages/test/src/index.ts',
]);
const PACKAGE_BARREL_RE = /(?:^|\/)index\.[cm]?[jt]sx?$/u;
const MAX_PACKAGE_TEST_DEPTH = 3;
const MAX_NON_BARREL_HUB_FANOUT = 60;
const MAX_TEST_HELPER_FANOUT = 5;
const MAX_TRANSITIVE_PER_FILE = 25;
const MAX_TRANSITIVE_TOTAL = 80;

const isPackageTestHelper = (file, tests) =>
  /\/(?:test|__tests__)\//u.test(file) && !tests.has(file);

const PLITE_AREA_RE = /^packages\/plitejs\/src\/([^/]+)\//u;

const testOwnsModule = (test, mod) => {
  if (dirname(test) === dirname(mod)) return true;
  const pliteArea = PLITE_AREA_RE.exec(mod);
  return Boolean(
    pliteArea && test.startsWith(`packages/plitejs/test/${pliteArea[1]}`)
  );
};

let packageGraphCache;
const packageTestGraph = () => {
  if (packageGraphCache) return packageGraphCache;
  const { edgesOf, real, save } = importGraph();
  const tests = new Set();
  for (const [test, { browser }] of packageTestFiles()) {
    if (!browser) tests.add(test);
  }
  const directTests = new Map();
  const reverseEdges = new Map();
  const seen = new Set();
  const pending = [...tests].map((test) => join(real, test));
  while (pending.length > 0) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    const currentRel = relative(real, current);
    const isTest = tests.has(currentRel);
    for (const dep of edgesOf(current)) {
      const depRel = relative(real, dep);
      if (!reverseEdges.has(depRel)) reverseEdges.set(depRel, new Set());
      reverseEdges.get(depRel).add(currentRel);
      if (isTest) {
        if (!directTests.has(depRel)) directTests.set(depRel, new Set());
        directTests.get(depRel).add(currentRel);
      }
      if (!seen.has(dep)) pending.push(dep);
    }
  }
  save();
  packageGraphCache = { directTests, reverseEdges, tests };
  return packageGraphCache;
};

export const directPackageImporters = (file) => [
  ...(packageTestGraph().reverseEdges.get(file) ?? []),
];

export const directPackageTestImporters = (files) => {
  if (!files.some((file) => file.startsWith('packages/'))) return [];
  const { directTests, reverseEdges, tests } = packageTestGraph();
  const direct = new Set();
  const groups = [];

  for (const file of files) {
    if (!file.startsWith('packages/')) continue;
    if (tests.has(file)) {
      direct.add(file);
      continue;
    }
    const fileDirect = directTests.get(file);
    if (fileDirect) {
      for (const test of fileDirect) direct.add(test);
    }
    const directCount = fileDirect?.size ?? 0;

    // 1-hop test helpers count as direct test bridges (e.g. root barrels),
    // except for narrow 1-3 direct-test files so they keep their narrow slow cap.
    const found = new Map();
    const record = (test, depth, ownerDepth) => {
      const owned = ownerDepth < Infinity;
      const prev = found.get(test);
      if (
        !prev ||
        (owned && !prev.owned) ||
        (owned === prev.owned &&
          (depth < prev.depth ||
            (depth === prev.depth && ownerDepth < prev.ownerDepth)))
      ) {
        found.set(test, { depth, owned, ownerDepth });
      }
    };
    if (directCount === 0 || directCount > 3) {
      for (const importer of reverseEdges.get(file) ?? []) {
        if (!isPackageTestHelper(importer, tests)) continue;
        const helperTests = directTests.get(importer);
        if (!helperTests || helperTests.size > MAX_TEST_HELPER_FANOUT) continue;
        for (const test of helperTests) {
          record(test, 2, 0);
        }
      }
    }

    // Files with 1-3 direct tests stay narrow so package-tests.mjs can apply
    // its narrow direct-importer slow cap without transitive fanout noise.
    // Blind-spot files (0 direct tests) expand up to depth 3; broad core files
    // (>3 direct tests) add only depth-2 owning tests so root/hub changes stay bounded.
    if (
      !PACKAGE_ROOT_BARRELS.has(file) &&
      (directCount === 0 || directCount > 3)
    ) {
      const maxDepth = directCount === 0 ? MAX_PACKAGE_TEST_DEPTH : 2;
      const visited = new Set([file]);
      const ownerDirs = new Map([[dirname(file), 0]]);
      const ownerAreas = new Map();
      const fileArea = PLITE_AREA_RE.exec(file)?.[1];
      if (fileArea) ownerAreas.set(fileArea, 0);
      const knownOwnerDepth = (test) => {
        let best = ownerDirs.get(dirname(test)) ?? Infinity;
        for (const [area, areaDepth] of ownerAreas) {
          if (
            areaDepth < best &&
            test.startsWith(`packages/plitejs/test/${area}`)
          ) {
            best = areaDepth;
          }
        }
        return best;
      };
      let frontier = [file];
      for (
        let depth = 1;
        depth <= maxDepth && frontier.length > 0;
        depth += 1
      ) {
        const next = [];
        for (const node of frontier) {
          const importers = reverseEdges.get(node);
          if (!importers) continue;
          const isIntermediate = depth >= 2;
          const helper = isPackageTestHelper(node, tests);
          const restrictToOwners =
            isIntermediate &&
            !helper &&
            (PACKAGE_BARREL_RE.test(node) ||
              importers.size > MAX_NON_BARREL_HUB_FANOUT);
          for (const importer of importers) {
            if (tests.has(importer)) {
              let ownerDepth = Infinity;
              if (testOwnsModule(importer, file)) {
                ownerDepth = 0;
              } else {
                const known = knownOwnerDepth(importer);
                if (helper || testOwnsModule(importer, node)) {
                  ownerDepth = Math.min(depth - 1, known);
                } else if (!restrictToOwners) {
                  ownerDepth = known;
                }
              }
              const owned = ownerDepth < Infinity;
              if (
                (restrictToOwners || (directCount > 3 && depth === 2)) &&
                !owned
              ) {
                continue;
              }
              record(importer, depth, ownerDepth);
            } else if (!visited.has(importer) && !restrictToOwners) {
              visited.add(importer);
              if (PACKAGE_ROOT_BARRELS.has(importer)) continue;
              next.push(importer);
            }
          }
        }
        for (const mod of next) {
          if (PACKAGE_BARREL_RE.test(mod)) continue;
          const dir = dirname(mod);
          if (!ownerDirs.has(dir)) ownerDirs.set(dir, depth);
          const area = PLITE_AREA_RE.exec(mod)?.[1];
          if (area && !ownerAreas.has(area)) ownerAreas.set(area, depth);
        }
        frontier = next;
      }
    }

    const candidates = [...found.entries()]
      .filter(([test]) => !direct.has(test))
      .map(([test, info]) => ({ ...info, test }))
      .sort(
        (a, b) =>
          Number(b.owned) - Number(a.owned) ||
          a.depth - b.depth ||
          a.ownerDepth - b.ownerDepth ||
          a.test.localeCompare(b.test)
      )
      .slice(0, MAX_TRANSITIVE_PER_FILE);

    if (candidates.length > 0) {
      groups.push({ blindSpot: directCount === 0, candidates });
    }
  }

  // Round-robin across files (blind-spot files first) so broad edits never
  // starve zero-direct-coverage modules under the transitive cap.
  const orderedGroups = [
    ...groups.filter((group) => group.blindSpot),
    ...groups.filter((group) => !group.blindSpot),
  ];
  const transitive = new Set();
  for (
    let index = 0;
    index < MAX_TRANSITIVE_PER_FILE && transitive.size < MAX_TRANSITIVE_TOTAL;
    index += 1
  ) {
    for (const group of orderedGroups) {
      if (transitive.size >= MAX_TRANSITIVE_TOTAL) break;
      const item = group.candidates[index];
      if (!item || direct.has(item.test) || transitive.has(item.test)) continue;
      transitive.add(item.test);
    }
  }

  return [...new Set([...direct, ...transitive])].sort((a, b) =>
    a.localeCompare(b)
  );
};

const GIB = 1024 ** 3;
const COMPACT_FAILURE_RE = /\bFAIL\b|\(fail\)|error TS\d+|Error:/u;

const getAvailableRamBytes = () => {
  if (process.platform === 'linux') {
    try {
      const meminfo = readFileSync('/proc/meminfo', 'utf-8');
      const match = /^MemAvailable:\s+(\d+)\s+kB$/mu.exec(meminfo);
      if (match) return Number(match[1]) * 1024;
    } catch {
      // Fall back to os.freemem().
    }
  }
  if (process.platform === 'darwin') {
    try {
      const out = spawnSync('vm_stat', [], {
        encoding: 'utf-8',
        timeout: 1000,
      }).stdout;
      const pageSizeMatch = /page size of (\d+) bytes/u.exec(out);
      if (pageSizeMatch) {
        const pageSize = Number(pageSizeMatch[1]);
        const countOf = (label) => {
          const match = new RegExp(`^${label}:\\s+(\\d+)\\.$`, 'mu').exec(out);
          return match ? Number(match[1]) : 0;
        };
        const reclaimablePages =
          countOf('Pages free') +
          countOf('Pages inactive') +
          countOf('Pages speculative') +
          countOf('Pages purgeable');
        if (reclaimablePages > 0) return reclaimablePages * pageSize;
      }
    } catch {
      // Fall back to os.freemem().
    }
  }
  return freemem();
};

/**
 * Cap parallel check steps by both CPU cores and available RAM (6 GiB per worker)
 * with floor 1, while honoring explicit `--jobs` / `CHECK_JOBS` / `CHECK_CORES` overrides.
 */
export const computeCheckConcurrency = ({
  availRamBytes = getAvailableRamBytes(),
  cpuCount = cpus().length,
  env = process.env,
  jobs,
} = {}) => {
  if (jobs !== undefined && jobs !== null) {
    const parsed = Number(jobs);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error(
        `Invalid --jobs value "${jobs}" (expected positive integer).`
      );
    }
    return parsed;
  }
  for (const key of ['CHECK_JOBS', 'CHECK_CORES']) {
    const raw = env[key];
    if (raw !== undefined && String(raw).trim() !== '') {
      const parsed = Number(raw);
      if (Number.isInteger(parsed) && parsed >= 1) return parsed;
    }
  }
  return Math.max(
    1,
    Math.min(Math.floor(cpuCount / 2), Math.floor(availRamBytes / (6 * GIB)))
  );
};

/**
 * Trim a failing step's output to a focused ~40-line window centered around
 * the first `FAIL`, `(fail)`, `error TS`, or `Error:` line (or the tail if none match).
 */
export const formatCompactFailureOutput = (
  logOutput,
  { windowLines = 40 } = {}
) => {
  if (!logOutput) return '';
  const normalized = logOutput.replace(/\r\n/gu, '\n');
  const hadTrailingNewline = normalized.endsWith('\n');
  const lines = hadTrailingNewline
    ? normalized.slice(0, -1).split('\n')
    : normalized.split('\n');
  if (lines.length <= windowLines) return logOutput;

  const matchIndex = lines.findIndex((line) => COMPACT_FAILURE_RE.test(line));
  const start =
    matchIndex === -1
      ? Math.max(0, lines.length - windowLines)
      : Math.max(
          0,
          Math.min(
            matchIndex - Math.floor(windowLines / 2),
            lines.length - windowLines
          )
        );
  const end = Math.min(lines.length, start + windowLines);
  const out = [];
  if (start > 0) {
    out.push(`... (${start} lines omitted above)`);
  }
  out.push(...lines.slice(start, end));
  if (end < lines.length) {
    out.push(`... (${lines.length - end} lines omitted below)`);
  }
  return `${out.join('\n')}\n`;
};

export const invariantStep = (step) => {
  const { name } = step;
  const out = {
    ...step,
    ...(!Object.hasOwn(step, 'private') ? { private: true } : {}),
    run: Object.hasOwn(step, 'run') ? step.run : `pnpm check:${name}`,
    ...(!Object.hasOwn(step, 'light')
      ? { light: `pnpm check:${name} --light` }
      : {}),
    key: Object.hasOwn(step, 'key') ? step.key : [],
  };
  if (out.private === false) delete out.private;
  if (out.light === false) delete out.light;
  return out;
};
