import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { constants as osConstants, cpus, loadavg, tmpdir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  matchesGlob,
  relative,
  resolve,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import {
  TEST_TIMEOUT_MS,
  TEST_FAST_IGNORE_PATTERNS,
  TEST_FILE_PATTERNS,
} from '../config/test-suites.mjs';
import {
  entrypointDags,
  entrypointTaskPartition,
} from '../entrypoints/entrypoint-dag.mjs';
import {
  classifyPackageFile,
  getPackageRuntimeTestFiles,
  packageTestFiles,
} from '../entrypoints/entrypoint-turbo.mjs';
import { freshRun, openCache } from './check-cache.mjs';
import {
  commonDir,
  ensureStandaloneLockfiles,
  installLockfile,
  INTERRUPTED,
  lockfileInstalled,
  stepLogger,
  typicalSeconds,
} from './check-steps.mjs';
import { mentionsOutsideComments, storedGraph } from './import-graph.mjs';
import {
  PLATEJS_TEST_SHARD_NAMES,
  PLATEJS_TEST_SHARDS,
} from './platejs-test-shards.mjs';
import {
  PLITE_BROWSER_SHARDS,
  shardAffected,
} from './plite-browser-shards.mjs';
import {
  PLITEJS_TEST_SHARD_NAMES,
  PLITEJS_TEST_SHARDS,
} from './plitejs-test-shards.mjs';
import {
  changedSince,
  hasPrivateHalf,
  trackedFiles,
} from './private-files.mjs';
import { failureFile, failuresOf } from './step-failures.mjs';
import { TEST_SLOW_SHARDS, testSlowShardOf } from './test-slow-shards.mjs';
import { workerBudget } from './worker-budget.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

const touches =
  (...prefixes) =>
  (files) =>
    files.some((file) => prefixes.some((prefix) => file.startsWith(prefix)));
const matches = (path, file) =>
  path.endsWith('/') ? file.startsWith(path) : file === path;

const UNLINTED_PATHS = [
  '.agents/',
  '.claude/',
  '.codex/',
  'AGENTS.md',
  'docs/',
  'skills/',
];
const PROSE = /\.(?:md|mdc|tsv)$/u;
const unlinted = (file) =>
  PROSE.test(file) && UNLINTED_PATHS.some((path) => matches(path, file));
export const isProse = (file) =>
  PROSE.test(file) && (!file.includes('/') || unlinted(file));
const FORMATTER_ONLY = new Set(['skills-lock.json']);
const isPrivateApp = (file) => file.startsWith('private-apps/');
const formatted = (files) =>
  files.some((file) => !unlinted(file) && !isPrivateApp(file));
const CODE = /\.(?:[cm]?[jt]sx?|sh)$/u;
const RESOLVER_CONFIG = /(?:^|\/)(?:tsconfig[^/]*|package)\.json$/u;
// Resolution never tries a prose extension, and an import that names one by
// its full path could not resolve before the file was added.
const canRetargetImports = (files, retargeted) =>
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
const runsScript = (script, ...paths) => {
  let closure;
  return (files, retargeted) => {
    if (canRetargetImports(files, retargeted)) return true;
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
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const BUILD_CONFIG = /(?:^|\/)(?:package|turbo|tsconfig[\w.-]*)\.json$/u;
const isPackageCodeOrConfig = (pkg) => (file) =>
  file.startsWith(`packages/${pkg}/`) &&
  !file.startsWith(`packages/${pkg}/test/`) &&
  !TEST.test(file) &&
  !PROSE.test(file);
const turboPackageTestCommand = (filter, fallbackCores) =>
  `pnpm turbo run test --filter=${filter} --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
const SHARED_PLITEJS_PREFIXES = [
  'packages/plitejs/package.json',
  'packages/plitejs/turbo.json',
  'tooling/entrypoints/',
  'tooling/scripts/plitejs-test-shards.mjs',
  'tooling/scripts/run-entrypoint-package-task.mjs',
  'tooling/scripts/run-entrypoint-task.mjs',
];
const plitejsShardCommand = (shard, fallbackCores = shard.cores) => {
  if (shard.vitestShard) {
    return `VITEST_SHARD=${shard.vitestShard} node tooling/scripts/run-entrypoint-task.mjs test plitejs ${shard.partitions.join(',')}`;
  }
  const tasks = shard.partitions
    .filter(
      (partition) => getPackageRuntimeTestFiles('plitejs', partition).length > 0
    )
    .map((partition) => `test:partition:${partition}`);
  return `pnpm turbo run ${tasks.join(' ')} --filter=plitejs --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
};
const plitejsShardAffected = (shard) => {
  const ownedPartitions = new Set(shard.partitions);
  return (files) =>
    files.some((file) => {
      if (SHARED_PLITEJS_PREFIXES.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (shard.extraOwns.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (
        shard.ownsPackageManifests &&
        /^packages\/[^/]+\/(?:package\.json|README\.md|Readme\.md)$/u.test(file)
      ) {
        return true;
      }
      if (!file.startsWith('packages/plitejs/') || PROSE.test(file)) {
        return false;
      }
      if (
        file.startsWith('packages/plitejs/scripts/') ||
        file.startsWith('packages/plitejs/type-tests/')
      ) {
        return false;
      }
      if (file.startsWith('packages/plitejs/test/') && TEST.test(file)) {
        const entrypoint = classifyPackageFile('plitejs', join(root, file));
        return ownedPartitions.has(
          entrypointTaskPartition('plitejs', entrypoint)
        );
      }
      return true;
    });
};
const SHARED_PLATEJS_PREFIXES = [
  'packages/platejs/package.json',
  'packages/platejs/turbo.json',
  'packages/test/package.json',
  'tooling/entrypoints/',
  'tooling/scripts/platejs-test-shards.mjs',
  'tooling/scripts/run-entrypoint-package-task.mjs',
  'tooling/scripts/run-entrypoint-task.mjs',
];
const platejsShardDependencyEntrypoints = (shard) => {
  const { entrypoints, taskPartitions } = entrypointDags.platejs;
  const reached = new Set();
  const queue = shard.partitions.flatMap(
    (partition) => taskPartitions[partition] ?? []
  );
  while (queue.length > 0) {
    const ep = queue.pop();
    if (reached.has(ep)) continue;
    reached.add(ep);
    for (const dep of entrypoints[ep]?.dependencies ?? []) {
      queue.push(dep);
    }
  }
  return reached;
};
const platejsShardCommand = (shard, fallbackCores = shard.cores) => {
  const tasks = shard.partitions
    .filter(
      (partition) => getPackageRuntimeTestFiles('platejs', partition).length > 0
    )
    .map((partition) => `test:partition:${partition}`);
  return `pnpm turbo run ${tasks.join(' ')} --filter=platejs --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
};
const platejsShardAffected = (shard) => {
  const ownedPartitions = new Set(shard.partitions);
  const dependencyEntrypoints = platejsShardDependencyEntrypoints(shard);
  const isPlitejsSource = isPackageCodeOrConfig('plitejs');
  return (files) =>
    files.some((file) => {
      if (isPlitejsSource(file)) return true;
      if (SHARED_PLATEJS_PREFIXES.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (shard.extraOwns.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (!file.startsWith('packages/platejs/') || PROSE.test(file)) {
        return false;
      }
      if (
        file.startsWith('packages/platejs/src/') ||
        file.startsWith('packages/platejs/test/')
      ) {
        const entrypoint = classifyPackageFile('platejs', join(root, file));
        if (TEST.test(file)) {
          return ownedPartitions.has(
            entrypointTaskPartition('platejs', entrypoint)
          );
        }
        return dependencyEntrypoints.has(entrypoint);
      }
      if (
        file.startsWith('packages/platejs/scripts/') ||
        file.startsWith('packages/platejs/type-tests/')
      ) {
        return false;
      }
      return true;
    });
};
const inTestSuite = (file) =>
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
const toolingReaches = new Map();
const toolingReach = (file) => {
  if (!isToolingScript(file) && !isAgentFile(file)) return null;
  if (toolingReaches.has(file)) return toolingReaches.get(file);
  const reach = {
    product: false,
    scripts: new Set([file]),
    tests: new Set(TEST.test(file) ? [file] : []),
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
const reachesProduct = (file) => toolingReach(file)?.product ?? true;
// tsc, oxlint and the audits this rule gates read only scripts and JSON, so
// another file reaches them only once deleted, when code may still import it.
// A step that reads more, such as plite-docs, names those paths itself.
const TYPED = /\.(?:[cm]?[jt]sx?|sh|json)$/u;
const source = (files) =>
  files.some(
    (file) =>
      !isProse(file) &&
      !isPrivateApp(file) &&
      !FORMATTER_ONLY.has(file) &&
      (TYPED.test(file) || !existsSync(join(root, file))) &&
      reachesProduct(file)
  );

// A change to one of these can reach every step, so --affected runs them all.
const GLOBAL_PATHS = [
  'bunfig.toml',
  'config/',
  'package.json',
  'pnpm-workspace.yaml',
  'tooling/config/',
  'tsconfig.json',
  'turbo.json',
];

// pnpm-lock.yaml lists each workspace package's dependencies under
// `importers:` and the packages they resolve to under `packages:` and
// `snapshots:`. A change that edits only importers, and adds or drops whole
// resolved packages, reaches only those importers' manifests; any other
// change can reach every step.
const LOCKFILE = 'pnpm-lock.yaml';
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
const lockfileReach = (pairs) => {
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

const packageDiff = () =>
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
const reachesTestsDetailCache = new WeakMap();
const reachesTestsDetail = (files) => {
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
    if (BUILD_CONFIG.test(file)) {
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
const reachesTests = (files) => {
  const detail = reachesTestsDetail(files);
  return detail.fallback ? true : detail.tests;
};

let packageTestImports;
const directPackageTestImporters = (files) => {
  if (!packageTestImports) {
    const { edgesOf, real, save } = importGraph();
    packageTestImports = new Map();
    for (const [test, { browser }] of packageTestFiles()) {
      if (browser) continue;
      for (const file of [
        test,
        ...edgesOf(join(real, test)).map((loaded) => relative(real, loaded)),
      ]) {
        if (!packageTestImports.has(file)) {
          packageTestImports.set(file, new Set());
        }
        packageTestImports.get(file).add(test);
      }
    }
    save();
  }
  return [
    ...new Set(
      files.flatMap((file) => [...(packageTestImports.get(file) ?? [])])
    ),
  ].sort((a, b) => a.localeCompare(b));
};

const OXLINT_IGNORED_PREFIXES = [
  '.agents/',
  '.changeset/',
  '.claude/',
  '.codex/',
  'apps/www/public/',
  'apps/www/src/__registry__/',
  'apps/www/src/components/ui/',
  'benchmarks/slate-v2/donor/',
  'content/',
  'docs/',
  'private-apps/',
  'skills/',
  'templates/',
  'tooling/plite/donor/',
  'tooling/scripts/__fixtures__/load-trace/',
];
const isOxlintIgnored = (file) =>
  isProse(file) ||
  FORMATTER_ONLY.has(file) ||
  OXLINT_IGNORED_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
  /^apps\/www\/src\/registry\/bases\/[^/]+\/ui\//u.test(file);
const isLintTypeAwareGlobal = (file) =>
  !file.includes('/') ||
  file === 'oxlint.config.ts' ||
  file.startsWith('tooling/oxlint/') ||
  file.startsWith('tooling/config/') ||
  file.startsWith('config/') ||
  file.startsWith('tooling/entrypoints/') ||
  RESOLVER_CONFIG.test(file) ||
  /\.d\.[cm]?ts$/u.test(file);
const collapseTargetPaths = (targets) => {
  const sorted = [...targets].sort((a, b) => a.localeCompare(b));
  const kept = [];
  for (const target of sorted) {
    if (
      kept.some(
        (parent) => target === parent || target.startsWith(`${parent}/`)
      )
    ) {
      continue;
    }
    kept.push(target);
  }
  return kept;
};
const lintTypeAwareAffected = (files, retargeted = []) => {
  const relevant = files.filter(
    (file) =>
      !isOxlintIgnored(file) &&
      (TYPED.test(file) || !existsSync(join(root, file))) &&
      reachesProduct(file)
  );
  if (relevant.length === 0) return [];
  if (
    retargeted.some(
      (file) => !isOxlintIgnored(file) && isLintTypeAwareGlobal(file)
    ) ||
    relevant.some(isLintTypeAwareGlobal)
  ) {
    return true;
  }
  const targets = new Set();
  for (const file of relevant) {
    if (file.startsWith('packages/plitejs/src/') && !TEST.test(file)) {
      return true;
    }
    if (TEST.test(file) && existsSync(join(root, file))) {
      targets.add(file);
      continue;
    }
    if (file.startsWith('apps/www/tests/')) {
      targets.add('apps/www/tests');
    } else if (file.startsWith('apps/www/scripts/')) {
      targets.add(
        file === 'apps/www/scripts/page-load.ts'
          ? 'apps/www'
          : 'apps/www/scripts'
      );
    } else if (file.startsWith('apps/www/')) {
      targets.add('apps/www');
    } else if (file.startsWith('apps/plite/')) {
      targets.add('apps/plite');
    } else if (file.startsWith('packages/plitejs/')) {
      targets.add('packages/plitejs');
    } else if (file.startsWith('packages/platejs/src/') && !TEST.test(file)) {
      targets.add('packages/platejs');
      targets.add('packages/cli');
      targets.add('packages/test');
      targets.add('apps/www');
      targets.add('apps/plite');
    } else if (file.startsWith('packages/platejs/')) {
      targets.add('packages/platejs');
    } else if (file.startsWith('packages/cli/')) {
      targets.add('packages/cli');
    } else if (file.startsWith('packages/test/')) {
      targets.add('packages/test');
      targets.add('packages/platejs');
      targets.add('packages/plitejs');
      targets.add('apps/plite');
      targets.add('apps/www');
    } else if (file.startsWith('tooling/')) {
      targets.add('tooling');
      if (
        file === 'tooling/scripts/docs-sources.mjs' ||
        file === 'tooling/scripts/finding-baseline.mjs'
      ) {
        targets.add('apps/www/scripts');
      }
    } else if (file.startsWith('benchmarks/')) {
      targets.add('benchmarks');
    } else if (file.startsWith('api/')) {
      targets.add('api');
    } else if (file.startsWith('business/')) {
      targets.add('business');
    } else {
      return true;
    }
  }
  return collapseTargetPaths(targets);
};
const WWW_BUILD_SCRIPTS = new Set([
  'apps/www/scripts/build-next.mjs',
  'apps/www/scripts/build-registry.mts',
  'apps/www/scripts/check-page-load.mts',
  'apps/www/scripts/create-preview-trees.mts',
  'apps/www/scripts/ensure-registry.mjs',
  'apps/www/scripts/icon-names.mts',
  'apps/www/scripts/icon-placeholders.mts',
  'apps/www/scripts/lucide-icons.mts',
  'apps/www/scripts/page-load.ts',
  'apps/www/scripts/registry-build-publication.mts',
  'apps/www/scripts/registry-build-targets.mts',
  'apps/www/scripts/registry-cache.mjs',
  'apps/www/scripts/registry-imports.mts',
  'apps/www/scripts/registry-index.mts',
  'apps/www/scripts/registry-package-dependencies.mts',
  'apps/www/scripts/registry-style-materializer.mts',
  'apps/www/scripts/registry-style-transform.mts',
  'apps/www/scripts/tsconfig.scripts.json',
  'apps/www/scripts/vendored-shadcn.mts',
]);
const WWW_BUILD_TOOLING_SCRIPTS = new Set([
  'tooling/scripts/check-package-build-artifacts.mjs',
  'tooling/scripts/check-package-declaration-brands.mjs',
  'tooling/scripts/finalize-plate-declarations.mjs',
  'tooling/scripts/fix-declaration-specifiers.mjs',
  'tooling/scripts/plite-internal-symbols.mjs',
]);
const wwwBuildAffected = (files) =>
  files.some((file) => {
    if (
      TEST.test(file) ||
      /(?:^|\/)(?:__snapshots__|__tests__|__deferred__)\//u.test(file)
    ) {
      return false;
    }
    if (file.startsWith('apps/www/')) {
      if (
        file.startsWith('apps/www/tests/') ||
        /^apps\/www\/playwright[^/]*\.config\.ts$/u.test(file)
      ) {
        return false;
      }
      if (file.startsWith('apps/www/scripts/')) {
        return WWW_BUILD_SCRIPTS.has(file);
      }
      return !PROSE.test(file);
    }
    if (
      file.startsWith('content/') ||
      file.startsWith('skills/plate/') ||
      file.startsWith('tooling/entrypoints/')
    ) {
      return true;
    }
    if (WWW_BUILD_TOOLING_SCRIPTS.has(file)) {
      return true;
    }
    if (
      isPackageCodeOrConfig('plitejs')(file) ||
      isPackageCodeOrConfig('platejs')(file) ||
      isPackageCodeOrConfig('cli')(file) ||
      isPackageCodeOrConfig('test')(file)
    ) {
      return (
        !file.startsWith('packages/plitejs/scripts/') &&
        !file.startsWith('packages/plitejs/type-tests/') &&
        !file.startsWith('packages/platejs/scripts/') &&
        !file.startsWith('packages/platejs/type-tests/')
      );
    }
    return false;
  });

const PRIVATE_TEMPLATE_TYPECHECK_PREFIXES = [
  'packages/plitejs/src/authored/',
  'packages/plitejs/src/diff/',
  'packages/platejs/src/authored/',
  'packages/platejs/src/react/authored/',
  'packages/platejs/src/diff/',
  'packages/platejs/src/features/comments/',
  'packages/platejs/src/react/features/comments/',
  'packages/platejs/src/suggestion/',
  'packages/platejs/src/comment/',
];
const PRIVATE_TEMPLATE_MIRRORED_REGISTRY =
  /^apps\/www\/src\/registry\/(?:components\/editor\/(?:comment|diff|discussion|floating-discussion|mobile-diff|suggestion|voice-suggestions)|lib\/inline-suggestion)/u;
const privateTemplatesTypecheckAffected = (files) =>
  files.some(
    (file) =>
      !TEST.test(file) &&
      !file.includes('/__tests__/') &&
      (PRIVATE_TEMPLATE_TYPECHECK_PREFIXES.some((prefix) =>
        file.startsWith(prefix)
      ) ||
        PRIVATE_TEMPLATE_MIRRORED_REGISTRY.test(file))
  );

export const steps = [
  {
    name: 'lint',
    quick: true,
    run: 'pnpm lint',
    fix: 'pnpm lint:fix',
    invariant: 'Source and config files pass Ultracite Oxfmt and Oxlint.',
    affected: formatted,
    key: ['date'],
    filesOnly: true,
    standaloneLockfiles: true,
  },
  {
    name: 'lint-type-aware',
    cores: 2,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
      'apps/www/.next',
      'apps/www/.source',
      'apps/www/.registry-build',
      'apps/plite/.next',
    ],
    run: 'pnpm lint:type-aware',
    scopedRun:
      'pnpm exec oxlint --disable-nested-config --type-aware --threads=2 --report-unused-disable-directives-severity=error',
    fix: 'Fix reported type-aware Oxlint errors and rerun pnpm lint:type-aware',
    invariant:
      'Type-aware Oxlint rules pass across built workspace declarations.',
    affected: lintTypeAwareAffected,
    key: ['date'],
    filesOnly: true,
    standaloneLockfiles: true,
  },
  {
    name: 'lint-baseline',
    quick: true,
    run: 'node tooling/oxlint/plate-baseline.mjs --check',
    fix: 'pnpm lint:baseline',
    invariant:
      'plate/* Oxlint findings match the shrink-only baseline (fix new findings or run pnpm lint:baseline after clearing existing ones).',
    affected: source,
    key: ['date'],
    standaloneLockfiles: true,
  },
  {
    name: 'typecheck',
    land: true,
    quick: true,
    cores: 3,
    run: 'pnpm typecheck && node tooling/scripts/check-source-declaration-leaks.mjs',
    fix: 'Fix TypeScript errors or delete leaked .d.ts files under packages/*/src',
    invariant:
      'Workspace TypeScript compiles cleanly with no generated declarations leaked into package source.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    // tsc reads the route types in the ignored apps/plite/.next/types, so the
    // step clears stale route types and writes them from the app's source first.
    name: 'plite-app-typecheck',
    quick: true,
    holds: ['apps/plite/.next'],
    run: 'pnpm exec rimraf apps/plite/.next/types && pnpm --filter plite exec next typegen && pnpm --filter plite typecheck',
    fix: 'Fix TypeScript errors in apps/plite and rerun pnpm check plite-app-typecheck',
    invariant: 'apps/plite typechecks against fresh Next route types.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'plite-device-typecheck',
    quick: true,
    private: true,
    run: 'pnpm --filter plite typecheck:device',
    fix: 'Fix TypeScript errors in apps/plite device tests and rerun pnpm --filter plite typecheck:device',
    invariant: 'apps/plite device test harness typechecks cleanly.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'type-tests',
    quick: true,
    private: true,
    run: 'pnpm test:types',
    fix: 'Fix public type regressions in packages/*/type-tests and rerun pnpm test:types',
    invariant:
      'Public type contracts (including plite-rebound-contracts.tsx) compile and reject invalid calls.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'test',
    land: true,
    cores: 4,
    holds: ['apps/www/.source'],
    private: true,
    run: 'pnpm test:fast',
    key: [],
    affected: reachesTests,
  },
  ...TEST_SLOW_SHARDS.map((shard) => ({
    name: shard.name,
    cores: shard.cores,
    ...(shard.after?.length > 0 ? { after: shard.after } : {}),
    ...(shard.holds.length > 0 ? { holds: shard.holds } : {}),
    private: true,
    run: `pnpm test:slow --shard ${shard.id}`,
    key: [],
    affected: (files) => {
      const hit = reachesTests(files);
      if (hit === true) return true;
      return hit.filter((file) => testSlowShardOf(file)?.id === shard.id);
    },
  })),
  ...PLITE_BROWSER_SHARDS.map((shard) => ({
    name: shard.name,
    cores: 8,
    holds: ['packages/test/dist', 'apps/plite/.next', 'apps/plite/out'],
    private: true,
    run: `pnpm --filter plite test:plite-browser:shard ${shard.name}`,
    optIn: '--browser',
    affected: shardAffected(shard),
    key: [],
  })),
  {
    name: 'www-tokens-browser',
    cores: 2,
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source-dev',
      'apps/www/.next',
      'apps/www/.next-plite-browser',
      'packages/plitejs/dist',
      'packages/platejs/dist',
    ],
    run: 'pnpm --filter www test:www-browser:chromium tests/browser/suggestion-colors.spec.ts tests/browser/diff-and-cursor-colors.spec.ts tests/browser/dark-mode-chrome-contrast.spec.ts',
    optIn: '--browser',
    affected: touches(
      'apps/www/playwright.config.ts',
      'apps/www/scripts/run-www-browser.mjs',
      'apps/www/src/app/globals.css',
      'apps/www/src/registry/registry-styles.ts',
      'apps/www/src/registry/components/editor/',
      'apps/www/tests/browser/global-setup.ts',
      'apps/www/tests/browser/suggestion-colors.spec.ts',
      'apps/www/tests/browser/diff-and-cursor-colors.spec.ts',
      'apps/www/tests/browser/dark-mode-chrome-contrast.spec.ts'
    ),
    key: [],
  },
  {
    name: 'www-focus-browser',
    cores: 4,
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source-dev',
      'apps/www/.next',
      'apps/www/.next-plite-browser',
      'packages/plitejs/dist',
      'packages/platejs/dist',
    ],
    private: true,
    run: 'pnpm --filter www exec node scripts/run-www-browser.mjs chromium,firefox --fully-parallel --workers=4 tests/browser/regressions/ui-action-focus-continuity.spec.ts tests/browser/tabbable.spec.ts',
    fix: 'Fix editor/composer/slot/tabbable focus restoration in the failing UI control and rerun pnpm check www-focus-browser',
    invariant:
      'Activating editor-coupled controls (version-history Restore, discussion reply Submit, upload Cancel, Plite linting Apply first fix) and TabbableKit list/void Tab traversal preserves live focus across Chromium and Firefox without dropping to document.body.',
    optIn: '--browser',
    affected: touches(
      'apps/www/playwright.config.ts',
      'apps/www/scripts/run-www-browser.mjs',
      'apps/www/src/app/(app)/examples/plite/_examples/linting.tsx',
      'apps/www/src/registry/components/editor/comment.tsx',
      'apps/www/src/registry/components/editor/discussion.tsx',
      'apps/www/src/registry/components/editor/tabbable.tsx',
      'apps/www/src/registry/components/editor/upload.tsx',
      'apps/www/src/registry/examples/tabbable-demo.tsx',
      'apps/www/src/registry/examples/version-history-demo.tsx',
      'apps/www/tests/browser/global-setup.ts',
      'apps/www/tests/browser/regressions/ui-action-focus-continuity.spec.ts',
      'apps/www/tests/browser/tabbable.spec.ts',
      'packages/platejs/src/tabbable/'
    ),
    key: [],
  },
  {
    name: 'www-mobile-browser',
    cores: 2,
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source-dev',
      'apps/www/.next',
      'apps/www/.next-plite-browser',
      'packages/plitejs/dist',
      'packages/platejs/dist',
    ],
    private: true,
    run: 'pnpm --filter www test:www-browser:chromium tests/browser/regressions/mobile-viewport-overflow-invariants.spec.ts',
    fix: 'Fix horizontal overflow or control clipping at 390px/411px and rerun pnpm check www-mobile-browser',
    invariant:
      'Guarded mobile surfaces (/docs/ink, /blocks/ink-demo, /docs/examples/html-export, /docs/installation/{next,react}, /docs/markdown, /blocks/page-chrome-demo, /docs/pagination, /blocks/pagination-demo) keep zero horizontal page overflow, unclipped controls, readable previews, and >= 24px export margins at 390px/411px.',
    optIn: '--browser',
    affected: touches(
      'apps/www/playwright.config.ts',
      'apps/www/scripts/run-www-browser.mjs',
      'apps/www/src/components/code-block-command.tsx',
      'apps/www/src/components/ui/alert.tsx',
      'apps/www/src/registry/blocks/html-export/page.tsx',
      'apps/www/src/registry/components/editor/document-tabs.tsx',
      'apps/www/src/registry/components/editor/editor-static.tsx',
      'apps/www/src/registry/components/editor/ink-dock.tsx',
      'apps/www/src/registry/components/editor/page-chrome.tsx',
      'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
      'apps/www/src/registry/examples/page-chrome-demo.tsx',
      'apps/www/src/registry/examples/pagination-demo.tsx',
      'apps/www/tests/browser/global-setup.ts',
      'apps/www/tests/browser/regressions/mobile-viewport-overflow-invariants.spec.ts'
    ),
    key: [],
  },
  {
    name: 'www-list-browser',
    cores: 2,
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source-dev',
      'apps/www/.next',
      'apps/www/.next-plite-browser',
      'packages/plitejs/dist',
      'packages/platejs/dist',
    ],
    private: true,
    run: 'pnpm --filter www test:www-browser:chromium tests/browser/list-keys.spec.ts',
    fix: 'Fix list UI, task checkbox alignment, or list keyboard/preset behavior and rerun pnpm check www-list-browser',
    invariant:
      'List keyboard, drag/drop, preset toolbar, and task checkbox vertical alignment across paragraph, heading, blockquote, code block, and deck hosts hold in real Chromium.',
    optIn: '--browser',
    affected: touches(
      'apps/www/playwright.config.ts',
      'apps/www/scripts/run-www-browser.mjs',
      'apps/www/src/registry/components/editor/block-list.tsx',
      'apps/www/src/registry/components/editor/block-list-static.tsx',
      'apps/www/src/registry/components/editor/list.tsx',
      'apps/www/src/registry/components/editor/list-static.tsx',
      'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/procedure-runner.tsx',
      'apps/www/src/registry/components/editor/paragraph.tsx',
      'apps/www/src/registry/components/editor/paragraph-static.tsx',
      'apps/www/src/registry/components/editor/heading.tsx',
      'apps/www/src/registry/components/editor/heading-static.tsx',
      'apps/www/src/registry/components/editor/blockquote.tsx',
      'apps/www/src/registry/components/editor/blockquote-static.tsx',
      'apps/www/src/registry/components/editor/code-block.tsx',
      'apps/www/src/registry/components/editor/code-block-static.tsx',
      'apps/www/tests/browser/global-setup.ts',
      'apps/www/tests/browser/list-keys.spec.ts',
      'packages/platejs/src/features/list/',
      'packages/platejs/src/react/features/list/'
    ),
    key: [],
  },
  ...PLITEJS_TEST_SHARDS.map((shard) => ({
    name: shard.name,
    cores: shard.cores,
    private: true,
    run: plitejsShardCommand(shard, shard.cores),
    affected: plitejsShardAffected(shard),
    key: [],
  })),
  ...PLATEJS_TEST_SHARDS.map((shard) => ({
    name: shard.name,
    cores: shard.cores,
    private: true,
    run: platejsShardCommand(shard, shard.cores),
    affected: platejsShardAffected(shard),
    key: [],
  })),
  {
    name: 'test-package-test',
    cores: 2,
    private: true,
    run: turboPackageTestCommand('@platejs/test', 2),
    affected: (files) =>
      touches(
        'packages/test/',
        'tooling/entrypoints/',
        'tooling/scripts/run-entrypoint-package-task.mjs',
        'tooling/scripts/run-entrypoint-task.mjs'
      )(files) ||
      files.some(
        (file) =>
          isPackageCodeOrConfig('platejs')(file) ||
          isPackageCodeOrConfig('plitejs')(file)
      ),
    key: [],
  },
  {
    name: 'package-tests',
    land: true,
    partOf: [
      ...PLITEJS_TEST_SHARD_NAMES,
      ...PLATEJS_TEST_SHARD_NAMES,
      'test-package-test',
    ],
    onlyAffectedFiles: true,
    cores: 2,
    private: true,
    run: 'node tooling/scripts/package-tests.mjs --skip-slow',
    readsRun: 'node tooling/scripts/package-tests.mjs --skip-slow --sample',
    key: [],
    affected: directPackageTestImporters,
  },
  {
    name: 'authored-order',
    cores: 4,
    private: true,
    optIn: '--audit',
    run: 'pnpm check:authored-order',
    light: 'pnpm check:authored-order --light',
    invariant:
      'Admissible decision orders on pending authored changes converge to batch decide, including spare records and peer reloads.',
    fix: "Fix authored decision order in packages/plitejs/src/authored/; debug with pnpm check:authored-order --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/authored-decision-order.ts',
      'packages/plitejs/scripts/',
      'packages/plitejs/test/',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'autoformat-rules',
    cores: 8,
    private: true,
    run: 'pnpm check:autoformat-rules --light',
    light: 'pnpm check:autoformat-rules --light',
    invariant:
      'Declared autoformat/basic-marks shorthands apply whole without corrupting neighbors, revert on one undo/Backspace, and match IME/Android receipt parity.',
    fix: "Fix autoformat/input-rules or kits; debug with pnpm check:autoformat-rules --typed='<keys>' and shrink baseline with --lower",
    affected: runsScript(
      'apps/www/scripts/autoformat-input-rules.ts',
      'apps/www/scripts/autoformat-input-rules',
      'apps/www/src/registry/components/editor/autoformat.tsx',
      'apps/www/src/registry/components/editor/basic-marks.tsx',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'autoformat-rules-full',
    cores: 8,
    private: true,
    optIn: '--audit',
    run: 'pnpm check:autoformat-rules',
    invariant:
      'Full autoformat/basic-marks matrix applies whole without corrupting neighbors, reverts on one undo/Backspace, and matches IME/Android receipt parity.',
    fix: "Fix autoformat/input-rules or kits; debug with pnpm check:autoformat-rules --typed='<keys>' and shrink baseline with --lower",
    affected: runsScript(
      'apps/www/scripts/autoformat-input-rules.ts',
      'apps/www/scripts/autoformat-input-rules',
      'apps/www/src/registry/components/editor/autoformat.tsx',
      'apps/www/src/registry/components/editor/basic-marks.tsx',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'combobox-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:combobox-invariants',
    light: 'pnpm check:combobox-invariants --light',
    invariant:
      'Typed-text detection, bounded trigger/query matching, inputRuleVeto enforcement, and zero idle ARIA reads hold across formatted leaves, Suggesting, tables, and code blocks.',
    fix: "Fix combobox/typed-text modules; debug with pnpm check:combobox-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/combobox-invariants.ts',
      'packages/platejs/src/react/features/combobox/',
      'packages/platejs/src/lib/plugins/input-rules/inputRuleVeto.internal.ts',
      'packages/plitejs/src/react/editable/typed-text.ts'
    ),
    key: [],
  },
  {
    name: 'menu-ranking-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:menu-ranking-invariants',
    light: 'pnpm check:menu-ranking-invariants --light',
    invariant:
      'rankOptions and searchEmojis uphold prefix monotonicity, strict band order, stable tie-breaking, NFC/NFD equivalence, and emoji accent/shortcode parity.',
    fix: "Fix rank-options.ts or emoji-data.ts; debug with pnpm check:menu-ranking-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'apps/www/scripts/menu-ranking-invariants.ts',
      'apps/www/src/registry/components/editor/rank-options.ts',
      'apps/www/src/registry/lib/emoji-data.ts'
    ),
    key: [],
  },
  {
    name: 'v4-intent-oracle',
    cores: 2,
    run: 'pnpm check:v4-intent-oracle',
    light: 'pnpm check:v4-intent-oracle --light',
    invariant:
      'V4 change transform satisfies TP-1 convergence with full IDs/marks/roots/registers (or explicit closed escalation), honest server take-back, and exact history undo replay.',
    fix: 'Fix packages/plitejs/src/core/change/v4/, v4-take-back.ts, or history-v4-adapters.ts and rerun pnpm check v4-intent-oracle',
    affected: runsScript(
      'packages/plitejs/scripts/v4-intent-oracle.ts',
      'packages/plitejs/src/core/change/v4/',
      'packages/plitejs/src/sync/server/v4-take-back.ts',
      'packages/plitejs/src/history/history-v4-adapters.ts'
    ),
    key: [],
  },
  {
    name: 'authored-safety',
    cores: 1,
    private: true,
    run: 'pnpm check:authored-safety',
    light: 'pnpm check:authored-safety --light',
    invariant:
      'Authored wire admission rejects forged grants/registers, propose-only views stay confined, compound withdraw+propose rolls back atomically, and live previews keep root identity.',
    fix: "Fix packages/plitejs/src/authored/ or sync/server/v4-admission.ts; debug with pnpm check:authored-safety --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/authored-safety.ts',
      'packages/plitejs/src/authored/',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/core/change/v4/extract.ts',
      'packages/plitejs/src/core/unique-directory.ts',
      'packages/plitejs/src/core/view-presentation.ts',
      'packages/plitejs/src/sync/server/v4-admission.ts'
    ),
    key: [],
  },
  {
    name: 'change-requests-quorum-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:change-requests-quorum-invariants',
    light: 'pnpm check:change-requests-quorum-invariants --light',
    invariant:
      'Multi-author either-or conflict algebra, A-B-C doc-order bulk resolve, standing Editing moves (MovedMember), 3-way ConflictHunk rebase, serverless Change Requests, and signed #30 did:key frontier/hash-pinned evaluateQuorum/evaluateSignedQuorum fail closed.',
    fix: 'Fix packages/plitejs/src/authored/{conflicts,change-requests,quorum}.ts, tree/{marks,record,resolve}.ts, or diff/lib/conflict-hunks.ts; debug with pnpm check:change-requests-quorum-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/change-requests-quorum-invariants.ts',
      'packages/plitejs/src/authored/',
      'packages/plitejs/src/diff/',
      'packages/plitejs/src/sync/wire/did-key.ts',
      'packages/plitejs/src/sync/wire/coordinates.ts'
    ),
    key: [],
  },
  {
    name: 'clipboard-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:clipboard-invariants',
    light: 'pnpm check:clipboard-invariants --light',
    invariant:
      'Plite slice fits, edge plans, plainText copy/paste, DataTransferFormat negotiation, and programmatic/native cut preserve schema validity, unique IDs, diagnostics, and read-only guards.',
    fix: "Fix packages/plitejs clipboard/slice modules; debug with pnpm check:clipboard-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/clipboard-invariants.ts',
      'packages/plitejs/scripts/check-harness.ts',
      'packages/plitejs/src/core/slice-fit/',
      'packages/plitejs/src/core/slice-landing.ts',
      'packages/plitejs/src/core/content-slice.ts',
      'packages/plitejs/src/core/transfer.ts',
      'packages/plitejs/src/dom/plugin/dom-clipboard-runtime.ts',
      'packages/plitejs/src/dom/plugin/data-transfer-format.ts',
      'packages/plitejs/src/react/editable/clipboard-input-strategy.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'diff-invariants',
    cores: 2,
    run: 'pnpm check:diff-invariants',
    light: 'pnpm check:diff-invariants --light',
    invariant:
      'compare() is deterministic, applies/inverts cleanly, preserves V4 moves, imports closed subsets safely, merges 3-way branches cleanly, and rejects tampered handles.',
    fix: "Fix packages/plitejs/src/diff/, v4/extract.ts, or authored/comparison.ts; debug with pnpm check:diff-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/diff-invariants.ts',
      'packages/plitejs/src/diff/',
      'packages/plitejs/src/authored/comparison.ts',
      'packages/plitejs/src/core/change/v4/extract.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'native-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:native-invariants',
    light: 'pnpm check:native-invariants --light',
    invariant:
      'Plite DOM text codecs, composition leases, deferred selection writes, hotkeys, Shadow DOM containment/retargeting, event stopPropagation handling, and input offsets hold.',
    fix: "Fix packages/plitejs/src/{dom,react/editable}/; debug with pnpm check:native-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/native-invariants.ts',
      'packages/plitejs/src/core/view-state.ts',
      'packages/plitejs/src/dom/plugin/dom-editor.ts',
      'packages/plitejs/src/dom/plugin/dom-event-range-targets.ts',
      'packages/plitejs/src/dom/plugin/dom-input-runtime.ts',
      'packages/plitejs/src/dom/plugin/dom-integrity-observer.ts',
      'packages/plitejs/src/dom/plugin/dom-root-runtime.ts',
      'packages/plitejs/src/dom/plugin/dom-sync-mutation-ownership.ts',
      'packages/plitejs/src/dom/plugin/dom-text-display.ts',
      'packages/plitejs/src/dom/plugin/dom-text-flow-index.ts',
      'packages/plitejs/src/dom/plugin/dom-view-caret.ts',
      'packages/plitejs/src/dom/plugin/writing-mode.ts',
      'packages/plitejs/src/dom/utils/dom.ts',
      'packages/plitejs/src/dom/utils/hotkey-match.ts',
      'packages/plitejs/src/dom/utils/selection-writes.ts',
      'packages/plitejs/src/internal/dom-host-engine.ts',
      'packages/plitejs/src/internal/hotkey-matcher.ts',
      'packages/plitejs/src/internal/shadow-dom.ts',
      'packages/plitejs/src/react/editable/android-composition.ts',
      'packages/plitejs/src/react/editable/clipboard-input-strategy.ts',
      'packages/plitejs/src/react/editable/composition-lease.ts',
      'packages/plitejs/src/react/editable/composition-state.ts',
      'packages/plitejs/src/react/editable/dom-repair-queue.ts',
      'packages/plitejs/src/react/editable/dom-repair-text.ts',
      'packages/plitejs/src/react/editable/editable-dom-runtime.ts',
      'packages/plitejs/src/react/editable/editing-kernel.ts',
      'packages/plitejs/src/react/editable/input-controller.ts',
      'packages/plitejs/src/react/editable/input-router.ts',
      'packages/plitejs/src/react/editable/input-state.ts',
      'packages/plitejs/src/react/editable/interaction-owner.ts',
      'packages/plitejs/src/react/editable/keyboard-input-strategy.ts',
      'packages/plitejs/src/react/editable/model-input-strategy.ts',
      'packages/plitejs/src/react/editable/mutation-controller.ts',
      'packages/plitejs/src/react/editable/press-fence.ts',
      'packages/plitejs/src/react/editable/root-interaction-controller.ts',
      'packages/plitejs/src/react/editable/root-interaction-dom-selection-replay.ts',
      'packages/plitejs/src/react/editable/root-interaction-resolver.ts',
      'packages/plitejs/src/react/editable/runtime-before-input-events.ts',
      'packages/plitejs/src/react/editable/runtime-focus-mouse-events.ts',
      'packages/plitejs/src/react/editable/runtime-input-events.ts',
      'packages/plitejs/src/react/editable/runtime-keyboard-events.ts',
      'packages/plitejs/src/react/editable/runtime-root-lifecycle.ts',
      'packages/plitejs/src/react/editable/selection-change-listener.ts',
      'packages/plitejs/src/react/editable/selection-controller.ts',
      'packages/plitejs/src/react/editable/selection-export.ts',
      'packages/plitejs/src/react/editable/selection-reconciler.ts',
      'packages/plitejs/src/react/editable/selection-void-target.ts',
      'packages/plitejs/src/react/editable/unread-press.ts',
      'packages/plitejs/src/react/editable/visual-viewport-scroll.ts',
      'packages/plitejs/src/react/hooks/android-input-manager/android-before-input-policy.ts',
      'packages/plitejs/src/react/hooks/android-input-manager/android-input-manager.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'model-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:model-invariants',
    light: 'pnpm check:model-invariants --light',
    invariant:
      'Document-shape admission, Hermes clone/freeze/isolation parity, SelectionApi marks/equals soundness, node-key overlay isolation, reserved element IDs, canonical fit reuse, and runtime view scoping stay sound.',
    fix: "Fix packages/plitejs model/clone/selection modules; debug with pnpm check:model-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/model-invariants.ts',
      'packages/plitejs/src/core/clone.ts',
      'packages/plitejs/src/core/change/json.ts',
      'packages/plitejs/src/core/value-codec.ts',
      'packages/plitejs/src/core/document-shape.ts',
      'packages/plitejs/src/core/document-fit.ts',
      'packages/plitejs/src/core/initial-value.ts',
      'packages/plitejs/src/core/reserved-element-id.ts',
      'packages/plitejs/src/core/element-id.ts',
      'packages/plitejs/src/core/root-ownership.ts',
      'packages/plitejs/src/utils/node-keys.ts',
      'packages/plitejs/src/editor-runtime-view.ts',
      'packages/plitejs/src/interfaces/selection.ts',
      'packages/plitejs/src/history/history-step-id.ts',
      'packages/plitejs/src/history/history-state.ts',
      'packages/plitejs/src/authored/authored.ts',
      'packages/plitejs/src/authored/tree/spares.ts'
    ),
    key: [],
  },
  {
    name: 'selection-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:selection-invariants',
    light: 'pnpm check:selection-invariants --light',
    invariant:
      'Named-root points/ranges, NodeSelection min:1 root deletes, PathApi ordering, frozen Anchor resolution, and Shadow DOM selection fallbacks stay sound.',
    fix: "Fix packages/plitejs selection/anchor modules; debug with pnpm check:selection-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/selection-invariants.ts',
      'packages/plitejs/src/interfaces/location.ts',
      'packages/plitejs/src/interfaces/path.ts',
      'packages/plitejs/src/interfaces/point.ts',
      'packages/plitejs/src/interfaces/range.ts',
      'packages/plitejs/src/interfaces/selection.ts',
      'packages/plitejs/src/core/selection-protocol.ts',
      'packages/plitejs/src/core/selection-state.ts',
      'packages/plitejs/src/core/anchor.ts',
      'packages/plitejs/src/core/anchor-map.ts',
      'packages/plitejs/src/core/anchor-shared.ts',
      'packages/plitejs/src/core/anchor-state.ts',
      'packages/plitejs/src/core/anchor-document-view.ts',
      'packages/plitejs/src/core/node-selection.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/transaction-view.ts',
      'packages/plitejs/src/editor/before.ts',
      'packages/plitejs/src/editor/after.ts',
      'packages/plitejs/src/editor/adjacent-character-point.ts',
      'packages/plitejs/src/editor/range.ts',
      'packages/plitejs/src/editor/delete-backward.ts',
      'packages/plitejs/src/editor/delete-slice.ts',
      'packages/plitejs/src/transforms-selection/',
      'packages/plitejs/src/internal/shadow-dom.ts',
      'packages/plitejs/src/dom/plugin/dom-root-runtime.ts',
      'packages/plitejs/src/react/editable/selection-import.ts',
      'packages/plitejs/src/react/editable/selection-export.ts',
      'packages/plitejs/src/react/editable/selection-reconciler.ts',
      'packages/plitejs/src/react/editable/selection-controller.ts',
      'packages/plitejs/src/react/editable/selection-projected-dom.ts',
      'packages/plitejs/src/react/editable/selection-triple-click.ts',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'editing-ranges-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:editing-ranges-invariants',
    light: 'pnpm check:editing-ranges-invariants --light',
    invariant:
      'Delete reach, read-only/isolating guards, hanging-range voids, whole-block/moved-target landing, one-text code blocks, and adjacent-link carets preserve canonical schema and undo/redo.',
    fix: "Fix packages/plitejs editing/range modules; debug with pnpm check:editing-ranges-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/editing-ranges-invariants.ts',
      'packages/plitejs/src/transforms-text/',
      'packages/plitejs/src/transforms-node/merge-nodes.ts',
      'packages/plitejs/src/transforms-node/split-nodes.ts',
      'packages/plitejs/src/editor/delete-backward.ts',
      'packages/plitejs/src/editor/delete-forward.ts',
      'packages/plitejs/src/editor/delete-slice.ts',
      'packages/plitejs/src/editor/reach.ts',
      'packages/plitejs/src/core/whole-block-landing.ts',
      'packages/plitejs/src/core/content-landing.ts',
      'packages/plitejs/src/core/target-runtime.ts',
      'packages/plitejs/src/core/command-registry.ts',
      'packages/plitejs/src/core/representation.ts'
    ),
    key: [],
  },
  {
    name: 'index-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:index-invariants',
    light: 'pnpm check:index-invariants --light',
    invariant:
      'Incremental defineIndex caches match a stateless oracle with O(1) unrelated-edit skip, early cutoff, glitch-free diamonds, publication-boundary freshness, trampoline depth safety, and deterministic cycles.',
    fix: "Fix packages/plitejs/src/core/index-engine.ts; debug with pnpm check:index-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/plitejs/scripts/index-invariants.ts',
      'packages/plitejs/src/core/index-definition.ts',
      'packages/plitejs/src/core/index-engine.ts',
      'packages/plitejs/src/interfaces/index-engine.ts',
      'packages/plitejs/src/core/selector-dependencies.ts',
      'packages/plitejs/src/core/selector-store.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/change/document-change.ts',
      'packages/plitejs/src/core/commit.ts'
    ),
    key: [],
  },
  {
    name: 'branch-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:branch-invariants',
    light: 'pnpm check:branch-invariants --light',
    invariant:
      'editor.branch() upholds bidirectional isolation, exact diff() round-trips, ABA-free checkpoints, deterministic 3-way conflict/merge convergence, view confinement, and offline sync ID reminting.',
    fix: "Fix packages/plitejs/src/core/branch*.ts; debug with pnpm check:branch-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/plitejs/scripts/branch-invariants.ts',
      'packages/plitejs/src/core/branch.ts',
      'packages/plitejs/src/core/branch-merge.ts',
      'packages/plitejs/src/interfaces/branch.ts',
      'packages/plitejs/src/core/editor-lifetime.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/change/v4/ids.ts',
      'packages/plitejs/src/core/change/v4/rebase.ts',
      'packages/plitejs/src/create-editor.ts',
      'packages/plitejs/src/editor-runtime-view.ts',
      'packages/plitejs/src/sync/plugin.ts'
    ),
    key: [],
  },
  {
    name: 'react-invariants',
    cores: 1,
    land: true,
    private: true,
    run: 'pnpm check:react-invariants',
    light: 'pnpm check:react-invariants --light',
    invariant:
      'EditorRoot stays within <=5 context providers with deep SSR nesting, focus/blur causes 0 EditorRoot re-renders, InlineVoidShell omits draggable, uncontrolled EditorRoot readOnly preserves initial lock sync and writable independence, focus retries share one cancelable owner, and flat/virtualized EditableBlockFlow preserve selection exports, composition pinning/deferred fallback replay, text-leaf render revisions, simultaneous top/bottom row ordering, coalesced commits, structural portals, and RTL updates.',
    fix: "Fix packages/plitejs/src/{dom/plugin/dom-editor.ts,react/components/plite.tsx,react/components/plite-void-shell.tsx,react/components/editable-block-flow*.{ts,tsx},react/components/editable-virtualized-block-flow.tsx,react/hooks/focus-plite-editable.ts,react/hooks/use-editor-focused.ts,react/hooks/use-editor-read-only.ts}; debug with pnpm check:react-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/react-invariants.ts',
      'packages/plitejs/src/dom/plugin/dom-editor.ts',
      'packages/plitejs/src/react/view-context.ts',
      'packages/plitejs/src/react/context.tsx',
      'packages/plitejs/src/react/decoration-context.tsx',
      'packages/plitejs/src/react/components/editable-block-flow.tsx',
      'packages/plitejs/src/react/components/editable-block-flow-dom.ts',
      'packages/plitejs/src/react/components/editable-block-flow-host.ts',
      'packages/plitejs/src/react/components/editable-block-flow-islands.ts',
      'packages/plitejs/src/react/components/editable-block-flow-probe.ts',
      'packages/plitejs/src/react/components/editable-block-flow-reconcile.ts',
      'packages/plitejs/src/react/components/editable-virtualized-block-flow.tsx',
      'packages/plitejs/src/react/components/plite.tsx',
      'packages/plitejs/src/react/components/plite-void-shell.tsx',
      'packages/plitejs/src/react/hooks/focus-plite-editable.ts',
      'packages/plitejs/src/react/hooks/use-editor-focused.ts',
      'packages/plitejs/src/react/hooks/use-editor-read-only.ts',
      'packages/plitejs/src/react/hooks/use-hydrated.ts',
      'packages/plitejs/src/react/hooks/use-plite-runtime.tsx'
    ),
    key: [],
  },
  {
    name: 'decoration-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:decoration-invariants',
    light: 'pnpm check:decoration-invariants --light',
    invariant:
      'Decoration replace arbitration, block-fold suppression, non-coalescing atomic ranges, O(1) incremental source reads, reverse-dependency invalidation, and host-attribute guards hold.',
    fix: "Fix packages/plitejs/src/{interfaces/decoration.ts,react/decoration-*.ts,react/editable/atomic-range-navigation.ts}; debug with pnpm check:decoration-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/plitejs/scripts/decoration-invariants.ts',
      'packages/plitejs/src/interfaces/decoration.ts',
      'packages/plitejs/src/react/decoration-source.ts',
      'packages/plitejs/src/react/decoration-structural.ts',
      'packages/plitejs/src/react/decoration-context.tsx',
      'packages/plitejs/src/react/editable/atomic-range-navigation.ts',
      'packages/plitejs/src/react/components/decoration-widget-host.tsx',
      'packages/plitejs/src/react/components/editable-text.tsx',
      'packages/plitejs/src/react/components/editable-text-blocks.tsx'
    ),
    key: [],
  },
  {
    name: 'speculative-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:speculative-invariants',
    light: 'pnpm check:speculative-invariants --light',
    invariant:
      'SpeculativeLane streaming zero-pollution, concurrent conflict detection, terminal stale semantics, IME paint deferral, view confinement, zero-flicker atomic promotion, and O(1) dirty emitter work counts hold.',
    fix: "Fix packages/plitejs/src/{interfaces/speculative.ts,core/speculative.ts,core/transaction-*.ts}; debug with pnpm check:speculative-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/plitejs/scripts/speculative-invariants.ts',
      'packages/plitejs/src/interfaces/speculative.ts',
      'packages/plitejs/src/core/speculative.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/transaction-spec.ts',
      'packages/plitejs/src/core/transaction-view.ts',
      'packages/plitejs/src/core/plugin-lifecycle.ts'
    ),
    key: [],
  },
  {
    name: 'lens-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:lens-invariants',
    light: 'pnpm check:lens-invariants --light',
    invariant:
      'Writable lenses uphold paired non-interference, zero-bypass read/write confinement, hidden CRDT/field preservation, O(1) pure predicates with zero hidden churn, and confined branch convergence.',
    fix: "Fix packages/plitejs/src/core/lens*.ts; debug with pnpm check:lens-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/plitejs/scripts/lens-invariants.ts',
      'packages/plitejs/src/interfaces/lens.ts',
      'packages/plitejs/src/core/lens.ts',
      'packages/plitejs/src/core/lens-bootstrap.ts',
      'packages/plitejs/src/core/lens-host.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/core/lens-change-lift.ts',
      'packages/plitejs/src/core/lens-change-project.ts',
      'packages/plitejs/src/core/lens-text-mask.ts',
      'packages/plitejs/src/core/lens-transaction.ts',
      'packages/plitejs/src/core/active-scope.ts',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/core/branch.ts',
      'packages/plitejs/src/core/change-events.ts',
      'packages/plitejs/src/core/command-registry.ts',
      'packages/plitejs/src/core/commit.ts',
      'packages/plitejs/src/core/editor-commands.ts',
      'packages/plitejs/src/core/get-fragment.ts',
      'packages/plitejs/src/core/index-engine.ts',
      'packages/plitejs/src/core/plugin-registry.ts',
      'packages/plitejs/src/core/record-schema.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/unique-directory.ts',
      'packages/plitejs/src/core/view-carets.ts',
      'packages/plitejs/src/dom/plugin/dom-editor.ts',
      'packages/plitejs/src/editor-runtime-view.ts',
      'packages/plitejs/src/history/history-plugin.ts'
    ),
    key: [],
  },
  {
    name: 'transactions-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:transactions-invariants',
    light: 'pnpm check:transactions-invariants --light',
    invariant:
      'Sub-quadratic multi-step ChangeDraft composition, post-commit node/text/readOnly observer isolation, post-publication observer durability, editor.can dry-run sealing, read-only correction tx.value, nested command-frame inCommandFrame restoration, and named-root view replaceValue 4-arm selection normalization.',
    fix: "Fix packages/plitejs/src/core/{transaction-runner,transaction-view,transaction-spec,command-frame,change-events,view-state,speculative,change/builder}.ts or editor-runtime-view.ts; debug with pnpm check:transactions-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/transactions-invariants.ts',
      'packages/plitejs/src/core/change/builder.ts',
      'packages/plitejs/src/core/change-events.ts',
      'packages/plitejs/src/core/command-frame.ts',
      'packages/plitejs/src/core/lens-transaction.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/plugin-registry.ts',
      'packages/plitejs/src/core/speculative.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/transaction-spec.ts',
      'packages/plitejs/src/core/transaction-view.ts',
      'packages/plitejs/src/core/view-state.ts',
      'packages/plitejs/src/editor-runtime-view.ts'
    ),
    key: [],
  },
  {
    name: 'external-text-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:external-text-invariants',
    light: 'pnpm check:external-text-invariants --light',
    invariant:
      'Shadow-aware external-text containment and hand-off, zero focus-flicker continuity with strict owned-target blur cleanup, capture-phase Tab focus hold vs programmatic focus, StrictMode selection import, blurEpoch yielded-key hand-off, named-root deleteOut/placeOutside isolation, unified hasNonWritableAt read-only authority with O(1) text/selection commit isolation, rollback monotonicity, and single-adapter IME-guarded CodeMirror UI.',
    fix: "Fix packages/plitejs/src/react/editable/{external-text-runtime,external-text-binding,external-text-protocol,input-router,interaction-owner,runtime-focus-mouse-events,editable-dom-runtime}.ts, packages/plitejs/src/react/components/editable-external-text.tsx, or apps/www/src/registry/components/editor/code-block-codemirror.tsx; debug with pnpm check:external-text-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/external-text-invariants.ts',
      'packages/plitejs/src/react/external-text.ts',
      'packages/plitejs/src/react/components/editable-external-text.tsx',
      'packages/plitejs/src/react/editable/editable-dom-runtime.ts',
      'packages/plitejs/src/react/editable/external-text-binding.ts',
      'packages/plitejs/src/react/editable/external-text-protocol.ts',
      'packages/plitejs/src/react/editable/external-text-runtime.ts',
      'packages/plitejs/src/react/editable/input-router.ts',
      'packages/plitejs/src/react/editable/interaction-owner.ts',
      'packages/plitejs/src/react/editable/runtime-focus-mouse-events.ts',
      'packages/plitejs/src/core/non-writable.ts',
      'packages/platejs/src/code-block/codemirror/',
      'apps/www/src/registry/components/editor/code-block-codemirror.tsx'
    ),
    key: [],
  },
  {
    name: 'runtime-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:runtime-invariants',
    light: 'pnpm check:runtime-invariants --light',
    invariant:
      'Single per-document selectionchange transport, root-swap/iframe global drag and visualViewport listener rebinding, unified visualViewport shrink baseline, per-Document projected drag isolation, mounted-DOM cross-view 4-arm lens <-> canonical coordinate parity, lens dry-run draft/correction/observer/authored-preview/text-mask soundness, 4-arm tx.roots.fork selection carry, and Shadow-DOM-aware root interaction and cross-ShadowRoot focus ownership.',
    fix: "Fix packages/plitejs/src/core/{active-scope,lens-host,lens-reservation,lens-runtime,lens-transaction,state-view,transaction-view}.ts, editor-runtime-view.ts, dom/plugin/{dom-editor,dom-root-runtime}.ts, or react/editable/{content-root-navigation,content-root-owner-target,editable-dom-runtime,interaction-owner,root-interaction-controller,root-interaction-resolver,runtime-root-lifecycle,selection-void-target,visual-viewport-scroll}.ts; debug with pnpm check:runtime-invariants --case='<id>'",
    affected: runsScript(
      'packages/plitejs/scripts/runtime-invariants.ts',
      'packages/plitejs/src/core/active-scope.ts',
      'packages/plitejs/src/core/lens-host.ts',
      'packages/plitejs/src/core/lens-reservation.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/core/lens-transaction.ts',
      'packages/plitejs/src/core/get-fragment.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/transaction-view.ts',
      'packages/plitejs/src/editor-runtime-view.ts',
      'packages/plitejs/src/dom/plugin/dom-editor.ts',
      'packages/plitejs/src/dom/plugin/dom-root-runtime.ts',
      'packages/plitejs/src/react/editable/content-root-navigation.ts',
      'packages/plitejs/src/react/editable/content-root-owner-target.ts',
      'packages/plitejs/src/react/editable/editable-dom-runtime.ts',
      'packages/plitejs/src/react/editable/interaction-owner.ts',
      'packages/plitejs/src/react/editable/root-interaction-controller.ts',
      'packages/plitejs/src/react/editable/root-interaction-resolver.ts',
      'packages/plitejs/src/react/editable/runtime-root-lifecycle.ts',
      'packages/plitejs/src/react/editable/selection-change-listener.ts',
      'packages/plitejs/src/react/editable/selection-void-target.ts',
      'packages/plitejs/src/react/editable/visual-viewport-scroll.ts'
    ),
    key: [],
  },
  {
    name: 'causal-undo-replay-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:causal-undo-replay-invariants',
    light: 'pnpm check:causal-undo-replay-invariants --light',
    invariant:
      'Canonical document digest parity, 3-peer LocalOplog Eg-walker replay with descendant remints and shallow #1 record convergence, overlapping peer delete dedup (t_7bdd9081), scoped HistoryPlugin and parent-liveness refusals, cross-root NodeKey uniqueness (t_35e88697), ordered prefix review-tree parity, and atomic cross-doc WorkspaceUndoManager rollback and incarnation fencing hold across seeded runs.',
    fix: 'Fix packages/plitejs/src/core/canonical-digest.ts, core/causal/, sync/local/, history/, authored/, or workspace/; debug with pnpm check:causal-undo-replay-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/causal-undo-replay-invariants.ts',
      'packages/plitejs/src/core/canonical-digest.ts',
      'packages/plitejs/src/core/causal/',
      'packages/plitejs/src/core/content-completion.ts',
      'packages/plitejs/src/sync/local/',
      'packages/plitejs/src/history/',
      'packages/plitejs/src/workspace/undo-manager.ts',
      'packages/plitejs/src/workspace/undo-host.ts',
      'packages/plitejs/src/workspace/workspace.ts'
    ),
    key: [],
  },
  {
    name: 'sim-harness-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:sim-harness-invariants',
    light: 'pnpm check:sim-harness-invariants --light',
    invariant:
      'Deterministic simulation (plitejs/testing/sim) holds exact same-seed replay determinism without mutating global time/random hooks, shrinks a 200-step multi-peer counterexample to <=4 steps in <5s with verified replay, reproduces 4 core sync/lens/multi-tab/E2EE bug classes cleanly, and exercises virtual-clock SyncServer grant expiry and storage lost-reply commit-then-fail recovery.',
    fix: 'Fix packages/plitejs/src/testing/core/, packages/plitejs/src/testing/sim/, or packages/plitejs/src/sync/ clock wiring; debug with pnpm check:sim-harness-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/sim-harness-invariants.ts',
      'packages/plitejs/src/testing/core/',
      'packages/plitejs/src/testing/sim/',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/plugin.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/wire/multi-tab-coordinator.ts'
    ),
    key: [],
  },
  {
    name: 'causal-e2ee-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:causal-e2ee-invariants',
    light: 'pnpm check:causal-e2ee-invariants --light',
    invariant:
      'Power-of-two BeeKEM ratchet-tree geometry, O(log N) path-filling wrap bounds, RFC 9420 Merkle treeHash integrity, seniority causal authority DAG commutativity/associativity/transitive exclusion, revoked genesis-creator confidentiality, and 500-device post-churn concurrent merge O(log N) work-count and payload bounds hold across seeded partition fuzzing.',
    fix: 'Fix packages/plitejs/src/sync/local/ratchet-tree.ts or packages/plitejs/src/sync/local/crypto.ts; debug with pnpm check:causal-e2ee-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/causal-e2ee-invariants.ts',
      'packages/plitejs/src/sync/local/ratchet-tree.ts',
      'packages/plitejs/src/sync/local/crypto.ts'
    ),
    key: [],
  },
  {
    name: 'local-sync-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:local-sync-invariants',
    light: 'pnpm check:local-sync-invariants --light',
    invariant:
      'StorageAdapter parity across memory/IDB/OPFS/SQLite, 3-peer permutation-invariant canonical oplog convergence, proof-of-coverage lock-free compaction, 4-mode Loro export + pending deps + shallow-root-mismatch, and pure-TS WebCrypto E2EE/KeyEpochRecord/BlindRelay confidentiality and authorization hold across seeded runs.',
    fix: 'Fix packages/plitejs/src/sync/local/ or packages/plitejs/src/sync/wire/storage-adapter.ts; debug with pnpm check:local-sync-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/local-sync-invariants.ts',
      'packages/plitejs/src/sync/local/',
      'packages/plitejs/src/sync/wire/storage-adapter.ts'
    ),
    key: [],
  },
  {
    name: 'workspace-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:workspace-invariants',
    light: 'pnpm check:workspace-invariants --light',
    invariant:
      'Workspace URL grammar, early-cutoff indexes and O(delta) buckets, commit-group atomicity, project-before-filter Shape ACLs, lens wire non-interference, LRU retention safety, and deterministic alias resolution hold.',
    fix: 'Fix packages/plitejs/src/workspace/ or lens-change-lift.ts and rerun pnpm check workspace-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-invariants.ts',
      'packages/plitejs/src/workspace/',
      'packages/plitejs/src/core/lens-change-lift.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/branch.ts'
    ),
    key: [],
  },
  {
    name: 'multibuffer-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:multibuffer-invariants',
    light: 'pnpm check:multibuffer-invariants --light',
    invariant:
      'Persistent SumTree B-tree balance and monoid homomorphism, bijective composite IDs across overlaps/named roots/text.mask, pre-publication boundary/removesPrev refusal, cross-excerpt partitioning into atomic WorkspaceBranch commits, DocHandle.lens enforcement, authored propose offset alignment, canonical overlap refusal, multi-cursor typing, undo mergeWindowMs, sibling MultiBuffer sync, and fail-closed teardown hold.',
    fix: 'Fix packages/plitejs/src/core/sum-tree.ts or packages/plitejs/src/workspace/{multibuffer,workspace,undo-manager}.ts; debug with pnpm check:multibuffer-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/multibuffer-invariants.ts',
      'packages/plitejs/src/authored/',
      'packages/plitejs/src/core/active-scope.ts',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/core/branch.ts',
      'packages/plitejs/src/core/lens.ts',
      'packages/plitejs/src/core/lens-change-project.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/sum-tree.ts',
      'packages/plitejs/src/transforms-node/merge-nodes.ts',
      'packages/plitejs/src/workspace/multibuffer.ts',
      'packages/plitejs/src/workspace/undo-host.ts',
      'packages/plitejs/src/workspace/undo-manager.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/react/multibuffer.ts'
    ),
    key: [],
  },
  {
    name: 'composing-gate-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:composing-gate-invariants',
    light: 'pnpm check:composing-gate-invariants --light',
    invariant:
      'Composition-scope V4 intersection (disjoint pass-through, ancestor/sibling-before-scope/child-root-host/authored-record hold, fail-closed null scope), SyncClient disjoint immediate apply + intersecting quarantine + concurrent local-commit convergence + remote-delete kept recovery + bounded overflow rejoin, and localSync pre-importBatch buffering with zero false causal deps or remote echo.',
    fix: 'Fix packages/plitejs/src/core/composing-scope.ts, packages/plitejs/src/core/view-{presentation,state}.ts, packages/plitejs/src/sync/client/{writer,client}.ts, or packages/plitejs/src/sync/local/plugin.ts; debug with pnpm check:composing-gate-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/composing-gate-invariants.ts',
      'packages/plitejs/src/core/composing-scope.ts',
      'packages/plitejs/src/core/view-presentation.ts',
      'packages/plitejs/src/core/view-state.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/client/client.ts',
      'packages/plitejs/src/sync/local/plugin.ts'
    ),
    key: [],
  },
  {
    name: 'structured-selection-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:structured-selection-invariants',
    light: 'pnpm check:structured-selection-invariants --light',
    invariant:
      'MultiRangeSelection canonicalization and reverse-order algebra, 2D GridCellSelection occupancy/span-closure/AST-index/5000-row O(1) cache work count, and pure-JSON SelectionBookmark round-trip/V4/branch/history transforms without fill.* ID leaks.',
    fix: 'Fix packages/plitejs/src/interfaces/selection.ts, packages/plitejs/src/core/{grid-selection,selection-bookmark,selection-protocol}.ts, or packages/plitejs/src/editor/; debug with pnpm check:structured-selection-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/structured-selection-invariants.ts',
      'packages/plitejs/src/interfaces/selection.ts',
      'packages/plitejs/src/core/grid-selection.ts',
      'packages/plitejs/src/core/selection-bookmark.ts',
      'packages/plitejs/src/core/selection-protocol.ts',
      'packages/plitejs/src/react/node-decoration-host.ts',
      'packages/plitejs/src/react/selection-decorations.ts',
      'packages/plitejs/src/workspace/multibuffer.ts',
      'packages/platejs/src/features/table/lib/internal/selection.ts',
      'packages/platejs/src/react/features/table/TablePlugin.tsx'
    ),
    key: [],
  },
  {
    name: 'workspace-transclusion-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:workspace-transclusion-invariants',
    light: 'pnpm check:workspace-transclusion-invariants --light',
    invariant:
      'Transclusion ID grammar, document/slice root codecs, diamond-DAG cycle and depth oracle parity, unified flatten node budgets, origin-fenced automatic delta propagation with peer undo isolation, source-bound ID non-collision, LRU rehydration canonical reconciliation, write-authority guards, recursive detachAll, and fail-closed cycle refusal hold.',
    fix: 'Fix packages/plitejs/src/workspace/{transclusion,workspace,projection}.ts; debug with pnpm check:workspace-transclusion-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-transclusion-invariants.ts',
      'packages/plitejs/src/workspace/transclusion.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/projection.ts',
      'packages/plitejs/src/workspace/react/index.ts'
    ),
    key: [],
  },
  {
    name: 'scoped-lens-sync-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:scoped-lens-sync-invariants',
    light: 'pnpm check:scoped-lens-sync-invariants --light',
    invariant:
      'Sub-block text.mask coordinate bijection and complement provenance, ID-anchored projectDocumentChange exact replay with zero hidden bytes, two-world wire non-interference, propose/rebase confinement, txId echo convergence, projectionToken fencing, and bidirectional presence masking hold.',
    fix: 'Fix packages/plitejs/src/core/lens-{text-mask,change-project,change-lift,runtime}.ts or packages/plitejs/src/sync/{server,client,wire}/ and rerun pnpm check scoped-lens-sync-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/scoped-lens-sync-invariants.ts',
      'packages/plitejs/src/core/lens-text-mask.ts',
      'packages/plitejs/src/core/lens-change-project.ts',
      'packages/plitejs/src/core/lens-change-lift.ts',
      'packages/plitejs/src/core/lens-runtime.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/cloudflare/connections.ts'
    ),
    key: [],
  },
  {
    name: 'schema-lenses-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:schema-lenses-invariants',
    light: 'pnpm check:schema-lenses-invariants --light',
    invariant:
      'Composable reversible SchemaLens combinators, cycle-free SchemaLensGraph routing, V4 Cambria square, #1 RecordCrdtState parity, O(1) SyncServer schema boundaries with #13 grant lens security order and #15 cursor fencing, #7 LocalOplog causal replay, and O(touched) delta step scaling hold.',
    fix: 'Fix packages/plitejs/src/core/schema-lens.ts, packages/plitejs/src/sync/{server,local,cloudflare,postgres}/, or packages/platejs/src/migrations/documentMigrations.ts and rerun pnpm check schema-lenses-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/schema-lenses-invariants.ts',
      'packages/plitejs/src/core/schema-lens.ts',
      'packages/plitejs/src/core/schema-wire-fingerprint.ts',
      'packages/plitejs/src/interfaces/schema-lens.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/server/storage.ts',
      'packages/plitejs/src/sync/server/memory-storage.ts',
      'packages/plitejs/src/sync/server/v4-admission.ts',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/postgres/storage.ts',
      'packages/plitejs/src/sync/local/oplog.ts',
      'packages/plitejs/src/sync/local/oplog-format.ts',
      'packages/plitejs/src/sync/local/plugin.ts',
      'packages/platejs/src/migrations/documentMigrations.ts'
    ),
    key: [],
  },
  {
    name: 'spatial-pointer-agent-scale-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:spatial-pointer-agent-scale-invariants',
    light: 'pnpm check:spatial-pointer-agent-scale-invariants --light',
    invariant:
      'Spatial pointer wire normalization, O(1) per-peer subscription isolation with zero selection decodes on pointer-only moves, #13 lens / projectRead / DO hibernation / #18 schema pointer confinement, #15 durable lease pointer hydration, and 256-explicit + delimiter-terminated prefix delegated actor scale with revocation-safe outbox handling hold.',
    fix: 'Fix packages/plitejs/src/sync/{wire/presence.ts,wire/delegated.ts,wire/transport.ts,server/grant.ts,server/server.ts,cloudflare/room.ts,client/presence.ts,client/client.ts,client/writer.ts,plugin.ts,react/hooks.ts} and rerun pnpm check spatial-pointer-agent-scale-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/spatial-pointer-agent-scale-invariants.ts',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/sync/wire/presence.ts',
      'packages/plitejs/src/sync/wire/delegated.ts',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/server/grant.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/client/presence.ts',
      'packages/plitejs/src/sync/client/client.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/plugin.ts',
      'packages/plitejs/src/sync/react/hooks.ts',
      'packages/platejs/src/sync/'
    ),
    key: [],
  },
  {
    name: 'viewport-lease-budget-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:viewport-lease-budget-invariants',
    light: 'pnpm check:viewport-lease-budget-invariants --light',
    invariant:
      'Collaborative viewport/follow/spotlight wire validation, welcome.peer self-follow checks, O(1) presence channel isolation, #13/#18/downgrade/hibernation confinement and bounded presence_state batching, cross-backend SyncActorLease soft block/range reservations with zero-disclosure conflict intersections and opt-in respectReservations, and deterministic #10/#15 mutation-budget guards hold.',
    fix: 'Fix packages/plitejs/src/{core/mutation-budget.ts,core/speculative.ts,sync/wire/presence.ts,sync/client/presence.ts,sync/client/client.ts,sync/plugin.ts,sync/react/hooks.ts,sync/server/storage.ts,sync/server/memory-storage.ts,sync/cloudflare/storage.ts,sync/postgres/storage.ts,sync/server/server.ts} and rerun pnpm check viewport-lease-budget-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/viewport-lease-budget-invariants.ts',
      'packages/plitejs/src/core/mutation-budget.ts',
      'packages/plitejs/src/core/speculative.ts',
      'packages/plitejs/src/interfaces/speculative.ts',
      'packages/plitejs/src/sync/wire/presence.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/client/presence.ts',
      'packages/plitejs/src/sync/client/client.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/plugin.ts',
      'packages/plitejs/src/sync/react/hooks.ts',
      'packages/plitejs/src/sync/server/storage.ts',
      'packages/plitejs/src/sync/server/memory-storage.ts',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/postgres/storage.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/platejs/src/ai/lib/editorAgentSync.internal.ts'
    ),
    key: [],
  },
  {
    name: 'outbox-actor-leases-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:outbox-actor-leases-invariants',
    light: 'pnpm check:outbox-actor-leases-invariants --light',
    invariant:
      'Pure synchronous defineTrigger origin/hopDepth fencing, atomic outbox commit/dedup/cap-rollback/claim-ack token fencing and reset survival, durable projection cursor delta/compaction/reset/CAS parity, durable actor lease monotonic generation fencing under overlapping async races, and #13 lens non-interference hold.',
    fix: 'Fix packages/plitejs/src/core/trigger.ts or packages/plitejs/src/sync/{server,cloudflare,postgres}/ and rerun pnpm check outbox-actor-leases-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/outbox-actor-leases-invariants.ts',
      'packages/plitejs/src/core/trigger.ts',
      'packages/plitejs/src/sync/server/storage.ts',
      'packages/plitejs/src/sync/server/storage-helpers.ts',
      'packages/plitejs/src/sync/server/memory-storage.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/postgres/storage.ts'
    ),
    key: [],
  },
  {
    name: 'federated-mounts-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:federated-mounts-invariants',
    light: 'pnpm check:federated-mounts-invariants --light',
    invariant:
      'Outbox retry backoff, non-burning rate-limit nacks, poison-pill DLQ quarantine, generation-fenced DLQ replay/discard, separate live vs DLQ caps, legacy SQLite schema migration, named-root structural reference identity across local/sync/v4 COW transforms, and fail-closed two-way ExternalMountContract echo guards with atomic server inbound/outbox delivery hold.',
    fix: 'Fix packages/plitejs/src/sync/{wire/external-mount,server/*,cloudflare/*,postgres/*}.ts or packages/plitejs/src/core/{owner-store,state-view,transaction-runner,anchor-state,trigger,change/*}.ts and rerun pnpm check federated-mounts-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/federated-mounts-invariants.ts',
      'packages/plitejs/src/sync/wire/external-mount.ts',
      'packages/plitejs/src/sync/wire/external-mount-ledger.ts',
      'packages/plitejs/src/sync/server/external-mount.ts',
      'packages/plitejs/src/sync/server/outbox-types.ts',
      'packages/plitejs/src/sync/server/storage.ts',
      'packages/plitejs/src/sync/server/storage-helpers.ts',
      'packages/plitejs/src/sync/server/memory-storage.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/postgres/storage.ts',
      'packages/plitejs/src/core/trigger.ts',
      'packages/plitejs/src/core/owner-store.ts',
      'packages/plitejs/src/core/state-view.ts',
      'packages/plitejs/src/core/transaction-runner.ts',
      'packages/plitejs/src/core/anchor-state.ts',
      'packages/plitejs/src/core/change/document-change.ts',
      'packages/plitejs/src/core/change/v4/apply.ts',
      'packages/plitejs/src/core/change/v4/lower.ts',
      'packages/plitejs/src/core/change/v4/rebase.ts'
    ),
    key: [],
  },
  {
    name: 'blob-store-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:blob-store-invariants',
    light: 'pnpm check:blob-store-invariants --light',
    invariant:
      '64-bit streaming SHA-256 differential equivalence, chunked half-open range reads and write-stream poisoning, object-owned concurrent abort/GC isolation, authorization-domain E2EE signed blob slots with role rejection and O(1) rewrap / streaming reencrypt, fail-closed workspace GC and ref-driven egress gating, filesystem storage adapter, and sniffed non-script MIME URL cache hold.',
    fix: 'Fix packages/plitejs/src/workspace/blobs/, packages/plitejs/src/core/sha256.ts, or packages/plitejs/src/sync/local/crypto.ts; debug with pnpm check:blob-store-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/blob-store-invariants.ts',
      'packages/plitejs/src/workspace/blobs/',
      'packages/plitejs/src/core/sha256.ts',
      'packages/plitejs/src/sync/local/crypto.ts'
    ),
    key: [],
  },
  {
    name: 'timeline-anchor-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:timeline-anchor-invariants',
    light: 'pnpm check:timeline-anchor-invariants --light',
    invariant:
      'Deterministic 60-fps timeline frame round-trip across standard frame rates, cubic-bezier Newton+bisection solver with overshoot preservation, O(log K) track differential equivalence with total same-timestamp ordering, serialized re-entrant seeks, half-open loop wrap, zero editor commits on seeks, view-confined #1 session/document record bindings, and release/destroy lifecycle teardown hold.',
    fix: 'Fix packages/plitejs/src/timeline/ or packages/plitejs/src/core/plugin-lifecycle.ts; debug with pnpm check:timeline-anchor-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/timeline-anchor-invariants.ts',
      'packages/plitejs/src/timeline/',
      'packages/plitejs/src/react/anchor-geometry.ts',
      'packages/plitejs/src/react/hooks/use-timeline.ts',
      'packages/plitejs/src/react/hooks/use-anchor-geometry.ts'
    ),
    key: [],
  },
  {
    name: 'geometry-invariants',
    cores: 2,
    land: true,
    private: true,
    run: 'pnpm check:geometry-invariants',
    light: 'pnpm check:geometry-invariants --light',
    invariant:
      'cutRect matches an independent edge-rule oracle across zero-width carets, edge-touching spans, and degenerate clips; bindGeometryDOMObservers uses ownerDocument.defaultView observers and nested ShadowRoot scroll listeners with leak-free teardown; enqueueGeometryBatchTask runs all anchor reads before writes with O(1) per-frame GeometryFrameReadCache reuse; dom-geometry line-edge placement prioritizes visual-row graphemes on mixed-height rows; and geometry owners keep a single rect/clip/observer/batch owner.',
    fix: 'Fix packages/plitejs/src/react/{geometry-frame.internal,anchor-geometry,range-anchor-geometry,line-box-anchors,range-geometry}.ts or packages/plitejs/src/dom/plugin/dom-geometry.ts; debug with pnpm check:geometry-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/geometry-invariants.ts',
      'packages/plitejs/src/dom/plugin/dom-geometry.ts',
      'packages/plitejs/src/dom/plugin/dom-drag-scroll.ts',
      'packages/plitejs/src/dom/utils/container-frame.ts',
      'packages/plitejs/src/react/geometry-frame.internal.ts',
      'packages/plitejs/src/react/range-geometry.ts',
      'packages/plitejs/src/react/anchor-geometry.ts',
      'packages/plitejs/src/react/range-anchor-geometry.ts',
      'packages/plitejs/src/react/line-box-anchors.ts'
    ),
    key: [],
  },
  {
    name: 'resilient-range-anchors-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:resilient-range-anchors-invariants',
    light: 'pnpm check:resilient-range-anchors-invariants --light',
    invariant:
      'Headless W3C TextQuoteAnchor capture/relocation matches an independent O(N*M) exact+Levenshtein oracle across short (Myers <=32) and long (Ukkonen >32) quotes, surrogate pairs, inline/block voids, fill.N hint guards, ambiguous ties, and named-root/EditorLens confinement; editor.read.authored.viewBlocks preserves block/range/lens/member-vs-group parity and ownerless hidden []; requestMeasure survives mount/unmount/remount and arms 1 task for read-only callers.',
    fix: 'Fix packages/plitejs/src/core/text-quote-anchor.ts, packages/plitejs/src/authored/authored.ts, or packages/plitejs/src/react/{request-measure,geometry-frame.internal,range-anchor-geometry,line-box-anchors}.ts; debug with pnpm check:resilient-range-anchors-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/resilient-range-anchors-invariants.ts',
      'packages/plitejs/src/core/text-quote-anchor.ts',
      'packages/plitejs/src/authored/authored.ts',
      'packages/plitejs/src/authored/ledger/book.ts',
      'packages/plitejs/src/dom/utils/container-frame.ts',
      'packages/plitejs/src/react/request-measure.ts',
      'packages/plitejs/src/react/geometry-frame.internal.ts',
      'packages/plitejs/src/react/range-anchor-geometry.ts',
      'packages/plitejs/src/react/line-box-anchors.ts',
      'packages/plitejs/src/react/hooks/use-range-anchor-geometry.ts',
      'packages/plitejs/src/react/hooks/use-line-box-anchors.ts'
    ),
    key: [],
  },
  {
    name: 'grid-window-columns-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:grid-window-columns-invariants',
    light: 'pnpm check:grid-window-columns-invariants --light',
    invariant:
      'Pure-TS 2D GridWindowMap differential linear-oracle parity, unconditional segment pixel conservation across pinned/retained/paged row breaks, bounded <=400-cell 50k x 50 staircase-span scale, O(1) span-free grid selection windowing, minimax-optimal balancePageColumns parity against exhaustive DP, CSS 2.1 margin-collapse inverse, and multi-column full vs incremental slicer parity hold.',
    fix: 'Fix packages/plitejs/src/core/{grid-window-map,grid-selection}.ts, packages/plitejs/src/react/virtualized/use-grid-window.ts, or packages/plitejs/src/pagination/{index,columns.internal,page-slicer.internal,react}.ts*; debug with pnpm check:grid-window-columns-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/grid-window-columns-invariants.ts',
      'packages/plitejs/src/core/grid-window-map.ts',
      'packages/plitejs/src/core/grid-selection.ts',
      'packages/plitejs/src/core/height-map.ts',
      'packages/plitejs/src/react/selection-decorations.ts',
      'packages/plitejs/src/react/viewport-bridge.ts',
      'packages/plitejs/src/react/virtualized.tsx',
      'packages/plitejs/src/react/virtualized/use-grid-window.ts',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/columns.internal.ts',
      'packages/plitejs/src/pagination/page-slicer.internal.ts',
      'packages/plitejs/src/pagination/react.tsx'
    ),
    key: [],
  },
  {
    name: 'virtualized-a11y-chrome-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:virtualized-a11y-chrome-invariants',
    light: 'pnpm check:virtualized-a11y-chrome-invariants --light',
    invariant:
      'W3C ARIA 1.3 1-based virtualized grid counts/indices/span-origin resolution (up to 50k x 50), strict feed/list block-flow role gating (zero prohibited attrs on textbox/generic), 1D/2D trailing-edge viewport-jump coalescing and anti-spam laws, and #2 definePageSettingsIndex differential parity + zero-scan work-count gate on 10,000-block typing and post-break edits hold.',
    fix: 'Fix packages/plitejs/src/react/editable/aria-roles.ts, packages/plitejs/src/react/components/{editable,editable-text-blocks,editable-virtualized-block-flow,editor-announcement-live-region}.tsx, packages/plitejs/src/react/virtualized/{viewport-a11y.internal,grid-window-helpers.internal,use-grid-window}.ts, or packages/plitejs/src/pagination/{index,react}.ts*; debug with pnpm check:virtualized-a11y-chrome-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/virtualized-a11y-chrome-invariants.ts',
      'packages/plitejs/src/react/editable/aria-roles.ts',
      'packages/plitejs/src/react/components/editable.tsx',
      'packages/plitejs/src/react/components/editable-text-blocks.tsx',
      'packages/plitejs/src/react/components/editable-virtualized-block-flow.tsx',
      'packages/plitejs/src/react/components/editor-announcement-live-region.tsx',
      'packages/plitejs/src/react/viewport-plan.ts',
      'packages/plitejs/src/react/virtualized.tsx',
      'packages/plitejs/src/react/virtualized/viewport-a11y.internal.ts',
      'packages/plitejs/src/react/virtualized/grid-window-helpers.internal.ts',
      'packages/plitejs/src/react/virtualized/use-grid-window.ts',
      'packages/plitejs/src/react/virtualized/use-height-map-viewport.ts',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/react.tsx',
      'packages/platejs/src/page-chrome/page-chrome-02.ts'
    ),
    key: [],
  },
  {
    name: 'interchange-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:interchange-invariants',
    light: 'pnpm check:interchange-invariants --light',
    invariant:
      'Pure-TS InterchangeTree allowlist sanitizer idempotence and round-trip mXSS safety against parse5 oracle, URL/CSS safety floor, open ContentSlice and #18 SchemaLens wrapNode bijection, headless #22 TextQuoteAnchor capture/relocation, fail-closed #24 authored review admission, transactional Consumable rollback, and post-bag re-sanitized unknown-attribute preservation hold.',
    fix: 'Fix packages/plitejs/src/interchange/, packages/plitejs/src/core/{text-quote-anchor,schema-lens}.ts; debug with pnpm check:interchange-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/interchange-invariants.ts',
      'packages/plitejs/src/interchange/',
      'packages/plitejs/src/core/text-quote-anchor.ts',
      'packages/plitejs/src/core/schema-lens.ts',
      'packages/platejs/src/interchange/',
      'packages/platejs/src/internal/utils/urlPolicy.ts',
      'packages/platejs/src/lib/plugins/html/cssSafety.internal.ts',
      'packages/platejs/src/lib/plugins/html/cssLexer.internal.ts'
    ),
    key: [],
  },
  {
    name: 'heightmap-pagination-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:heightmap-pagination-invariants',
    light: 'pnpm check:heightmap-pagination-invariants --light',
    invariant:
      'Persistent B-tree HeightMap balance and differential linear-oracle parity across splices/measurements/pushes/oracle updates, single-frame requestMeasure read-before-write batching with unrelated timer isolation and deferred re-entrancy, intrinsic PaginationFrameCache exact-width/LRU/margin-collapse laws, incremental page-slicer splittable/constant-shift/multi-section oddPage parity, and strict ascending in-flow paged viewport partitions hold.',
    fix: 'Fix packages/plitejs/src/core/height-map.ts, packages/plitejs/src/react/{request-measure,viewport-plan,viewport-bridge,virtualized}.ts*, or packages/plitejs/src/pagination/; debug with pnpm check:heightmap-pagination-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/heightmap-pagination-invariants.ts',
      'packages/plitejs/src/core/height-map.ts',
      'packages/plitejs/src/react/request-measure.ts',
      'packages/plitejs/src/react/viewport-plan.ts',
      'packages/plitejs/src/react/viewport-bridge.ts',
      'packages/plitejs/src/react/viewport-boundary.tsx',
      'packages/plitejs/src/react/virtualized.tsx',
      'packages/plitejs/src/react/virtualized/use-height-map-viewport.ts',
      'packages/plitejs/src/pagination/index.ts',
      'packages/plitejs/src/pagination/frame-cache.internal.ts',
      'packages/plitejs/src/pagination/page-slicer.internal.ts',
      'packages/plitejs/src/pagination/react.tsx'
    ),
    key: [],
  },
  {
    name: 'workspace-query-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:workspace-query-invariants',
    light: 'pnpm check:workspace-query-invariants --light',
    invariant:
      'Differential ShapeFilter-to-SQLite equivalence, strict external-content FTS5 (rank=1) integrity and hostile query compilation, EXPLAIN QUERY PLAN generated-column index usage without temp sorts, and 10k-note / 100k-record scale targets hold.',
    fix: 'Fix packages/plitejs/src/workspace/query/ or packages/plitejs/src/workspace/{shape-filter,workspace}.ts; debug with pnpm check:workspace-query-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-query-invariants.ts',
      'packages/plitejs/src/workspace/query/',
      'packages/plitejs/src/workspace/shape-filter.ts',
      'packages/plitejs/src/workspace/workspace.ts'
    ),
    key: [],
  },
  {
    name: 'workspace-ivm-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:workspace-ivm-invariants',
    light: 'pnpm check:workspace-ivm-invariants --light',
    invariant:
      'Pure-TS Z-set IVM (filter, project, inner/left/leftMulti hashJoin, overflow-safe Shewchuk aggregate, O(log N) sortTopK) matches an independent batch oracle across random mutations, native FTS5 fields/orderBy/offset and recursive CTE queryHierarchy hold with/without generated columns, exec-only failures and revocations fail closed, and 100k-record delta updates execute in O(log N) comparisons with early cutoff.',
    fix: 'Fix packages/plitejs/src/workspace/query/ (or ivm/*) and rerun pnpm check:workspace-ivm-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/workspace-ivm-invariants.ts',
      'packages/plitejs/src/workspace/query/',
      'packages/plitejs/src/workspace/react/query.ts'
    ),
    key: [],
  },
  {
    name: 'search-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:search-invariants',
    light: 'pnpm check:search-invariants --light',
    invariant:
      'Streaming createSearchCursor matches an independent flat text-run oracle across randomized Unicode/void/regex/concurrent runs; #27 createSkeletonSearchCursor obeys bounded-batch work counts with zero full-doc hydration and fails closed on drift; matchNodes isolates branch captures and blocks prototype traversal; searchWorkspace and replaceInWorkspace enforce #4/#13 EditorLens confinement on open and cold docs, coalesce disjoint MultiBuffer excerpts, roll back atomically on partial refusal, and undo in one #14 step; #5/#17 virtualized search decorations narrow to mounted blocks with lazy scroll refresh; and #9/#20 hybridSearchDocs preserves byte-identical two-world ACL non-interference, invalidation purging, and Worker RPC Float32Array round-trips.',
    fix: 'Fix packages/plitejs/src/search/, packages/plitejs/src/workspace/search.ts, or packages/plitejs/src/workspace/query/{hybrid,store,worker}.ts; debug with pnpm check:search-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/search-invariants.ts',
      'packages/plitejs/src/search/',
      'packages/platejs/src/search/',
      'packages/platejs/src/features/find/',
      'packages/plitejs/src/workspace/search.ts',
      'packages/plitejs/src/workspace/search-types.ts',
      'packages/plitejs/src/workspace/search-replace.ts',
      'packages/plitejs/src/workspace/query/hybrid.ts',
      'packages/plitejs/src/workspace/query/store.ts',
      'packages/plitejs/src/workspace/query/worker.ts'
    ),
    key: [],
  },
  {
    name: 'worker-transport-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:worker-transport-invariants',
    light: 'pnpm check:worker-transport-invariants --light',
    invariant:
      'RemoteEditorHost and RemoteEditorClient preserve exact canonicalDocumentDigest convergence across multi-client concurrent edits, PN-Counter/OR-Set/history:retain reject rollbacks, single-publication ack-before-followup-delta ordering, zero mirror rollback on uncontested 16ms typing, rebased-write #26 IME ComposingGate quarantine and overflow watermarked resync, #31 diagnostic decoration streaming with optimistic range mapping, #23 4-arm selection mirroring, causal call() watermarks, read-only RPC guards, untrusted wire isolation, >=3x main-thread work cut, and >=10x mobile bridge wire-byte cut.',
    fix: 'Fix packages/plitejs/src/worker/; debug with pnpm check:worker-transport-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/worker-transport-invariants.ts',
      'packages/plitejs/src/worker/',
      'packages/platejs/src/worker/'
    ),
    key: [],
  },
  {
    name: 'calc-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:calc-invariants',
    light: 'pnpm check:calc-invariants --light',
    invariant:
      'PN-Counter and O(writers) OR-Set semilattice laws, V4 record counter TP1 (including record-meta) and drop-wins policy, 3-replica LocalOplog observed-remove and counter convergence, scoped lens ACLs, and CalcGraph range-node compression (>=100x edit work and edge reduction on 50k cells / 100 ranges vs full recompute and uncompressed control, O(N) prefix chaining, 50k iterative chain, IEEE-754 non-drift, dynamic cycle recovery, and cross-doc workspace propagation) hold.',
    fix: 'Fix packages/plitejs/src/calc/, packages/plitejs/src/core/{crdt-aggregates,record-crdt,change/v4/record-delta,change/v4/record-steps}.ts, or packages/plitejs/src/sync/local/{oplog,oplog-format}.ts; debug with pnpm check:calc-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/calc-invariants.ts',
      'packages/plitejs/src/calc/',
      'packages/plitejs/src/core/crdt-aggregates.ts',
      'packages/plitejs/src/core/record-crdt.ts',
      'packages/plitejs/src/core/change/v4/record-delta.ts',
      'packages/plitejs/src/core/change/v4/record-steps.ts',
      'packages/plitejs/src/sync/local/oplog.ts',
      'packages/plitejs/src/sync/local/oplog-format.ts',
      'packages/platejs/src/calc/'
    ),
    key: [],
  },
  {
    name: 'diagnostics-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:diagnostics-invariants',
    light: 'pnpm check:diagnostics-invariants --light',
    invariant:
      'Multi-owner (owner, docId) DiagnosticStore equivalence against an independent reference Map, opaque ID uniqueness and producer lease fencing, 10k-block O(dirty) incremental locality (<=2 analyzer calls per single-block edit), async staleness/destroy fencing, relocated #22 TextQuoteAnchor write refusal (relocated-unverified), proposing-mode pending-deletion framing, custom-action rollback on false, overlap-free atomic batch undo, and atomic multi-doc WorkspaceBranch intent: propose merges with MultiBuffer decorations and ACL purge hold.',
    fix: 'Fix packages/plitejs/src/diagnostics/, packages/plitejs/src/workspace/{diagnostics,diagnostics-host,workspace,multibuffer}.ts, packages/plitejs/src/workspace/react/diagnostics.ts, or packages/platejs/src/features/lint/lib/BaseLintPlugin.ts; debug with pnpm check:diagnostics-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/diagnostics-invariants.ts',
      'packages/plitejs/src/diagnostics/',
      'packages/plitejs/src/workspace/diagnostics.ts',
      'packages/plitejs/src/workspace/diagnostics-host.ts',
      'packages/plitejs/src/workspace/react/diagnostics.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/multibuffer.ts',
      'packages/platejs/src/diagnostics/',
      'packages/platejs/src/features/lint/lib/BaseLintPlugin.ts'
    ),
    key: [],
  },
  {
    name: 'multi-tab-sync-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:multi-tab-sync-invariants',
    light: 'pnpm check:multi-tab-sync-invariants --light',
    invariant:
      'MultiTabCoordinator enforces <=1 active exclusive leader with drain-before-release, strict monotonic epoch fencing with epoch-nack recovery, single physical WebSocket multiplexing across SyncServer and WorkspaceSyncServer preserving per-tab grants/#13 lenses/presence, opt-in SQLite/OPFS StorageAdapter exclusivity without double-writing localSync imports, leader-ordered offline Workspace V4 rebase convergence, failover-surviving #20 WorkspaceQueryStore IVM watches, and SharedWorker host parity with broadcast-locks fallback.',
    fix: 'Fix packages/plitejs/src/sync/wire/multi-tab*.ts, packages/plitejs/src/sync/{client/coordinated-transport,server/multiplex,local/coordinated-storage}.ts, or packages/plitejs/src/workspace/{coordinated-transport,coordinated-cohort,server/multiplex,query/coordinated-store}.ts and rerun pnpm check:multi-tab-sync-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/multi-tab-sync-invariants.ts',
      'packages/plitejs/src/sync/wire/locks.ts',
      'packages/plitejs/src/sync/wire/multi-tab-types.ts',
      'packages/plitejs/src/sync/wire/multi-tab-coordinator.ts',
      'packages/plitejs/src/sync/wire/multi-tab-mux.ts',
      'packages/plitejs/src/sync/client/coordinated-transport.ts',
      'packages/plitejs/src/sync/server/multiplex.ts',
      'packages/plitejs/src/sync/local/coordinated-storage.ts',
      'packages/plitejs/src/workspace/server/multiplex.ts',
      'packages/plitejs/src/workspace/coordinated-transport.ts',
      'packages/plitejs/src/workspace/coordinated-cohort.ts',
      'packages/plitejs/src/workspace/query/coordinated-store.ts'
    ),
    key: [],
  },
  {
    name: 'chunked-sync-hydration-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:chunked-sync-hydration-invariants',
    light: 'pnpm check:chunked-sync-hydration-invariants --light',
    invariant:
      'Bidirectional zero-escaping c: chunk framing lifts the 4 MiB wire/storage limit with surrogate-safe SHA-256 verification, bounded aggregate memory and per-socket credit pools, non-starving snapshot ordering barriers, hibernation wake teardown, project-before-slice skeleton and block hydration via workspace.openSkeleton and WorkspaceQueryStore opt-in storeBlocks with O(1) 1-block updates and layout-keyed height hints, verify-before-write >4 MiB BlindRelay chunking, and >=90% wire byte savings at scale.',
    fix: 'Fix packages/plitejs/src/sync/wire/{chunking,skeleton,protocol,transport}.ts, packages/plitejs/src/sync/{server/server,client/writer,cloudflare/*,local/relay}.ts, or packages/plitejs/src/workspace/{skeleton-view,workspace,types,server/*,query/*,react/index}.ts and rerun pnpm check:chunked-sync-hydration-invariants --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/chunked-sync-hydration-invariants.ts',
      'packages/plitejs/src/sync/wire/chunking.ts',
      'packages/plitejs/src/sync/wire/skeleton.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/wire/transport.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/sync/server/client-message.ts',
      'packages/plitejs/src/sync/server/multiplex.ts',
      'packages/plitejs/src/sync/client/writer.ts',
      'packages/plitejs/src/sync/cloudflare/storage.ts',
      'packages/plitejs/src/sync/cloudflare/room.ts',
      'packages/plitejs/src/sync/cloudflare/connections.ts',
      'packages/plitejs/src/sync/cloudflare/blind-relay.ts',
      'packages/plitejs/src/sync/local/relay.ts',
      'packages/plitejs/src/workspace/skeleton-view.ts',
      'packages/plitejs/src/workspace/workspace.ts',
      'packages/plitejs/src/workspace/types.ts',
      'packages/plitejs/src/workspace/socket-codec.ts',
      'packages/plitejs/src/workspace/server/index.ts',
      'packages/plitejs/src/workspace/server/multiplex.ts',
      'packages/plitejs/src/workspace/coordinated-transport.ts',
      'packages/plitejs/src/workspace/query/schema.ts',
      'packages/plitejs/src/workspace/query/store.ts',
      'packages/plitejs/src/workspace/query/worker.ts',
      'packages/plitejs/src/workspace/react/index.ts'
    ),
    key: [],
  },
  {
    name: 'provenance-capabilities-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:provenance-capabilities-invariants',
    light: 'pnpm check:provenance-capabilities-invariants --light',
    invariant:
      'Pure-TS WebCrypto did:key Ed25519 commit signatures, C2PA-shaped provenance assertions, Merkle-DAG depHashes + shallowRootHashes + baseAttestation, monotonic CapabilityToken attenuation chains + convergent G-Set revocations + causal revokedCutoff, audience-signed CapabilityInvocation proof-of-possession, SyncGrant.scope -> #4/#13 EditorLens enforcement (including authored internal records, projectRead preservation, custom projectionKey isolation, and live isGrantRevoked teardown), and verifiable HashChainDigest audit exports hold without escalation or forgery.',
    fix: 'Fix packages/plitejs/src/sync/wire/{did-key,provenance,capability,capability-lens,hash-chain}.ts, packages/plitejs/src/sync/local/{audit,oplog-format,oplog,plugin}.ts, or packages/plitejs/src/sync/server/{capability-auth,grant,server}.ts and rerun pnpm check:provenance-capabilities-invariants',
    affected: runsScript(
      'packages/plitejs/scripts/provenance-capabilities-invariants.ts',
      'packages/plitejs/src/sync/wire/did-key.ts',
      'packages/plitejs/src/sync/wire/provenance.ts',
      'packages/plitejs/src/sync/wire/capability.ts',
      'packages/plitejs/src/sync/wire/capability-lens.ts',
      'packages/plitejs/src/sync/wire/hash-chain.ts',
      'packages/plitejs/src/sync/wire/protocol.ts',
      'packages/plitejs/src/sync/local/audit.ts',
      'packages/plitejs/src/sync/local/crypto.ts',
      'packages/plitejs/src/sync/local/oplog-format.ts',
      'packages/plitejs/src/sync/local/oplog.ts',
      'packages/plitejs/src/sync/local/plugin.ts',
      'packages/plitejs/src/sync/server/capability-auth.ts',
      'packages/plitejs/src/sync/server/grant.ts',
      'packages/plitejs/src/sync/server/server.ts',
      'packages/plitejs/src/core/authored-runtime.ts',
      'packages/plitejs/src/core/lens-runtime.ts'
    ),
    key: [],
  },
  {
    name: 'markdown-bridge-invariants',
    cores: 2,
    private: true,
    run: 'pnpm check:markdown-bridge-invariants',
    light: 'pnpm check:markdown-bridge-invariants --light',
    invariant:
      'Native [[wikilink]]/![[embed]] round-trips and CommonMark non-interference, span-preserving Markdown untouched-byte invariants, 3-way disk-vs-CRDT convergence with non-Markdown root/frontmatter survival, single-authority folder locks, and unforgeable fail-closed CloudSafeReceipt checks hold.',
    fix: 'Fix packages/plitejs/src/workspace/{fs-adapter,authority-lock,frontmatter-cloud-safe,rebind-ids,fs-bridge}.ts or packages/platejs/src/{markdown,features/reference,workspace}/ and rerun pnpm check markdown-bridge-invariants',
    affected: runsScript(
      'packages/platejs/scripts/markdown-bridge-invariants.ts',
      'packages/plitejs/src/workspace/fs-adapter.ts',
      'packages/plitejs/src/workspace/authority-lock.ts',
      'packages/plitejs/src/workspace/frontmatter-cloud-safe.ts',
      'packages/plitejs/src/workspace/rebind-ids.ts',
      'packages/plitejs/src/workspace/fs-bridge.ts',
      'packages/platejs/src/markdown/lib/internal/markdownWikilinks.ts',
      'packages/platejs/src/markdown/lib/internal/markdownSpans.ts',
      'packages/platejs/src/features/reference/lib/BaseReferencePlugin.ts',
      'packages/platejs/src/workspace/index.ts'
    ),
    key: [],
  },
  {
    name: 'sync-simulation',
    cores: 4,
    private: true,
    run: 'pnpm check:sync-simulation',
    light: 'pnpm check:sync-simulation --light',
    invariant:
      'Multi-tab sync converges across crashes, lost receipts, checkpoints, projected views, leases, grants, CAS heads, and authored proposals while hitting all witness floors.',
    fix: 'Fix packages/plitejs/src/sync/; debug with pnpm check:sync-simulation --seed=<n>',
    affected: runsScript(
      'packages/plitejs/scripts/sync-simulation.ts',
      'packages/plitejs/scripts/check-harness.ts',
      'packages/plitejs/test/support/sync-world.ts'
    ),
    key: [],
  },
  {
    name: 'authored-recording',
    cores: 8,
    private: true,
    optIn: '--audit',
    run: 'pnpm check:authored-recording',
    light: 'pnpm check:authored-recording --light',
    invariant:
      'Commands recorded in Suggesting/Editing accept to plain-editor output, reject to before, undo/redo cleanly, and keep the review ledger equal to the kernel.',
    fix: "Fix authored recording in packages/plitejs/src/authored/; debug with pnpm check:authored-recording --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/authored-recording-order.ts',
      'packages/plitejs/scripts/authored-recording-order',
      'packages/plitejs/scripts/authored-documents',
      'packages/plitejs/scripts/check-harness',
      'packages/plitejs/scripts/letter-commands',
      'packages/plitejs/test/support/',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'undo-redo-history',
    cores: 4,
    private: true,
    optIn: '--audit',
    run: 'pnpm check:undo-redo-history',
    light: 'pnpm check:undo-redo-history --light',
    invariant:
      'Undo/redo restores exact document and caret across grouping modes, remote edits, and JSON history restore.',
    fix: "Fix packages/plitejs/src/history/; debug with pnpm check:undo-redo-history --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/undo-redo-history.ts',
      'packages/plitejs/scripts/undo-redo-history',
      'packages/plitejs/scripts/authored-documents',
      'packages/plitejs/scripts/check-harness',
      'packages/plitejs/scripts/letter-commands',
      'packages/plitejs/test/support/',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'delete-paste-ranges',
    cores: 4,
    private: true,
    optIn: '--audit',
    run: 'pnpm check:delete-paste-ranges',
    light: 'pnpm check:delete-paste-ranges --light',
    invariant:
      'Exhaustive delete, paste, cut, typing, Return, and bold ranges keep outside text, read-only guards, required titles, canonical schema, and single-step undo.',
    fix: "Fix packages/plitejs range/delete/paste modules; debug with pnpm check:delete-paste-ranges --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/plitejs/scripts/delete-paste-ranges.ts',
      'packages/plitejs/scripts/delete-paste-ranges',
      'packages/plitejs/scripts/authored-documents',
      'packages/plitejs/scripts/check-harness',
      'packages/plitejs/test/support/',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'docx-import-report',
    cores: 4,
    run: 'pnpm check:docx-import-report',
    light: true,
    invariant:
      'Strict DOCX import keeps every visible Word text and painted header/footer without refusing the plain-text control file.',
    fix: 'Fix packages/platejs/src/docx/import/ and rerun pnpm check docx-import-report',
    affected: runsScript(
      'packages/platejs/scripts/docx-import-report.ts',
      'packages/platejs/scripts/docx-import-report'
    ),
    key: [],
  },
  {
    name: 'docx-round-trip',
    cores: 4,
    run: 'pnpm check:docx-round-trip',
    light: true,
    invariant:
      'Supported Plate documents export/re-import through DOCX losslessly and idempotently without DOM globals, preserving comments, review projections, and honest loss diagnostics.',
    fix: 'Fix packages/platejs/src/docx/ or plugin formats.docx; debug with pnpm check:docx-round-trip --part=<part> --seed=<n>',
    affected: runsScript(
      'packages/platejs/scripts/docx-round-trip.ts',
      'packages/platejs/scripts/docx-round-trip'
    ),
    key: [],
  },
  {
    name: 'markdown-round-trip',
    optIn: '--audit',
    cores: 4,
    private: true,
    run: 'pnpm check:markdown-round-trip && bun test ./packages/platejs/scripts/markdown-round-trip-previews.spec.ts',
    light: true,
    invariant:
      'Accepted Markdown round-trips losslessly across line endings/front matter and incremental stream() chunkings match fresh parses.',
    fix: "Fix packages/platejs/src/markdown/; debug with pnpm check:markdown-round-trip --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/platejs/scripts/markdown-round-trip.ts',
      'packages/platejs/scripts/markdown-round-trip',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'table-grid',
    cores: 4,
    private: true,
    run: 'pnpm check:table-grid',
    light: 'pnpm check:table-grid --light',
    invariant:
      'Every table grid command keeps exact slot coverage and routes cell content per the Table editing spec.',
    fix: "Fix packages/platejs/src/features/table/; debug with pnpm check:table-grid --case='<id>' and shrink baseline with --lower",
    affected: runsScript(
      'packages/platejs/scripts/table-grid-commands.ts',
      'packages/platejs/scripts/table-grid-commands',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'comments-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:comments-invariants',
    light: 'pnpm check:comments-invariants --light',
    invariant:
      'Comment views stay confined, anchors survive remote upserts and undo/redo without teleporting, async mutations stay monotonic, and orphans clean up.',
    fix: "Fix packages/platejs/src/features/comments/; debug with pnpm check:comments-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/comments-invariants.ts',
      'packages/platejs/src/features/comments/',
      'packages/platejs/src/internal/comments/comment-anchor.internal.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'conversion-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:conversion-invariants',
    light: 'pnpm check:conversion-invariants --light',
    invariant:
      'HTML, Markdown, DOCX, Static HTML, Plain Text, and Table TSV boundaries validate options upfront, order diagnostics cleanly, isolate views, enforce URL/CSS safety, and round-trip losslessly.',
    fix: "Fix owning codec under packages/platejs/src/{lib/plugins/html,html,markdown,docx,internal/plugin}/; debug with pnpm check:conversion-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/conversion-invariants.ts',
      'packages/platejs/src/internal/plugin/conversionLaws.ts',
      'packages/platejs/src/internal/plugin/pluginFormatOperation.ts',
      'packages/platejs/src/internal/utils/urlPolicy.ts',
      'packages/platejs/src/lib/plugins/html/',
      'packages/platejs/src/html/server/',
      'packages/platejs/src/markdown/lib/',
      'packages/platejs/src/docx/',
      'packages/platejs/src/plain-text.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'upload-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:upload-invariants',
    light: 'pnpm check:upload-invariants --light',
    invariant:
      'Upload MIME routing, locked/deleted draft refusal, retry URL reuse, async teardown hygiene, and suggest-grant sync convergence hold.',
    fix: "Fix packages/platejs/src/{features,react/features}/upload/; debug with pnpm check:upload-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/upload-invariants.ts',
      'packages/platejs/src/features/upload/',
      'packages/platejs/src/react/features/upload/',
      'packages/plitejs/src/authored/facts/grant.ts',
      'packages/plitejs/src/authored/facts/writes.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'field-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:field-invariants',
    light: 'pnpm check:field-invariants --light',
    invariant:
      'Field cycle graphs, Kleene condition folding, name conflict detection, untrusted JSON server boundaries, fillRole admission, and HTML/Markdown codecs stay sound.',
    fix: "Fix packages/platejs/src/features/field/; debug with pnpm check:field-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/field-invariants.ts',
      'packages/platejs/src/features/field/',
      'packages/platejs/src/react/features/field/'
    ),
    key: [],
  },
  {
    name: 'find-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:find-invariants',
    light: 'pnpm check:find-invariants --light',
    invariant:
      'Incremental Find matches full scans with stable IDs, respects Unicode/regex rules, confines replace() against locks/voids/read-only views, rolls back cleanly, and converges under sync grants.',
    fix: "Fix packages/platejs/src/features/find/; debug with pnpm check:find-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/find-invariants.ts',
      'packages/platejs/src/features/find/',
      'packages/plitejs/src/internal/text-run.ts',
      'packages/plitejs/src/interfaces/node.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'persistence-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:persistence-invariants',
    light: 'pnpm check:persistence-invariants --light',
    invariant:
      'Persisted JSON round-trips meta/roots/records/selections losslessly, migrateDocument is idempotent, corrupt or mixed authored inputs fail closed, and migrateV54 upgrades cleanly.',
    fix: "Fix packages/platejs/src/migrations/ or packages/plitejs/src/core/{persisted-document,value-codec,document-fit}.ts; debug with pnpm check:persistence-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/persistence-invariants.ts',
      'packages/platejs/src/migrations/',
      'packages/plitejs/src/core/persisted-document.ts',
      'packages/plitejs/src/core/value-codec.ts',
      'packages/plitejs/src/core/document-fit.ts',
      'packages/plitejs/src/core/document-shape.ts',
      'packages/plitejs/src/core/json-fingerprint.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'agent-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:agent-invariants',
    light: 'pnpm check:agent-invariants --light',
    invariant:
      'EditorAgent enforces canary-free zero-oracle visibility filtering across hidden blocks/roots/comments and enforces WebMCP suggest/comment ceilings.',
    fix: "Fix packages/platejs/src/ai/; debug with pnpm check:agent-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/agent-invariants.ts',
      'packages/platejs/src/ai/'
    ),
    key: [],
  },
  {
    name: 'board-keyboard-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:board-keyboard-invariants',
    light: 'pnpm check:board-keyboard-invariants --light',
    invariant:
      'Board shortcut decoding, single-Window composedPath routing, Shadow DOM/modal clipboard bridge lifecycle and capability gates, immediate key recovery, and held-nudge/mode state machines hold with zero leaks.',
    fix: "Fix packages/platejs/src/react/features/board/board{Window,Clipboard,Keys,View,Pictures}.internal.ts; debug with pnpm check:board-keyboard-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/board-keyboard-invariants.ts',
      'packages/platejs/src/react/features/board/boardWindow.internal.ts',
      'packages/platejs/src/react/features/board/boardClipboard.internal.ts',
      'packages/platejs/src/react/features/board/boardKeys.internal.ts',
      'packages/platejs/src/react/features/board/boardPictures.internal.ts',
      'packages/platejs/src/react/features/board/boardResize.internal.ts',
      'packages/platejs/src/react/features/board/boardPicking.internal.ts',
      'packages/platejs/src/react/features/board/boardConnect.internal.ts',
      'packages/platejs/src/react/features/board/boardVoice.internal.ts',
      'packages/platejs/src/react/features/board/boardView.internal.ts'
    ),
    key: [],
  },
  {
    name: 'ink-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:ink-invariants',
    light: 'pnpm check:ink-invariants --light',
    invariant:
      'Ink anchoring stays deterministic and fails closed on edited marks, pure-JS SVG escapes safely, record GC/confinement hold, and sync/undo restore cleanly.',
    fix: 'Fix packages/platejs/src/features/ink/, editorAgent.ts, or record-policy.ts and rerun pnpm check ink-invariants',
    affected: runsScript(
      'packages/platejs/scripts/ink-invariants.ts',
      'packages/platejs/src/features/ink/',
      'packages/platejs/src/react/features/ink/',
      'packages/platejs/src/ai/lib/editorAgent.ts',
      'packages/plitejs/src/core/record-policy.ts'
    ),
    key: [],
  },
  {
    name: 'link-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:link-invariants',
    light: 'pnpm check:link-invariants --light',
    invariant:
      'Navigation URL floor, autolink/Markdown input rules, atomic per-block link upsert, ref: codecs, and reference drift/extraction hold safely.',
    fix: "Fix urlPolicy.ts or packages/platejs/src/features/{link,reference}/; debug with pnpm check:link-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/link-invariants.ts',
      'packages/platejs/src/internal/utils/urlPolicy.ts',
      'packages/platejs/src/features/link/',
      'packages/platejs/src/features/reference/'
    ),
    key: [],
  },
  {
    name: 'events-handlers-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:events-handlers-invariants',
    light: 'pnpm check:events-handlers-invariants --light',
    invariant:
      'KeyDown cancellation algebra, read-only/preview shortcut guards, OverridePlugin void/lock preservation, AffinityPlugin caret progress, and BlockPlaceholderPlugin scoping hold.',
    fix: "Fix event/override/affinity/placeholder modules in packages/platejs/src/; debug with pnpm check:events-handlers-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/events-handlers-invariants.ts',
      'packages/platejs/src/internal/plugin/OverridePlugin.ts',
      'packages/platejs/src/internal/plugin/compilePlateShortcuts.ts',
      'packages/platejs/src/internal/plugin/domHandlers.ts',
      'packages/platejs/src/lib/plugins/affinity/',
      'packages/platejs/src/react/components/EditorContentView.internal.tsx',
      'packages/platejs/src/react/plugin/DOMHandlers.ts',
      'packages/platejs/src/react/utils/BlockPlaceholderPlugin.tsx',
      'packages/platejs/src/react/utils/dispatchPlateShortcut.internal.ts',
      'packages/platejs/src/react/utils/pipeHandler.internal.ts',
      'packages/plitejs/src/react/editable/keyboard-input-strategy.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'plugin-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:plugin-invariants',
    light: 'pnpm check:plugin-invariants --light',
    invariant:
      'Plugin builders reject unknown keys and return frozen descriptors, DAG resolution and live compartment swaps stay sound, and core lifecycle/ID/state-field boundaries fail closed.',
    fix: "Fix plugin/lifecycle modules in packages/{platejs,plitejs}/src/; debug with pnpm check:plugin-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/plugin-invariants.ts',
      'packages/platejs/src/lib/plugin/',
      'packages/platejs/src/react/plugin/',
      'packages/platejs/src/react/editor/',
      'packages/platejs/src/internal/plugin/resolvePlugin.ts',
      'packages/platejs/src/internal/plugin/resolvePluginGraph.ts',
      'packages/platejs/src/internal/plugin/compilePlateModel.ts',
      'packages/platejs/src/internal/plugin/createPlateModelPublication.ts',
      'packages/platejs/src/internal/plugin/createPlateRuntimePlugins.ts',
      'packages/platejs/src/internal/utils/mergePlugins.ts',
      'packages/platejs/src/lib/editor/withPlite.ts',
      'packages/plitejs/src/core/plugin-definition.ts',
      'packages/plitejs/src/core/plugin.ts',
      'packages/plitejs/src/core/plugin-registry.ts',
      'packages/plitejs/src/core/commit.ts',
      'packages/plitejs/src/core/element-id.ts',
      'packages/plitejs/src/core/reserved-element-id.ts',
      'packages/plitejs/src/core/state-field.ts',
      'packages/plitejs/src/utils/node-keys.ts',
      'packages/plitejs/scripts/check-harness',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'root-lock-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:root-lock-invariants',
    light: 'pnpm check:root-lock-invariants --light',
    invariant:
      'Ancestor readOnly and BaseLockPlugin refuse writes locally and on SyncServer, unsafe root keys fail closed, and projected views isolate lock/unique/wrap caches.',
    fix: "Fix lock/root modules in packages/{platejs,plitejs}/src/; debug with pnpm check:root-lock-invariants --case='<id>'",
    affected: runsScript(
      'packages/platejs/scripts/root-lock-invariants.ts',
      'packages/platejs/src/features/lock/',
      'packages/platejs/src/features/callout/',
      'packages/platejs/src/features/details/',
      'packages/platejs/src/features/footnote/',
      'packages/plitejs/src/core/non-writable.ts',
      'packages/plitejs/src/core/element-owned-root-index.ts',
      'packages/plitejs/src/core/unique-values.ts',
      'packages/plitejs/src/editor/element-read-only.ts',
      'packages/plitejs/src/internal/root-location.ts',
      'packages/plitejs/src/sync/server/server.ts'
    ),
    key: [],
  },
  {
    name: 'styles-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:styles-invariants',
    light: 'pnpm check:styles-invariants --light',
    invariant:
      'Lexer-backed CSS safety, BaseKbdPlugin input-rule veto, BaseFormattingPlugin write confinement, FormatPainterPlugin lifecycle, and DOCX style round-trips hold.',
    fix: "Fix style/CSS/format-painter modules in packages/platejs/src/; debug with pnpm check:styles-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/styles-invariants.ts',
      'packages/platejs/src/features/basic-styles/',
      'packages/platejs/src/features/basic-nodes/lib/BaseMarkPlugins.ts',
      'packages/platejs/src/react/features/format-painter/',
      'packages/platejs/src/lib/plugins/html/cssLexer.internal.ts',
      'packages/platejs/src/lib/plugins/html/cssSafety.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlSafety.ts',
      'packages/platejs/src/lib/plugins/html/htmlRules.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlSerialize.internal.ts',
      'packages/platejs/src/lib/plugins/html/htmlStyleInline.internal.ts',
      'packages/platejs/src/markdown/lib/internal/markdownAttributes.ts',
      'packages/platejs/src/markdown/lib/internal/markdownMappings.ts',
      'packages/platejs/src/markdown/lib/serializer/convertPhrasingSerialize.ts',
      'packages/platejs/src/migrations/migratePlateV54Urls.internal.ts',
      'packages/platejs/src/internal/plugin/pluginInjectNodeProps.ts'
    ),
    key: [],
  },
  {
    name: 'list-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:list-invariants',
    light: 'pnpm check:list-invariants --light',
    invariant:
      'Live, DOM, and detached list markers agree across ancestor edits, compound invalidation stays O(affected), preset/codec/indent-lock laws hold, and registry/template list UI stays aligned without cut exports.',
    fix: "Fix list/indent modules in packages/platejs/src/ or list UI under apps/www and private-apps; debug with pnpm check:list-invariants --case='<id>' or --seed=<n>",
    affected: runsScript(
      'packages/platejs/scripts/list-invariants.ts',
      'packages/platejs/src/features/list/',
      'packages/platejs/src/features/indent/',
      'packages/platejs/src/internal/plugin/indentShift.ts',
      'packages/platejs/src/react/features/list/',
      'packages/platejs/src/docx/export/lib/',
      'packages/platejs/src/docx/internal/readDocxNumbering.ts',
      'apps/www/src/registry/components/editor/block-list.tsx',
      'apps/www/src/registry/components/editor/block-list-static.tsx',
      'apps/www/src/registry/components/editor/list-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/indent-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/block-menu.tsx',
      'apps/www/src/registry/components/editor/procedure-runner.tsx',
      'private-apps/potion/src/registry/components/editor/block-list.tsx',
      'private-apps/potion/src/registry/components/editor/block-list-static.tsx',
      'private-apps/potion/src/registry/components/editor/block-menu.tsx',
      'private-apps/potion/src/registry/components/editor/procedure-runner.tsx',
      'private-apps/paper/src/registry/components/editor/block-list.tsx',
      'private-apps/paper/src/registry/components/editor/block-list-static.tsx',
      'private-apps/paper/src/registry/components/editor/block-menu.tsx',
      'private-apps/paper/src/registry/components/editor/procedure-runner.tsx',
      'private-apps/agent/src/registry/components/editor/block-list.tsx'
    ),
    key: [],
  },
  {
    name: 'styles-toolbar-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:styles-toolbar-invariants',
    light: 'pnpm check:styles-toolbar-invariants --light',
    invariant:
      'Copied styles toolbar buttons uphold combobox/listbox ARIA, grid boundary keys, caller onClick/defaultPrevented forwarding, sticky format painter, and single ms-auto grouping.',
    fix: "Fix copied toolbar components under apps/www/src/registry/components/editor/; debug with pnpm check:styles-toolbar-invariants --case='<id>'",
    affected: runsScript(
      'apps/www/scripts/styles-toolbar-invariants.tsx',
      'apps/www/scripts/styles-toolbar-invariants-dom.ts',
      'apps/www/src/registry/components/editor/font-size-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/mark-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/clear-formatting-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/format-painter-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/more-toolbar-button.tsx'
    ),
    key: [],
  },
  {
    name: 'ui-focus-invariants',
    cores: 1,
    private: true,
    run: 'pnpm check:ui-focus-invariants',
    light: 'pnpm check:ui-focus-invariants --light',
    invariant:
      'Editor-coupled UI controls (version-history Restore/Restore selected, discussion CommentComposer submit/cancel, UploadElement cancel/embed, Plite linting Apply first fix, and toolbar buttons) never orphan focus onto document.body, detached nodes, or disabled buttons.',
    fix: "Restore focus to the owning editor, active composer, or restored slot control; debug with pnpm check:ui-focus-invariants --case='<id>'",
    affected: runsScript(
      'apps/www/scripts/ui-focus-invariants.tsx',
      'apps/www/scripts/styles-toolbar-invariants-dom.ts',
      'apps/www/src/app/(app)/examples/plite/_examples/linting.tsx',
      'apps/www/src/registry/components/editor/align-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/clear-formatting-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/comment.tsx',
      'apps/www/src/registry/components/editor/discussion.tsx',
      'apps/www/src/registry/components/editor/font-color-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/mark-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/upload.tsx',
      'apps/www/src/registry/examples/version-history-demo.tsx'
    ),
    key: [],
  },
  {
    name: 'callout-ui-invariants',
    cores: 1,
    land: true,
    private: true,
    run: 'pnpm check:callout-ui-invariants',
    light: 'pnpm check:callout-ui-invariants --light',
    invariant:
      'Callout and Details registry UI uphold live/static first-line alignment and template parity across Potion and Paper, BaseCalloutPlugin highest-mode and cross-container wrap targets, non-hardcoded DnD callout type checks, DetailsToolbarButton selector/disabled/focus invariants, and non-orphaning callout action focus return.',
    fix: "Fix the reported callout/details UI, container wrap, DnD type check, or Potion/Paper parity issue and rerun pnpm check callout-ui-invariants (or debug with pnpm check:callout-ui-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/callout-ui-invariants.tsx',
      'apps/www/scripts/styles-toolbar-invariants-dom.ts',
      'apps/www/src/registry/components/editor/callout.tsx',
      'apps/www/src/registry/components/editor/callout-static.tsx',
      'apps/www/src/registry/components/editor/details.tsx',
      'apps/www/src/registry/components/editor/details-static.tsx',
      'apps/www/src/registry/components/editor/details-toolbar-button.tsx',
      'apps/www/src/registry/components/editor/dnd.tsx',
      'packages/platejs/src/internal/plugin/containerBlocks.ts',
      'packages/platejs/src/features/callout/lib/BaseCalloutPlugin.ts',
      'packages/platejs/src/features/details/lib/BaseDetailsPlugin.ts',
      'private-apps/potion/src/registry/components/editor/callout.tsx',
      'private-apps/potion/src/registry/components/editor/callout-static.tsx',
      'private-apps/potion/src/registry/components/editor/details.tsx',
      'private-apps/potion/src/registry/components/editor/details-static.tsx',
      'private-apps/potion/src/registry/components/editor/details-toolbar-button.tsx',
      'private-apps/potion/src/registry/components/editor/dnd.tsx',
      'private-apps/paper/src/registry/components/editor/callout.tsx',
      'private-apps/paper/src/registry/components/editor/callout-static.tsx',
      'private-apps/paper/src/registry/components/editor/details.tsx',
      'private-apps/paper/src/registry/components/editor/details-static.tsx',
      'private-apps/paper/src/registry/components/editor/details-toolbar-button.tsx',
      'private-apps/paper/src/registry/components/editor/dnd.tsx',
      'private-apps/agent/src/registry/components/editor/dnd.tsx'
    ),
    key: [],
  },
  {
    name: 'ui-overlay-invariants',
    cores: 1,
    land: true,
    run: 'pnpm check:ui-overlay-invariants',
    light: true,
    invariant:
      'Copied range-anchored overlays portal with fixed positioning, floating toolbars subscribe to useFloatingToolbarYielded, base adapters resolve ownerDocument.body without bare () => document.body, HTML export callers use EditorStatic variant="export", tw-animate-css app stylesheets hold --animate-out with forwards fill-mode, and tooltip adapters suppress closed exit fades.',
    fix: 'Fix the reported copied UI overlay, base adapter, stylesheet, or HTML export caller and rerun pnpm check:ui-overlay-invariants',
    affected: runsScript(
      'apps/www/scripts/check-ui-overlay-invariants.mts',
      'apps/www/src/app/globals.css',
      'apps/www/src/registry/hooks/use-floating-rect.ts',
      'apps/www/src/registry/components/editor/floating-toolbar.tsx',
      'apps/www/src/registry/components/editor/floating-popover.tsx',
      'apps/www/src/registry/components/editor/link.tsx',
      'apps/www/src/registry/components/editor/media-toolbar.tsx',
      'apps/www/src/registry/components/editor/table.tsx',
      'apps/www/src/registry/components/editor/toolbar-overlay.tsx',
      'apps/www/src/registry/components/editor/menu-close-focus.tsx',
      'apps/www/src/registry/components/editor/discussion.tsx',
      'apps/www/src/registry/components/editor/editor-static.tsx',
      'apps/www/src/registry/components/editor/export-toolbar-button.tsx',
      'apps/www/src/registry/blocks/html-export/page.tsx',
      'apps/www/src/registry/bases/base/tooltip.tsx',
      'apps/www/src/registry/bases/radix/tooltip.tsx',
      'apps/www/src/registry/bases/ui-sdk/dropdown-menu.tsx',
      'apps/www/src/registry/bases/ui-sdk/context-menu.tsx',
      'apps/www/src/registry/bases/ui-sdk/toolbar.tsx',
      'apps/www/src/registry/bases/ui-sdk/tooltip.tsx',
      'private-apps/agent/src/app/globals.css',
      'private-apps/agent/src/registry/components/editor/toolbar.tsx',
      'private-apps/agent/src/registry/components/editor/tooltip.tsx',
      'private-apps/potion/src/styles/globals.css',
      'private-apps/potion/src/components/ui/tooltip.tsx',
      'private-apps/potion/src/components/navbar/export-dialog.tsx',
      'private-apps/potion/src/registry/components/editor/discussion.tsx',
      'private-apps/potion/src/registry/components/editor/export-toolbar-button.tsx',
      'private-apps/potion/src/registry/components/editor/toolbar.tsx',
      'private-apps/potion/src/registry/components/editor/tooltip.tsx',
      'private-apps/paper/src/styles/globals.css',
      'private-apps/paper/src/components/ui/tooltip.tsx',
      'private-apps/paper/src/components/navbar/export-dialog.tsx',
      'private-apps/paper/src/registry/components/editor/discussion.tsx',
      'private-apps/paper/src/registry/components/editor/export-toolbar-button.tsx',
      'private-apps/paper/src/registry/components/editor/toolbar.tsx',
      'private-apps/paper/src/registry/components/editor/tooltip.tsx'
    ),
    key: [],
  },
  {
    name: 'mobile-layout-invariants',
    cores: 1,
    land: true,
    run: 'pnpm check:mobile-layout-invariants',
    light: 'pnpm check:mobile-layout-invariants --light',
    invariant:
      'Narrow phone viewports (390px/411px) keep Paged sheets fitted without overflow, offline HTML export padding >= 24px, callout install commands clamped, InkDock bounded, demo toolbars wrapping/scrolling, and Paper status-bar page tracking aligned to fitted DOM zoom.',
    fix: "Fix the reported mobile viewport overflow/clipping invariant and rerun pnpm check mobile-layout-invariants (or debug with pnpm check:mobile-layout-invariants --case='<id>')",
    affected: runsScript(
      'apps/www/scripts/mobile-layout-invariants.ts',
      'apps/www/src/components/code-block-command.tsx',
      'apps/www/src/components/ui/alert.tsx',
      'apps/www/src/registry/components/editor/document-tabs.tsx',
      'apps/www/src/registry/components/editor/editor-static.tsx',
      'apps/www/src/registry/components/editor/ink-dock.tsx',
      'apps/www/src/registry/components/editor/page-chrome.tsx',
      'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
      'apps/www/src/registry/examples/page-chrome-demo.tsx',
      'apps/www/src/registry/examples/pagination-demo.tsx',
      'private-apps/paper/src/components/editor/paper-paged-canvas.tsx',
      'private-apps/paper/src/components/editor/paper-pagination-content.tsx',
      'private-apps/paper/src/components/editor/plate-editor-zoom.ts',
      'private-apps/paper/src/components/editor/plate-editor.tsx',
      'private-apps/paper/src/components/status-bar/docs-status-bar.tsx',
      'private-apps/paper/src/components/templates/template-editor.tsx',
      'private-apps/paper/src/registry/components/editor/document-tabs.tsx',
      'private-apps/paper/src/registry/components/editor/page-chrome.tsx'
    ),
    key: [],
  },
  {
    name: 'bench-targets',
    land: true,
    private: true,
    run: 'pnpm plite:bench:targets:check',
    fix: 'Fix benchmarks/targets/slate-v2.json schema/targets and rerun pnpm plite:bench:targets:check',
    invariant:
      'Benchmark target definitions in benchmarks/targets/slate-v2.json are valid.',
    affected: touches('benchmarks/targets/slate-v2.json'),
    key: [],
  },
  {
    name: 'public-types',
    cores: 2,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
    ],
    private: true,
    run: 'pnpm plite:public-types',
    fix: 'Fix public declaration leaks or TypeScript 5 consumer errors and rerun pnpm plite:public-types',
    invariant:
      'Built plitejs/platejs declarations emit cleanly without private paths and compile under TypeScript 5.',
    affected: source,
    key: [],
    filesOnly: true,
  },
  {
    name: 'cli-test',
    cores: 3,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    after: ['public-types'],
    private: true,
    // The CLI tests pack @platejs/cli and compile/run editors against built plitejs/platejs dist.
    run: `pnpm turbo run build --filter=@platejs/cli && pnpm --filter @platejs/cli run test --timeout=${TEST_TIMEOUT_MS}`,
    fix: 'Fix @platejs/cli or package dist regressions and rerun pnpm check cli-test',
    invariant:
      'Packed @platejs/cli compiles and runs editors against built plitejs and platejs dist.',
    affected: touches(
      'packages/cli/',
      'packages/platejs/',
      'packages/plitejs/'
    ),
    key: [],
  },
  {
    name: 'react-compiler-contract',
    land: true,
    quick: true,
    run: 'node tooling/scripts/check-react-compiler-contract.mjs --check',
    fix: 'Remove manual React.memo/displayName assignments, move render-time editor/plugin state reads into selector hooks or handlers, or align React 19 compiler/manifest config, then rerun node tooling/scripts/check-react-compiler-contract.mjs --check',
    invariant:
      'Copied registry components avoid manual React.memo, displayName assignments, and render-time editor/plugin state reads, and workspace React Compiler configs and manifests stay aligned on React 19.',
    affected: (files) =>
      touches(
        'apps/www/next.config.ts',
        'apps/plite/next.config.ts',
        'oxlint.config.ts',
        'pnpm-lock.yaml',
        'tooling/config/tsdown.config.ts',
        'tooling/scripts/check-react-compiler-contract'
      )(files) ||
      files.some(
        (file) =>
          (file.startsWith('apps/www/src/registry/') &&
            /\.tsx?$/u.test(file)) ||
          (/(?:^|\/)package\.json$/u.test(file) &&
            !file.startsWith('apps/www/public/') &&
            !file.startsWith('docs/transplant/') &&
            !file.startsWith('templates/'))
      ),
    key: [],
  },
  {
    name: 'core-audits',
    private: true,
    run: 'pnpm check:core',
    fix: 'Fix the failing sub-audit printed above and rerun pnpm check:core',
    invariant:
      'Core package kit exports, contract test reachability, and Plate docs code contracts pass.',
    affected: (files) =>
      source(files) ||
      touches('content/docs/')(files) ||
      files.some((file) => /^packages\/[^/]+\/README\.md$/u.test(file)),
    key: [],
  },
  {
    name: 'plite-docs',
    private: true,
    run: 'node tooling/scripts/check-plite-docs.mjs',
    fix: 'Update Plite/Plate docs, plite-rebound-contracts.tsx, or PLATE_FACADE_DIFFS/PLATE_DOM_EXPORTS in tooling/scripts/check-plite-release-artifacts.mjs',
    invariant:
      'Paired plitejs/platejs entrypoints match rebound contracts, docs guides, and lowerCamelCase plugin/schema naming.',
    affected: (files) =>
      source(files) ||
      touches(
        '.agents/rules/',
        '.agents/skills/',
        '.changeset/',
        'AGENTS.md',
        'apps/www/public/',
        'apps/www/src/app/(app)/examples/plite/',
        'content/docs/',
        'docs/plite/',
        'packages/platejs/type-tests/plite-rebound-contracts.tsx',
        'packages/plitejs/README.md',
        'tooling/scripts/check-plite-release-artifacts.mjs'
      )(files),
    key: [],
  },
  {
    name: 'release-artifacts',
    cores: 4,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
    ],
    after: ['public-types'],
    run: hasPrivateHalf(root)
      ? 'pnpm plite:release:packages && node tooling/scripts/measure-browser-handle.mjs --skip-build'
      : 'pnpm plite:release:packages',
    fix: 'Fix packed tarball exports, dependencies, consumer declarations, or browser handle budget and rerun pnpm plite:release:packages',
    invariant:
      'Packed workspace tarballs match declared exports, exact runtime/type dependencies, CJS/ESM peer closures, and browser handle size budgets.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-api-reference.mts',
        'apps/www/scripts/build-component-props.mts',
        'apps/www/src/generated/spec-evidence-manifest.json',
        'apps/www/src/lib/docs-markdown.ts',
        'apps/www/src/lib/docs-reference-markdown.ts',
        'content/docs/',
        'skills/plate/',
        'tooling/config/tsdown.config.ts',
        'tooling/entrypoints/',
        'tooling/scripts/build-package-docs.mjs',
        'tooling/scripts/check-plite-release-artifacts.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/measure-browser-handle.mjs'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/(?:package\.json$|README\.md$|THIRD_PARTY_NOTICES\.md$|tsdown\.config\.|src\/)/u.test(
            file
          ) && !TEST.test(file)
      ),
  },
  {
    name: 'plite-bridge',
    run: 'node tooling/scripts/check-plite-bridge.mjs',
    fix: 'Remove @internal or plitejs/internal bridge re-exports from public entrypoints (keep internal helpers under plitejs/internal)',
    invariant:
      'Public plitejs entrypoints never expose @internal symbols or plitejs/internal bridge bindings.',
    affected: source,
    key: [],
  },
  {
    name: 'knip',
    land: true,
    run: 'node tooling/scripts/check-knip.mjs',
    fix: 'Delete unused files, exports, types, or dependencies (or run node tooling/scripts/check-knip.mjs --lower after cleaning existing baseline entries)',
    invariant:
      'Published plitejs and platejs source never grows unused files, exports, types, or dependencies beyond knip-baseline.json.',
    affected: touches(
      'packages/plitejs/src/',
      'packages/platejs/src/',
      'packages/plitejs/package.json',
      'packages/platejs/package.json',
      'tooling/config/knip.config.mjs',
      'tooling/scripts/check-knip.mjs',
      'tooling/scripts/knip-baseline.json'
    ),
    key: [],
  },
  {
    name: 'plite-module-cycles',
    land: true,
    run: 'node tooling/scripts/check-plite-module-cycles.mjs',
    fix: 'Break runtime import cycles (use import type or extract shared helpers) and defer host registration out of module top level',
    invariant:
      'packages/plitejs/src runtime SCCs stay within cap with zero top-level host registration TDZ risk.',
    affected: touches(
      'packages/plitejs/src/',
      'tooling/scripts/check-plite-module-cycles.mjs'
    ),
    key: [],
  },
  {
    name: 'selection-writes',
    land: true,
    run: 'node tooling/scripts/check-selection-writes.mjs',
    fix: 'Route native DOM selection writes through writeEditableDOMSelection/clearEditableDOMSelection (plitejs/dom), and reads via readDOMSelectionRange',
    invariant:
      'Package source writes native DOM selection only through editable-scoped gates and reads via readDOMSelectionRange.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/check-selection-writes.mjs' ||
          /^packages\/(?!test\/)[^/]+\/package\.json$/u.test(file) ||
          (/^packages\/(?!test\/)[^/]+\/src\/.+\.[cm]?[jt]sx?$/u.test(file) &&
            !/(?:^|\/)(?:__tests__|test)\/|\.(?:spec|test)\./u.test(file))
      ),
    key: [],
  },
  {
    name: 'browser-test-imports',
    land: true,
    run: 'node tooling/scripts/check-browser-test-imports.mjs',
    fix: 'node tooling/scripts/check-browser-test-imports.mjs --fix',
    invariant:
      'Playwright browser specs import only allowed browser-safe modules and helpers.',
    affected: touches(
      'apps/plite/tests/plite-browser/',
      'apps/www/tests/browser/',
      'tooling/scripts/check-browser-test-imports'
    ),
    key: [],
  },
  {
    name: 'position-inference',
    land: true,
    run: 'node tooling/scripts/check-position-inference.mjs',
    fix: 'Reduce net lines in counted position-inference files or register new core/change/history files in tooling/scripts/position-inference.json',
    invariant:
      'Position-inference files in packages/plitejs/src/{core/change,history} never grow in net code lines.',
    affected: touches(
      'packages/plitejs/src/core/change/',
      'packages/plitejs/src/history/',
      'tooling/scripts/check-position-inference',
      'tooling/scripts/position-inference.json'
    ),
  },
  {
    name: 'hook-generics',
    run: 'node tooling/scripts/check-hook-generics.mjs --check',
    fix: 'node tooling/scripts/check-hook-generics.mjs',
    invariant:
      'Exported client hooks and createEditor never require caller-chosen type parameters (infer from arguments/schema instead).',
    affected: source,
    key: [],
  },
  {
    name: 'value-records',
    land: true,
    run: 'node tooling/scripts/check-value-records.mjs',
    fix: 'Preserve document records via deriveValue, withValueRecords, showValueRecords, or explicit records forwarding',
    invariant:
      'Value transforms never silently drop attached document records.',
    affected: source,
    key: [],
  },
  {
    name: 'entrypoint-graph',
    private: true,
    run: 'pnpm entrypoint:turbo:check',
    write: 'pnpm entrypoint:turbo:generate',
    invariant:
      'Package entrypoint DAG, turbo partitions, and moved-symbol imports match tooling/entrypoints/entrypoint-dag.mjs.',
    // migrate-platejs-entrypoint-imports.mjs scans every code file under
    // tooling/, product or not, and the Markdown and MDX under the folders it
    // lists, for root imports of moved symbols.
    affected: (files) =>
      source(files) ||
      files.some(
        (file) =>
          (file.startsWith('tooling/') && CODE.test(file)) ||
          (/^(?:apps|content|packages|tooling)\/.*\.mdx?$/u.test(file) &&
            !file.startsWith('apps/www/public/r/'))
      ),
    key: [],
  },
  {
    name: 'registry-icons',
    land: true,
    run: 'node apps/www/scripts/check-registry-icons.mts',
    fix: 'Render every Lucide icon as a direct JSX element present in all icon libraries (or map it in apps/www/scripts/icon-names.mts)',
    invariant:
      'Every registry Lucide icon is a JSX element mapped across all supported icon libraries.',
    affected: touches(
      'apps/www/scripts/check-registry-icons.mts',
      'apps/www/scripts/icon-names.mts',
      'apps/www/scripts/lucide-icons.mts',
      'apps/www/scripts/registry-imports.mts',
      'apps/www/src/lib/registry-icon-placeholder.ts',
      'apps/www/src/registry/'
    ),
    key: [],
  },
  {
    name: 'ui-slop',
    land: true,
    run: 'node tooling/scripts/check-ui-slop.mjs',
    fix: "Replace sparkle/wand icons with <PlateAiIcon /> from '@/registry/components/editor/plate-ai-icon', square curved single-side borders (e.g. rounded-r-md rounded-l-none border-l-2), add whitespace-break-spaces break-words on <EditorContent disableDefaultStyles> or direct platejs/static <EditorStatic> mounts, gate leading-separator truncate spans with a container query or shrink-0, and move {props.children} outside flex/grid gap-* or space-* pill/card containers in inline/void EditorElements",
    invariant:
      'Plate and template UI avoid curved single-side border hooks, generic sparkle/wand AI icon slop, <EditorContent disableDefaultStyles> / direct platejs/static <EditorStatic> mounts that drop preserved whitespace, unguarded leading-separator truncate spans that collapse to orphan `·…` stubs, and void EditorElement children placed directly inside flex/grid gap-* or space-* containers.',
    affected: touches(
      'apps/www/src/',
      'apps/plite/src/',
      'private-apps/potion/src/',
      'private-apps/paper/src/',
      'private-apps/agent/src/',
      'tooling/scripts/check-ui-slop.mjs',
      'tooling/scripts/check-ui-slop-void-flex.mjs',
      'tooling/scripts/check-ui-slop.test.mjs'
    ),
    key: [],
  },
  {
    name: 'demo-craft',
    land: true,
    run: 'node tooling/scripts/check-demo-craft.mjs --check',
    fix: 'node tooling/scripts/check-demo-craft.mjs',
    invariant:
      'Registry demos tell a product story without QA-harness controls, synthetic copy, visible JSON dumps, or >300-line bloat.',
    affected: touches(
      'apps/www/src/registry/examples/',
      'tooling/scripts/check-demo-craft.mjs',
      'tooling/scripts/check-demo-craft-baseline.json',
      'tooling/scripts/finding-baseline.mjs'
    ),
    key: [],
  },
  {
    name: 'plate-brand',
    land: true,
    run: 'node tooling/scripts/check-plate-brand.mjs',
    fix: 'Remove leaked Plite/v2 codenames, internal blueprints, jargon, or writing-check slop from the flagged public Plate surface',
    invariant:
      'Public Plate surfaces keep clean Plate/Potion/Paper branding, no internal blueprints or jargon, concise commercial bullets, and writing-check compliance.',
    affected: touches(
      'apps/www/src/app/(app)/page.tsx',
      'apps/www/src/app/(app)/_components/',
      'apps/www/src/app/(app)/pricing',
      'apps/www/src/app/(app)/account',
      'apps/www/src/app/(app)/terms/',
      'apps/www/src/app/(app)/privacy/',
      'apps/www/src/app/(view)/create-preview/',
      'apps/www/src/app/cn/page.tsx',
      'apps/www/src/app/cn/pricing',
      'apps/www/src/app/cn/account',
      'apps/www/src/components/sink/',
      'apps/www/src/lib/docs-markdown.ts',
      'apps/www/src/lib/editor-comparison.ts',
      'apps/www/src/lib/pricing.ts',
      'apps/www/src/lib/setup-prompts.ts',
      'apps/www/src/registry/examples/',
      'content/docs/',
      'private-apps/agent/',
      'private-apps/paper/',
      'private-apps/potion/',
      'skills/plate/',
      'tooling/scripts/check-plate-brand.mjs',
      'tooling/scripts/generate-template-logos.mjs'
    ),
    key: [],
  },
  {
    name: 'registry-changelog',
    land: true,
    run: 'node tooling/scripts/generate-ui-changelog-entries.mjs --check',
    write: 'node tooling/scripts/generate-ui-changelog-entries.mjs --write',
    invariant:
      'Generated registry changelog artifacts match .changeset/ and apps/www/src/registry/.',
    affected: touches(
      '.changeset/',
      'apps/www/src/generated/release-index.json',
      'apps/www/src/registry/',
      'oxfmt.config.ts'
    ),
    ignoredReads: [
      'apps/www/src/registry/changelog/components.json',
      'apps/www/src/registry/changelog/index.json',
    ],
    key: [],
  },
  {
    name: 'mathml-tex-symbols',
    land: true,
    private: true,
    run: 'node tooling/scripts/mathml-tex-symbols.mjs --check',
    write: 'node tooling/scripts/mathml-tex-symbols.mjs',
    invariant:
      'Generated mathmlTexSymbols.internal.ts matches KaTeX symbol fixtures.',
    affected: touches(
      'packages/platejs/src/math/lib/mathmlTexSymbols.internal.ts',
      'packages/platejs/src/math/lib/__fixtures__/katex-supported-tex.json',
      'packages/platejs/package.json',
      'oxfmt.config.ts'
    ),
    key: [],
  },
  {
    name: 'skill-mirrors',
    land: true,
    private: true,
    run: 'node tooling/scripts/sync-resources.mjs --check',
    fix: 'pnpm run prepare',
    invariant:
      'Symlinked .claude/skills/ stay synced with .agents/skills/ and have valid relative links.',
    affected: touches(
      '.agents/skills/',
      '.claude/skills/',
      'skills-lock.json',
      'tooling/scripts/sync-resources.mjs'
    ),
    key: [],
  },
  {
    name: 'surface-budget',
    land: true,
    private: true,
    run: 'node tooling/scripts/ceo/check-surface-budget.mjs',
    fix: 'Remove new plitejs/internal bridges, extract >150 LOC custom template glue or >1000 LOC pure-TS registry engines, avoid new >1000 LOC monoliths, or add a hack disposition tag to newly done plite-substrate.md rows (run node tooling/scripts/ceo/check-surface-budget.mjs --lower after shrinking debt)',
    invariant:
      'plitejs/internal bridges, custom >150 LOC template glue, >1000 LOC pure-TS registry engines, giant core/tooling files, and undisposed done substrate hacks only shrink.',
    affected: touches(
      'packages/plitejs/package.json',
      'packages/plitejs/src/',
      'packages/platejs/package.json',
      'packages/platejs/src/',
      'apps/www/src/registry/',
      'private-apps/',
      'docs/plans/topics/plite-substrate.md',
      'tooling/scripts/'
    ),
    key: [],
  },
  {
    name: 'bill-security',
    land: true,
    private: true,
    run: 'node tooling/scripts/check-bill-security.mjs',
    fix: 'Fix the reported bill-protection or security invariant above (or add an expiring allowlist entry in .bill-guard.json) and rerun node tooling/scripts/check-bill-security.mjs',
    invariant:
      'Deployed apps, Workers, auth configs, AI/PDF/Upstash guards, and GitHub workflows satisfy static bill-protection and anti-abuse invariants (<300ms).',
    affected: touches(
      '.agents/skills/bill-guard/',
      '.bill-guard.json',
      '.github/workflows/',
      'api/',
      'apps/www/next.config',
      'apps/www/src/app/(app)/og/',
      'apps/www/src/app/api/',
      'apps/www/src/app/rd/',
      'apps/www/src/lib/',
      'apps/www/src/proxy.ts',
      'apps/www/src/server/',
      'apps/www/vercel.json',
      'apps/www/wrangler.',
      'private-apps/',
      'tooling/scripts/check-bill-security.mjs',
      'vercel.json'
    ),
    key: [],
  },
  {
    name: 'agent-contracts',
    land: true,
    private: true,
    run: 'node tooling/scripts/check-agent-contracts.mjs',
    fix: 'Fix the reported agent contract violation above (run pnpm run prepare to sync .claude/skills symlinks) and rerun node tooling/scripts/check-agent-contracts.mjs',
    invariant:
      'Agent rule/playbook/skill size budgets, models sheet, hooks, skill index, formal-checks sections, CEO queue, parity backlog, and buyer release-channel contracts pass.',
    affected: (files) =>
      touches(
        'AGENTS.md',
        'CODING_STANDARDS.md',
        '.agents/hooks.json',
        '.agents/playbooks/',
        '.agents/pstack.json',
        '.agents/pstack/',
        '.agents/skills/',
        '.changeset/pre.json',
        '.claude/pstack-models.md',
        '.claude/settings.json',
        '.codex/hooks.json',
        'api/wrangler.jsonc',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/lib/pricing.ts',
        'content/docs/',
        'docs/development/agent-skills.md',
        'docs/development/formal-checks.md',
        'docs/development/plate-workflow.md',
        'docs/plans/topics/ceo-queue.json',
        'skills/plate/',
        'tooling/scripts/ceo/',
        'tooling/scripts/check-agent-contracts',
        'tooling/scripts/check-land-speed.mjs',
        'tooling/scripts/check-prose-budget.mjs',
        'tooling/scripts/land-speed-baseline.json',
        'tooling/scripts/prose-budget-baseline.json',
        'tooling/scripts/fix-red-first.mjs',
        'tooling/scripts/notify.mjs',
        'tooling/scripts/private-files.mjs',
        'tooling/scripts/registry-copies.mjs',
        'tooling/scripts/release-channel.mjs'
      )(files) ||
      files.some((file) =>
        /^docs\/plans\/topics\/[^/]+-parity\.md$/u.test(file)
      ),
    key: [],
  },
  {
    name: 'removed-api-teaching',
    land: true,
    private: true,
    run: 'node tooling/scripts/check-removed-api-teaching.mjs',
    fix: 'Replace or delete references to removed Plate APIs/entrypoints in the flagged source or docs files',
    invariant:
      'No live source, docs, or skills teach removed or renamed Plate APIs or entrypoints.',
    key: [],
  },
  {
    name: 'third-party-notices',
    land: true,
    quick: true,
    run: 'node tooling/scripts/third-party-notices.mjs',
    fix: 'Update THIRD_PARTY_NOTICES.md or package.json license metadata for the flagged package',
    invariant:
      'Packages with third-party notices declare required license and notice metadata.',
    affected: (files) =>
      files.some(
        (file) =>
          file === 'tooling/scripts/third-party-notices.mjs' ||
          file === 'tooling/scripts/private-files.mjs' ||
          /^packages\/[^/]+\/(?:src\/|package\.json$|THIRD_PARTY_NOTICES\.md$)/u.test(
            file
          )
      ),
    key: [],
  },
  {
    name: 'triage',
    land: true,
    private: true,
    run: 'node tooling/scripts/triage.mjs check',
    fix: 'Fix the triage config in .agents/pstack.json and rerun node tooling/scripts/triage.mjs check',
    invariant: 'Triage policy configuration in .agents/pstack.json is valid.',
    affected: touches('.agents/pstack.json'),
    key: [],
  },
  {
    name: 'private',
    land: true,
    run: 'node tooling/scripts/git-private.mjs check',
    fix: 'Run the git rm --cached or node tooling/scripts/git-private.mjs command printed above',
    invariant:
      'Public and plate-private repositories track disjoint file sets matching .gitprivate.',
  },
  {
    name: 'template-schema-compat',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/potion && node tooling/sync-plate.mjs --local --packages-only && bun test --conditions=production src/components/editor/document-migrations.test.ts && cd ../paper && node tooling/sync-plate.mjs --local --no-build --packages-only && bun test --conditions=production src/components/editor/document-migrations.test.ts"',
    fix: 'Bump POTION_SCHEMA or PAPER_SCHEMA, add a migration step, refresh potion.schema.json / paper.schema.json, and rerun pnpm check template-schema-compat',
    invariant:
      'Paper named schemas allow additive evolution while failing CI on unbumped breaking changes; Potion enforces browser/room parity and guards live SyncServer rooms against unbumped fingerprint drift.',
    affected: touches(
      'packages/platejs/src/',
      'packages/platejs/package.json',
      'packages/plitejs/src/',
      'packages/plitejs/package.json',
      'private-apps/potion/',
      'private-apps/paper/'
    ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-potion',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/potion && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test"',
    fix: 'Fix private-apps/potion type/test errors and rerun pnpm check private-potion',
    invariant:
      'private-apps/potion builds, typechecks, and passes tests against local Plate packages.',
    affected: touches(
      'private-apps/potion/',
      'api/pro/registry/floating-discussion/',
      'api/pro/registry/doc-share/',
      'business/src/registry/security-kernel/'
    ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-paper',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/paper && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test"',
    fix: 'Fix private-apps/paper type/test errors and rerun pnpm check private-paper',
    invariant:
      'private-apps/paper builds, typechecks, and passes tests against local Plate packages.',
    affected: touches(
      'private-apps/paper/',
      'api/pro/registry/floating-discussion/',
      'api/pro/registry/change-requests/',
      'api/pro/registry/format-blocks/',
      'api/pro/registry/doc-share/',
      'business/src/registry/security-kernel/'
    ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-agent',
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'sh -c "cd private-apps/agent && node tooling/sync-plate.mjs --local --packages-only && bun run check && bun run test"',
    fix: 'Fix private-apps/agent type/test errors and rerun pnpm check private-agent',
    invariant:
      'private-apps/agent builds, typechecks, and passes tests against local Plate packages.',
    affected: touches(
      'private-apps/agent/',
      'api/pro/registry/agent-starter/',
      'api/pro/registry/collab-do/',
      'api/pro/registry/live-blocks/',
      'api/pro/registry/mcp-apps/',
      'api/pro/registry/agent-workspace/',
      'business/src/registry/security-kernel/'
    ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-templates-typecheck',
    cores: 2,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: `sh -c 'cd private-apps/paper && node tooling/sync-plate.mjs --local --packages-only && cd ../agent && node tooling/sync-plate.mjs --local --no-build --packages-only && { (cd ../paper && bun run typecheck) & p1=$!; (bun run typecheck) & p2=$!; wait "$p1"; s1=$?; wait "$p2"; s2=$?; [ "$s1" -eq 0 ] && [ "$s2" -eq 0 ]; }'`,
    fix: 'Sync private-apps/paper and private-apps/agent against changed authored/diff types or mirrored registry components and rerun pnpm check private-templates-typecheck',
    invariant:
      'private-apps/paper and private-apps/agent typecheck against local Plate authored, diff, comment, and suggestion types.',
    affected: privateTemplatesTypecheckAffected,
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-api',
    cores: 3,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    private: true,
    run: `sh -c '(pnpm turbo run build --filter=plitejs --filter=platejs --filter=@platejs/cli) & p1=$!; (cd api && pnpm run check:pro-catalog && pnpm run check:business && if [ -x ../node_modules/.bin/tsc ]; then ../node_modules/.bin/tsc --noEmit; else pnpm typecheck; fi) & p2=$!; wait "$p1"; s1=$?; wait "$p2"; s2=$?; [ "$s1" -eq 0 ] && [ "$s2" -eq 0 ] && cd api && pnpm test'`,
    fix: 'Fix api/ or business/ catalog, typecheck, or test failures and rerun pnpm check private-api',
    invariant:
      'api/ and business/ pass Pro catalog, business boundary, typecheck, and unit tests.',
    affected: touches('api/', 'business/'),
    key: [],
    filesOnly: true,
    standaloneLockfiles: true,
  },
  {
    name: 'private-business-tests',
    cores: 3,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'pnpm turbo run build --filter=plitejs --filter=platejs && pnpm --dir business run check:artifacts && pnpm --dir business test',
    fix: 'Fix business/ security tests or artifacts and rerun pnpm check private-business-tests',
    invariant:
      'All business/ security kernel, compliance-pdf, and security-proof canary specs pass against built plitejs and platejs dist.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('business/') ||
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/')) &&
            !TEST.test(file))
      ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-plate-verify',
    cores: 3,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    private: true,
    run: 'pnpm turbo run build --filter=plitejs --filter=platejs && pnpm --dir plate-verify typecheck && pnpm --dir plate-verify build && pnpm --dir plate-verify test',
    fix: 'Fix plate-verify/ typecheck, bundle build, or must-fail canary failures and rerun pnpm check private-plate-verify',
    invariant:
      'plate-verify typechecks, builds dist/plate-verify.mjs, and passes all must-fail mutation-canary and integration tests against built plitejs and platejs dist.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('plate-verify/') ||
          file.startsWith('business/src/registry/') ||
          file === 'packages/cli/package.json' ||
          ((file.startsWith('packages/plitejs/src/') ||
            file.startsWith('packages/platejs/src/')) &&
            !TEST.test(file))
      ),
    key: [],
    filesOnly: true,
  },
  {
    name: 'private-imports',
    land: true,
    run: 'node tooling/scripts/git-private.mjs imports',
    fix: 'Remove imports from private files or unit test runners in public source, or move the importing file to .gitprivate',
    invariant:
      'Public tracked files never import plate-private files or unit test runners.',
    affected: (files, retargeted) =>
      canRetargetImports(files, retargeted) ||
      files.filter((file) => CODE.test(file)),
    key: [],
    // Resolving an import probes these generated files and folders, and git
    // ignores them, so no file in them can be private.
    ignoredReads: [
      'apps/www/.source/',
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
      'apps/www/src/generated/api-reference-manifest.json',
      'apps/www/src/generated/component-props-manifest.json',
    ],
  },
  {
    name: 'manifests',
    land: true,
    quick: true,
    run: 'pnpm test:manifests',
    fix: 'Fix workspace:* dependency ownership in packages/*/package.json, package names in .changeset/*.md, or run pnpm install --no-frozen-lockfile to sync pnpm-lock.yaml',
    invariant:
      'Workspace package manifests declare valid internal dependencies, match pnpm-lock.yaml, and every changeset targets an existing workspace package.',
    affected: (files) =>
      files.some(
        (file) =>
          file.startsWith('.changeset/') ||
          file.startsWith('packages/') ||
          file === 'pnpm-lock.yaml' ||
          file === 'pnpm-workspace.yaml' ||
          file === 'package.json' ||
          /^apps\/[^/]+\/package\.json$/u.test(file)
      ),
    key: [],
  },
  {
    // It asks shadcn's live theme service about every value /create offers,
    // and that service can retire a value with no change here, so its pass
    // lasts one day.
    name: 'create-options',
    run: 'pnpm --filter www check:create-options',
    fix: 'Drop rejected preset values from apps/www/src/lib/plate-create.ts (or retry on transient network error)',
    invariant:
      'Every /create preset option offered by www is accepted by the shadcn theme service.',
    optIn: '--audit',
    affected: touches(
      'apps/www/package.json',
      'apps/www/scripts/check-create-options.mts',
      'apps/www/src/lib/plate-create-theme.ts',
      'apps/www/src/lib/plate-create.ts',
      'apps/www/src/lib/plate-registry-styles.ts'
    ),
    key: ['date'],
  },
  {
    name: 'toolbar-variants',
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    after: ['public-types'],
    run: 'pnpm --filter www check:toolbar-variants',
    fix: 'Fix toolbar variant type/bundle errors in apps/www/src/registry/ and rerun pnpm --filter www check:toolbar-variants',
    invariant:
      'All copied toolbar component variants typecheck and bundle cleanly for the browser.',
    affected: source,
    key: [],
  },
  {
    name: 'barrels',
    alone: 'rewrites tracked files',
    run: 'pnpm brl',
    unchangedFiles: packageDiff,
    write: 'pnpm brl',
    invariant: 'Package barrel index files match exported source files.',
    affected: source,
    key: [],
  },
  {
    name: 'api-reference',
    land: true,
    cores: 2,
    holds: ['packages/plitejs/dist', 'packages/platejs/dist'],
    run: 'pnpm --filter www api-reference:check',
    write: 'pnpm --filter www api-reference',
    invariant:
      'Every new public platejs export carries JSDoc against api-reference-baseline.json and the API reference manifest builds cleanly.',
    affected: (files) =>
      touches(
        'apps/www/api-reference-baseline.json',
        'apps/www/scripts/build-api-reference.mts'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/(?:plitejs|platejs)\/src\//u.test(file) &&
          !TEST.test(file)
      ),
  },
  {
    name: 'component-props',
    land: true,
    holds: ['apps/www/.registry-build'],
    after: ['www', 'www-registry'],
    run: 'pnpm --filter www component-props:check',
    write: 'pnpm --filter www component-props',
    invariant:
      'Component-props manifest builds cleanly from registry component TSX signatures.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-component-props.mts',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/src/registry/registry'
      )(files) ||
      files.some(
        (file) =>
          file.startsWith('apps/www/src/registry/') && file.endsWith('.tsx')
      ),
    ignoredReads: [
      'apps/www/src/__registry__/registry-metadata.json',
      'apps/www/src/generated/component-props-manifest.json',
    ],
    key: [],
  },
  {
    name: 'spec-evidence',
    land: true,
    private: true,
    run: 'pnpm --filter www spec-evidence:check',
    write: 'pnpm --filter www spec-evidence',
    invariant: 'Generated spec-evidence manifest matches tagged spec files.',
    affected: (files) =>
      touches(
        'apps/www/scripts/build-spec-evidence.mts',
        'apps/www/src/generated/spec-evidence-manifest.json'
      )(files) ||
      files.some((file) =>
        /^(?:packages\/(?:platejs|plitejs)\/src|apps\/www\/tests)\/.*\.(?:spec|test)\.tsx?$/u.test(
          file
        )
      ),
    key: [],
  },
  {
    name: 'www-docs',
    land: true,
    cores: 2,
    after: ['www-registry'],
    holds: ['apps/www/.source', 'apps/www/.registry-build'],
    run: 'pnpm --filter www typecheck:docs',
    fix: 'Fix docs parity, broken links, or doc color reads and rerun pnpm --filter www typecheck:docs',
    invariant:
      'www docs source parity, links, package specifiers, and doc color reads match tracked sources.',
    affected: (files) =>
      touches(
        'apps/www/docs-redirects.json',
        'apps/www/package.json',
        'apps/www/scripts/check-docs-color-reads.mts',
        'apps/www/scripts/check-docs-source-parity.mts',
        'apps/www/scripts/css-reads.mts',
        'apps/www/scripts/ensure-registry.mjs',
        'apps/www/scripts/registry-cache.mjs',
        'apps/www/scripts/tsconfig.scripts.json',
        'apps/www/source.config.ts',
        'apps/www/src/app/(app)/account/account-catalog.ts',
        'apps/www/src/app/cn/docs/',
        'apps/www/src/lib/',
        'apps/www/src/registry/registry',
        'content/',
        'docs/plite/reference/',
        'skills/plate/',
        'tooling/scripts/build-package-docs.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/private-files.mjs'
      )(files) ||
      files.some(
        (file) =>
          /^packages\/[^/]+\/package\.json$/u.test(file) ||
          (/^packages\/(?:platejs|plitejs)\/src\//u.test(file) &&
            !TEST.test(file))
      ),
    key: [],
    ignoredReads: [
      'apps/www/.source/',
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
    ],
  },
  {
    name: 'www-registry',
    land: true,
    cores: 2,
    holds: ['apps/www/.registry-build'],
    run: 'pnpm --filter www typecheck:registry',
    invariant:
      'www registry metadata, public payloads, changelog aggregates, and source color/dependency rules are fresh and valid.',
    affected: touches(
      'apps/www/components.json',
      'apps/www/package.json',
      'apps/www/registry-shadcn.json',
      'apps/www/scripts/',
      'apps/www/src/app/(app)/account/account-catalog.ts',
      'apps/www/src/app/(app)/examples/plite/plite-example-styles.css',
      'apps/www/src/app/globals.css',
      'apps/www/src/lib/',
      'apps/www/src/registry/',
      'packages/platejs/package.json',
      'packages/plitejs/package.json',
      'tooling/entrypoints/',
      'tooling/scripts/docs-sources.mjs',
      'tooling/scripts/generate-ui-changelog-entries.mjs',
      'tooling/scripts/private-files.mjs'
    ),
    key: [],
    // Its own commands materialize these generated outputs from tracked sources
    // (or the source-hashed shared cache) before reading them, so they never
    // make a pass stale.
    ignoredReads: [
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
      'apps/www/src/registry/changelog/components.json',
      'apps/www/src/registry/changelog/index.json',
    ],
    write: 'pnpm --filter www build:registry',
  },
  {
    name: 'www-editor-schema',
    land: true,
    cores: 2,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
    ],
    run: 'pnpm turbo run build --filter=@platejs/cli && pnpm --filter www editor:check',
    invariant:
      'www generated editor schema and TypeScript contract match EditorKit plugins.',
    affected: (files) =>
      touches(
        'apps/www/package.json',
        'apps/www/tsconfig.json',
        'packages/cli/',
        'packages/platejs/package.json',
        'packages/plitejs/package.json'
      )(files) ||
      files.some(
        (file) =>
          !TEST.test(file) &&
          (/^packages\/(?:platejs|plitejs)\/src\//u.test(file) ||
            file.startsWith('apps/www/src/components/') ||
            file.startsWith('apps/www/src/lib/') ||
            file.startsWith('apps/www/src/registry/components/editor/') ||
            file.startsWith('apps/www/src/registry/hooks/') ||
            file.startsWith('apps/www/src/registry/lib/'))
      ),
    key: [],
    ignoredReads: ['packages/cli/dist/'],
    write:
      'pnpm turbo run build --filter=@platejs/cli && pnpm --filter www editor:generate',
  },
  {
    name: 'www',
    land: true,
    cores: 2,
    holds: [
      'apps/www/.registry-build',
      'apps/www/.source',
      'apps/www/.next',
      'packages/plitejs/dist',
      'packages/platejs/dist',
    ],
    run: 'pnpm --filter www typecheck:tsc',
    invariant:
      'www Next route types and public TypeScript targets compile cleanly.',
    affected: (files) =>
      touches(
        '.agents/pstack/proof.mjs',
        'config/main-checkout.d.mts',
        'config/main-checkout.mjs',
        'config/workspace-source-entries.d.mts',
        'config/workspace-source-entries.mjs',
        'content/docs/meta.json',
        'packages/plitejs/scripts/check-harness.ts',
        'packages/plitejs/scripts/oracle-assertions.ts',
        'packages/plitejs/test/support/plugin-dispatch-census.ts',
        'tooling/entrypoints/entrypoint-dag.mjs',
        'tooling/ime/macos-ime.mjs',
        'tooling/ime/native-chrome.mjs',
        'tooling/scripts/docs-sources.mjs',
        'tooling/scripts/finding-baseline.mjs',
        'tooling/scripts/plate-public-exports.mjs',
        'tooling/scripts/private-files.mjs',
        'tooling/scripts/serving-fingerprint.mjs'
      )(files) ||
      files.some((file) => {
        if (/^packages\/(?:platejs|plitejs|test)\/package\.json$/u.test(file)) {
          return true;
        }
        if (
          /^packages\/(?:platejs|plitejs|test)\/src\//u.test(file) &&
          !TEST.test(file)
        ) {
          return true;
        }
        if (!file.startsWith('apps/www/')) return false;
        if (file === 'apps/www/tsconfig.dev.json') return false;
        if (file.startsWith('apps/www/src/registry/changelog/')) return false;
        if (file.startsWith('apps/www/public/')) {
          return false;
        }
        if (
          file.startsWith('apps/www/src/app/dev/') &&
          !file.startsWith('apps/www/src/app/dev/editor-perf/') &&
          file !== 'apps/www/src/app/dev/table-perf/contract.ts' &&
          file !== 'apps/www/src/app/dev/suggestion-performance/contract.ts'
        ) {
          return false;
        }
        return true;
      }),
    key: [],
    ignoredReads: [
      'apps/www/.next/',
      'apps/www/.source/',
      'apps/www/public/r/',
      'apps/www/src/__registry__/',
      'apps/www/src/generated/api-reference-manifest.json',
      'apps/www/src/generated/component-props-manifest.json',
      'apps/www/src/generated/docs-search-index-en.json',
      'apps/www/src/generated/docs-search-index-cn.json',
      'apps/www/src/generated/docs-search-api-anchors.json',
    ],
    write:
      'pnpm turbo run build --filter=@platejs/cli && pnpm --filter www editor:generate && pnpm --filter www api-reference && pnpm --filter www build:registry',
  },
  {
    name: 'www-dev',
    private: true,
    cores: 2,
    holds: ['apps/www/.next'],
    run: 'pnpm --filter www typecheck:dev',
    fix: 'Fix TypeScript errors in private apps/www/src/app/dev/ proof routes and rerun pnpm --filter www typecheck:dev',
    invariant: 'Private apps/www/src/app/dev proof routes compile cleanly.',
    affected: touches(
      'apps/www/package.json',
      'apps/www/scripts/sync-next-types.mjs',
      'apps/www/src/__tests__/package-integration/kit-lifetime-probe/',
      'apps/www/src/__tests__/package-integration/multi-editor-browser-probe.tsx',
      'apps/www/src/app/dev/',
      'apps/www/src/components/ui/button.tsx',
      'apps/www/src/components/ui/tooltip.tsx',
      'apps/www/tsconfig.dev.json',
      'apps/www/tsconfig.json'
    ),
    key: [],
    ignoredReads: ['apps/www/.next/'],
  },
  {
    name: 'www-build',
    cores: 4,
    holds: [
      'packages/plitejs/dist',
      'packages/platejs/dist',
      'packages/cli/dist',
      'packages/test/dist',
      'apps/www/.registry-build',
      'apps/www/.source',
      'apps/www/.source-async',
      'apps/www/.next',
    ],
    after: ['www', 'public-types'],
    run: 'pnpm build:www:ci && pnpm --filter www check:page-load',
    fix: 'Fix www production build or page-load bundle leak and rerun pnpm check www-build',
    invariant:
      'www builds cleanly for production and keeps create-preview chunks isolated from marketing/docs pages.',
    optIn: '--build',
    affected: wwwBuildAffected,
    key: [],
    filesOnly: true,
  },
  {
    // It reruns the Node scripts of every keyed step concurrently within its
    // core share, and traces www fully only once the www step has built
    // packages/cli/dist.
    name: 'step-reads',
    cores: 8,
    alone: 'reruns the keyed steps',
    run: 'node tooling/scripts/check-step-reads.mjs',
    fix: 'Update the failing step affected rule, ignoredReads, or filesOnly in tooling/scripts/check.mjs',
    invariant:
      'Every keyed check step affected rule covers all tracked files it reads and declares any ignored reads.',
    optIn: '--reads',
  },
  {
    name: 'cross-editor-perf-gate',
    cores: 4,
    alone: 'runs sequential single-Chromium cross-editor benchmarks',
    run: 'node benchmarks/cross-editor/gate.mjs --run --rounds=3 --warmups=1',
    fix: 'Fix the regressed cross-editor lane or DOM leak against benchmarks/cross-editor/policy.json and rerun pnpm check cross-editor-perf-gate',
    invariant:
      'Plate and Plite hold every ratcheted #1 React ceiling and zero-leak DOM budget in benchmarks/cross-editor/policy.json.',
    optIn: '--perf',
  },
];

export const deepSteps = steps.filter((step) =>
  [undefined, '--browser', '--build'].includes(step.optIn)
);

export const manualOnly = {
  'bench:targets:report:check':
    'Checks generated benchmark target history report on demand during benchmark runs.',
  'check:docs':
    'Runs commands that the api-reference, component-props, spec-evidence and www steps already cover.',
  'check:plate-feature':
    'Validates the feature plan passed as its argument; the Build playbook runs it on that plan.',
  'check:plite':
    'Plans and runs Plite browser proof, which the plite-browser-* shard steps cover.',
  'check:plite:browser-matrix':
    'Runs the full browser matrix across every engine; run it by hand before a release.',
  'check:plite:contracts':
    'Runs tooling contract tests that the test step already runs.',
  'check:plite:dev': 'Plans Plite proof from changed paths, for local use.',
  'check:plite:packages':
    'Runs plite:typecheck, plite:test and check:plite:contracts, which other steps cover.',
  'local-ci':
    'Runs Local CI on next after landing; its launchd job and the operator skill start it.',
  'deps:check': 'Lists available dependency updates; it gates nothing.',
  'p:test': 'Template that each package test script calls.',
  test: 'Runs every root test file, which the test and test-slow-* shard steps split between them.',
  'plite:browser:test':
    'Runs the @platejs/test package tests, which the test-package-test step runs.',
  'plite:test':
    'Runs plitejs, platejs and @platejs/test together, which the plitejs-test-* shard, platejs-test-* shard and test-package-test steps cover.',
  'plite:typecheck':
    'Typechecks plitejs, platejs and @platejs/test, which the typecheck step covers.',
  'templates:check':
    'templates/** is CI-generated output; ci-templates.yml builds it.',
  'templates:test':
    'Installs registry items into templates/**, which CI generates.',
  'test:coverage': 'Reports coverage for the root suite; it gates nothing.',
  'test:deferred':
    'Runs quarantined __deferred__ specs, which are kept out of every gate.',
  'test:plite':
    'Alias for plite:test, which the plitejs-test-* shard, platejs-test-* shard and test-package-test steps cover.',
  'test:plite:browser':
    'Runs Plite browser proof, which the plite-browser-* shard steps cover.',
  'test:plite:full':
    'Runs plite:test and Plite browser proof, which the plitejs-test-* shard, platejs-test-* shard, test-package-test and plite-browser-* shard steps cover.',
  'test:profile':
    'Timing report; the owner keeps aggregate timing out of the gate.',
  'test:slowest':
    'Timing report; the owner keeps aggregate timing out of the gate.',
  'test:watch': 'Watch mode.',
  'test:create-install':
    'Installs registry items into disposable workspaces over the network.',
  'test:www-browser:firefox':
    'Runs www Playwright specs in Firefox; www-focus-browser runs chromium and firefox on one shared server via scripts/run-www-browser.mjs.',
  'test:www-browser:webkit':
    'Runs www Playwright specs against a running www server.',
  'typecheck:all':
    'Typechecks every workspace, which the typecheck, plite-app-typecheck and www-typecheck steps cover.',
  'typecheck:watch': 'Watch mode.',
  'www typecheck':
    'Composite script whose sub-checks are covered by the www-editor-schema, www-registry, www-docs, and www steps.',
};

export const activeFormalSteps = steps.filter(
  (step) => Boolean(step.light) && !step.optIn
);

/**
 * Active Local CI formal checks in `check.mjs` whose script or import closure
 * reaches any of `files`. Ignores resolver configs and `.gitprivate` so callers
 * such as `relapse.mjs` test real product coverage rather than global retargets.
 */
export const matchingFormalChecks = (files) => {
  const scoped = files.filter(
    (file) => !RESOLVER_CONFIG.test(file) && file !== '.gitprivate'
  );
  if (scoped.length === 0) return [];
  const matched = activeFormalSteps
    .filter((step) => Boolean(step.affected?.(scoped, [])))
    .map((step) => step.name);
  runtimeImports?.save();
  return matched;
};

const resolveStepFix = (step, { writing = false } = {}) => {
  if (writing) return null;
  if (step.write) return `${step.write} (or pnpm generate)`;
  if (step.fix) return step.fix;
  if (step.light) {
    const base = step.baseName ?? step.name;
    return `fix the owning module and rerun pnpm check ${base} (bounds: docs/development/formal-checks.md#${base})`;
  }
  return null;
};

export const formatStepFailure = (step, { writing = false } = {}) => {
  const lines = [];
  if (step.invariant) lines.push(`[check] invariant: ${step.invariant}`);
  const fix = resolveStepFix(step, { writing });
  if (fix) lines.push(`[check] fix: ${fix}`);
  return lines;
};

export const selectSteps = (args) => {
  const writing = args.includes('--write');
  const names = args.filter((arg) => !arg.startsWith('--'));
  return steps.filter(
    (step) =>
      ((names.length === 0 ? !step.optIn : names.includes(step.name)) ||
        args.includes(step.optIn)) &&
      (!writing || step.write) &&
      (!args.includes('--light') || step.light)
  );
};

const rootScripts = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')
).scripts;
const expand = (command, seen = new Set()) => {
  const parts = [command];
  for (const [, name] of command.matchAll(/pnpm (?:run )?([\w:.-]+)/gu)) {
    if (!rootScripts[name] || seen.has(name)) continue;
    seen.add(name);
    parts.push(expand(rootScripts[name], seen));
  }
  return parts.join('\n');
};

const expandedTokens = new Map();
const commandTokens = (command) => {
  let tokens = expandedTokens.get(command);
  if (!tokens) {
    tokens = new Set(
      expand(command)
        .split(/[\s"'`;&|()]+/u)
        .filter(Boolean)
        .map((token) => basename(token))
    );
    expandedTokens.set(command, tokens);
  }
  return tokens;
};

/**
 * @returns {(step: object) => null | true | string[]} what a change to
 *   `files` needs from a step: nothing, its whole run, or the files to run
 *   it on
 */
const needs = (files, retargeted, versions) => {
  const manifests = files.includes(LOCKFILE)
    ? lockfileReach(versions?.(LOCKFILE))
    : [];
  const reached = [...files, ...(manifests ?? [])];
  const everything =
    manifests === null ||
    reached.some((file) => GLOBAL_PATHS.some((path) => matches(path, file)));
  let called;
  const calls = (step) => {
    called ??= new Set(
      files.flatMap((file) =>
        [...(toolingReach(file)?.scripts ?? [])].map((script) =>
          basename(script)
        )
      )
    );
    if (called.size === 0) return false;
    const tokens = commandTokens(step.run);
    for (const script of called) {
      if (tokens.has(script)) return true;
    }
    return false;
  };
  return (step) => {
    if (!step.affected) return true;
    if (files.length === 0) return null;
    if ((everything || calls(step)) && !step.onlyAffectedFiles) return true;
    const hit = step.affected(reached, retargeted);
    if (!Array.isArray(hit)) return hit ? true : null;
    return hit.length > 0 ? hit : null;
  };
};
const commandFor = (step, need) =>
  Array.isArray(need)
    ? `${step.scopedRun ?? step.run} ${need.map((file) => `'${file}'`).join(' ')}`
    : step.run;

/**
 * Command a single step needs for a change to `files`, or null when skipped.
 * Evaluates only `step`, avoiding unrelated steps' affected rules.
 */
export const planStepAffected = (
  step,
  files,
  retargeted = [],
  versions = () => null
) => {
  const needed = needs(files, retargeted, versions)(step);
  return needed === null ? null : commandFor(step, needed);
};

const SLOW_TEST_FILE_MS = 5000;
const slowTestFileSet = () => {
  const common = commonDir(root);
  if (!common) return new Set();
  try {
    const times = JSON.parse(
      readFileSync(join(common, 'plate-test-times.json'), 'utf-8')
    );
    return new Set(
      Object.entries(times)
        .filter(([, ms]) => ms >= SLOW_TEST_FILE_MS)
        .map(([file]) => file)
    );
  } catch {
    return new Set();
  }
};
const fastTestSuiteFiles = () => {
  const slow = slowTestFileSet();
  return trackedFiles(root, { untracked: true })
    .filter((file) => inTestSuite(file) && !slow.has(file))
    .sort((a, b) => a.localeCompare(b));
};

const workspaceTestDirs = (repoRoot) => {
  const dirs = [];
  for (const parent of ['apps', 'packages', 'private-apps']) {
    const base = join(repoRoot, parent);
    if (!existsSync(base)) continue;
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(`${parent}/${entry.name}`);
    }
  }
  if (existsSync(join(repoRoot, 'api'))) dirs.push('api');
  return dirs;
};

const toRepoRelativeTestPath = (
  candidate,
  repoRoot,
  sectionDir = '',
  workspaces = null
) => {
  if (!candidate) return null;
  let cleaned = candidate.trim().replace(/^file:\/\//u, '');
  if (!cleaned) return null;
  const roots = [resolve(repoRoot)];
  try {
    const real = realpathSync(repoRoot);
    if (real !== roots[0]) roots.push(real);
  } catch {
    // Temp roots may already be gone when parsing synthetic logs.
  }
  if (isAbsolute(cleaned)) {
    for (const base of roots) {
      const rel = relative(base, cleaned).replaceAll('\\', '/');
      if (!rel.startsWith('..') && !isAbsolute(rel)) {
        cleaned = rel;
        break;
      }
    }
  } else {
    cleaned = cleaned.replaceAll('\\', '/').replace(/^\.\//u, '');
    const resolveInDir = (dir) => {
      const rel = relative(
        roots[0],
        resolve(roots[0], dir, cleaned)
      ).replaceAll('\\', '/');
      return !rel.startsWith('..') && !isAbsolute(rel) ? rel : null;
    };
    const scoped =
      sectionDir && !cleaned.startsWith(`${sectionDir}/`)
        ? resolveInDir(sectionDir)
        : null;
    if (scoped && existsSync(join(repoRoot, scoped))) {
      cleaned = scoped;
    } else if (!existsSync(join(repoRoot, cleaned))) {
      const dirs = workspaces ?? workspaceTestDirs(repoRoot);
      const matched = dirs
        .map((dir) =>
          !cleaned.startsWith(`${dir}/`) ? resolveInDir(dir) : null
        )
        .filter((rel) => rel && existsSync(join(repoRoot, rel)));
      if (matched.length === 1) {
        cleaned = matched[0];
      } else if (matched.length > 1) {
        return null;
      } else if (scoped) {
        cleaned = scoped;
      }
    }
  }
  return TEST.test(cleaned) ? cleaned : null;
};

/**
 * Extracts sorted unique repo-relative failing test file paths from `pnpm test:fast` output.
 */
export const extractFailingTestFiles = (output, repoRoot = root) => {
  const failing = new Set();
  const workspaces = workspaceTestDirs(repoRoot);
  for (const key of failuresOf(output, repoRoot, 'test').keys()) {
    const file = failureFile(key);
    const normalized = toRepoRelativeTestPath(file, repoRoot, '', workspaces);
    if (normalized) failing.add(normalized);
  }
  let sectionDir = '';
  let isolatedFile = null;
  let isolatedPendingError = null;
  let isolatedSawFail = false;
  let currentBunFile = null;
  let inBunSummary = false;
  let seenNodeFailure = false;
  const flushIsolated = () => {
    if (isolatedPendingError) {
      failing.add(isolatedPendingError);
      isolatedPendingError = null;
    }
    isolatedSawFail = false;
  };
  for (const raw of output.split('\n')) {
    const line = stripVTControlCharacters(raw);
    const banner = /^\[test\] bun (.+)$/u.exec(line);
    if (banner) {
      flushIsolated();
      currentBunFile = null;
      inBunSummary = false;
      seenNodeFailure = false;
      const target = banner[1].trim();
      const batch = /^(\S+) \(\d+ files?\)(?:\s+\[\d+\/\d+\])?$/u.exec(target);
      if (batch) {
        sectionDir = batch[1] === '.' ? '' : batch[1];
        isolatedFile = null;
      } else {
        isolatedFile = toRepoRelativeTestPath(target, repoRoot, '', workspaces);
        sectionDir = isolatedFile?.startsWith('apps/')
          ? isolatedFile.split('/').slice(0, 2).join('/')
          : '';
      }
      continue;
    }
    if (line.startsWith('[test] node ')) {
      flushIsolated();
      sectionDir = '';
      isolatedFile = null;
      currentBunFile = null;
      inBunSummary = false;
      seenNodeFailure = false;
      continue;
    }
    if (line.startsWith('bun test v')) {
      inBunSummary = false;
      seenNodeFailure = false;
      continue;
    }
    if (/^\d+ tests? failed:$/u.test(line)) {
      inBunSummary = true;
      continue;
    }
    const header = /^(\S+):$/u.exec(line);
    if (header && TEST.test(header[1])) {
      currentBunFile = toRepoRelativeTestPath(
        header[1],
        repoRoot,
        sectionDir,
        workspaces
      );
      continue;
    }
    if (line.startsWith('(fail) ')) {
      if (!inBunSummary && currentBunFile) failing.add(currentBunFile);
      else if (isolatedFile) {
        failing.add(isolatedFile);
        isolatedSawFail = true;
      }
      continue;
    }
    if (/^# Unhandled error\b/u.test(line)) {
      if (currentBunFile) failing.add(currentBunFile);
      else if (isolatedFile) {
        failing.add(isolatedFile);
        isolatedSawFail = true;
      }
      continue;
    }
    if (isolatedFile && /^\s*0 fail$/u.test(line) && !isolatedSawFail) {
      isolatedPendingError = null;
      continue;
    }
    if (isolatedFile && /^\s*[1-9]\d*\s+errors?$/u.test(line)) {
      failing.add(isolatedFile);
      isolatedSawFail = true;
      continue;
    }
    if (/^\s*✖ /u.test(line)) {
      seenNodeFailure = true;
      continue;
    }
    const nodeAt = /^test at (\S+?):\d+:\d+$/u.exec(line);
    if (nodeAt) {
      seenNodeFailure = true;
      const resolved = toRepoRelativeTestPath(
        nodeAt[1],
        repoRoot,
        sectionDir,
        workspaces
      );
      if (resolved) failing.add(resolved);
      continue;
    }
    const nodePropFile = /^\s*file:\s*['"]([^'"]+)['"]/u.exec(line);
    if (nodePropFile && seenNodeFailure) {
      const resolved = toRepoRelativeTestPath(
        nodePropFile[1],
        repoRoot,
        sectionDir,
        workspaces
      );
      if (resolved) failing.add(resolved);
      continue;
    }
    if (
      isolatedFile &&
      /^(?:error:|SyntaxError:|ReferenceError:|TypeError:)/u.test(line)
    ) {
      isolatedPendingError = isolatedFile;
      continue;
    }
  }
  flushIsolated();
  return [...failing].sort((a, b) => a.localeCompare(b));
};

/**
 * Computes shadow fast-test selection metadata for the `test` step on `files`.
 */
export const computeTestShadowSelection = (
  files,
  { fastFiles = fastTestSuiteFiles(), versions = () => null } = {}
) => {
  const shadowTotal = fastFiles.length;
  if (files.length === 0) {
    return {
      reachedFiles: [],
      selectedFiles: [],
      shadowFallback: null,
      shadowSelected: 0,
      shadowTotal,
    };
  }
  const manifests = files.includes(LOCKFILE)
    ? lockfileReach(versions?.(LOCKFILE))
    : [];
  if (manifests === null) {
    return {
      reachedFiles: null,
      selectedFiles: null,
      shadowFallback: 'lockfile',
      shadowSelected: shadowTotal,
      shadowTotal,
    };
  }
  const reached = [...files, ...manifests];
  if (
    reached.some((file) => GLOBAL_PATHS.some((path) => matches(path, file)))
  ) {
    return {
      reachedFiles: null,
      selectedFiles: null,
      shadowFallback: 'global',
      shadowSelected: shadowTotal,
      shadowTotal,
    };
  }
  const testStep = steps.find((step) => step.name === 'test');
  const called = new Set(
    files.flatMap((file) =>
      [...(toolingReach(file)?.scripts ?? [])].map((script) => basename(script))
    )
  );
  if (called.size > 0 && testStep) {
    const tokens = commandTokens(testStep.run);
    for (const script of called) {
      if (tokens.has(script)) {
        return {
          reachedFiles: null,
          selectedFiles: null,
          shadowFallback: 'runner',
          shadowSelected: shadowTotal,
          shadowTotal,
        };
      }
    }
  }
  const detail = reachesTestsDetail(reached);
  if (detail.fallback) {
    return {
      reachedFiles: null,
      selectedFiles: null,
      shadowFallback: detail.fallback,
      shadowSelected: shadowTotal,
      shadowTotal,
    };
  }
  const fastSet = new Set(fastFiles);
  const reachedFiles = [...detail.tests].sort((a, b) => a.localeCompare(b));
  const selectedFiles = reachedFiles.filter((file) => fastSet.has(file));
  return {
    reachedFiles,
    selectedFiles,
    shadowFallback: null,
    shadowSelected: selectedFiles.length,
    shadowTotal,
  };
};

/**
 * Classifies failing test files from `output` against `shadow`.
 * Confirmed unreached test files go in `shadowMissed`; non-zero exits with no
 * parseable test path set `shadowUnattributed: true` with an empty miss list.
 */
export const detectShadowMissedFailures = (
  output,
  shadow,
  { exit = 0, root: repoRoot = root } = {}
) => {
  if (exit === 0 || exit === INTERRUPTED) {
    return { shadowMissed: [], shadowUnattributed: false };
  }
  if (!shadow || shadow.shadowFallback !== null) {
    return { shadowMissed: [], shadowUnattributed: false };
  }
  const failing = extractFailingTestFiles(output, repoRoot);
  if (failing.length === 0) {
    return { shadowMissed: [], shadowUnattributed: true };
  }
  const covered = new Set(shadow.reachedFiles ?? shadow.selectedFiles);
  return {
    shadowMissed: failing.filter((file) => !covered.has(file)),
    shadowUnattributed: false,
  };
};

/**
 * Resolves a compact base identifier for `test` step shadow selection telemetry.
 */
export const resolveShadowBase = (
  repoRoot = root,
  { affected = false, base = null, baseRef = null } = {}
) => {
  if (affected) {
    if (!base) return null;
    if (base.kind === 'merge-base') {
      const target = baseRef ?? 'refs/remotes/origin/next';
      const result = spawnSync('git', ['merge-base', 'HEAD', target], {
        cwd: repoRoot,
        encoding: 'utf-8',
      });
      const sha = result.status === 0 ? result.stdout.trim() : '';
      return sha ? `merge-base:${sha}` : (base.label ?? 'merge-base');
    }
    return base.label ? `${base.kind}:${base.label}` : (base.kind ?? null);
  }
  const result = spawnSync('git', ['rev-parse', 'HEAD~1'], {
    cwd: repoRoot,
    encoding: 'utf-8',
  });
  const sha = result.status === 0 ? result.stdout.trim() : '';
  return sha ? `HEAD~1:${sha}` : 'HEAD~1';
};

/**
 * Formats compact shadow selection telemetry for `plate-check-steps.jsonl`.
 */
export const formatShadowTelemetry = (
  shadow,
  output,
  { exit = 0, root: repoRoot = root } = {}
) => ({
  shadowBase: shadow.shadowBase ?? null,
  shadowEligibleCount: shadow.shadowEligibleCount ?? shadow.shadowTotal,
  shadowFallback: shadow.shadowFallback,
  ...detectShadowMissedFailures(output, shadow, {
    exit,
    root: repoRoot,
  }),
  shadowSelected: shadow.shadowSelected,
  shadowTotal: shadow.shadowTotal,
});

/** The base that covers `step`, or else the narrowest need its bases leave. */
const planStep = (step, bases) => {
  let need = true;
  let needBase = null;
  // Tracing a changed tooling script to its callers reads every source, so
  // the base with the fewest changed files goes first and usually covers.
  const fewest = bases.toSorted((a, b) => a.files.length - b.files.length);
  for (const base of fewest) {
    if (base.kind === 'exact') return { cover: base };
    const needed = needs(base.files, base.retargeted, base.versions)(step);
    if (needed === null) return { cover: base };
    if (
      Array.isArray(needed) &&
      (!Array.isArray(need) || needed.length < need.length)
    ) {
      need = needed;
      needBase = base;
    } else if (!Array.isArray(need) && needBase === null) {
      needBase = base;
    }
  }
  return { base: needBase, need };
};

/**
 * Each default step with the command a change to `files` needs, or null.
 * `versions` gives a changed file's text before and after, as a cache base
 * does.
 */
export const planAffected = (files, retargeted = [], versions = () => null) => {
  const need = needs(files, retargeted, versions);
  return steps
    .filter((step) => !step.optIn)
    .map((step) => {
      const needed = need(step);
      return {
        step,
        command: needed === null ? null : commandFor(step, needed),
      };
    });
};

const LAND_SPEED_WARN_MS = 5000;
const LAND_SPEED_FAIL_MS = 15_000;

const legacyHeavyLandSteps = (repoRoot = root) => {
  const file = join(repoRoot, 'tooling/scripts/land-speed-baseline.json');
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf-8'));
    const list =
      data?.['land-speed/heavy-land-step']?.['tooling/scripts/check.mjs'];
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return null;
  }
};

export const evaluateLandSpeedGuard = ({
  affected,
  elapsedMs,
  isLoaded,
  legacyHeavy,
  light,
  seconds = Math.round(elapsedMs / 1000),
  status,
  step,
}) => {
  if (
    !affected ||
    light ||
    status !== 0 ||
    !step?.land ||
    legacyHeavy.has(step.name) ||
    isLoaded
  ) {
    return { level: 'ok', message: null };
  }
  if (elapsedMs > LAND_SPEED_FAIL_MS) {
    return {
      level: 'fail',
      message: `[check] land-speed budget exceeded: ${step.name} took ${seconds}s (>15s limit for new land: true checks). Move it to async Local CI (land: false) or optimize under 5s.`,
    };
  }
  if (elapsedMs > LAND_SPEED_WARN_MS) {
    return {
      level: 'warn',
      message: `[check] land-speed warning: ${step.name} took ${seconds}s (>5s target for new land: true checks). Optimize under 5s or move to async Local CI (land: false).`,
    };
  }
  return { level: 'ok', message: null };
};

const FRESH_ENV = {
  PLITE_BROWSER_FORCE_PROOF: '1',
  PLITE_PROOF_FORCE_BUILD: '1',
};

const runStep = (
  step,
  command,
  { cores, forceBuild, fresh, log, running, watchMemory, writing }
) => {
  const started = Date.now();
  const watch = !writing && step.unchangedFiles;
  const before = watch && step.unchangedFiles();
  const output = openSync(log, 'w');
  const freshEnv = fresh
    ? forceBuild
      ? FRESH_ENV
      : { PLITE_BROWSER_FORCE_PROOF: '1' }
    : {};
  const child = spawn('bash', ['-o', 'pipefail', '-c', command], {
    cwd: root,
    env: {
      ...process.env,
      ...freshEnv,
      CHECK_CORES: String(cores),
    },
    stdio: ['ignore', output, output],
  });
  closeSync(output);
  running.add(child);
  const unwatch = watchMemory(child.pid, {
    stopped: (text) => appendFileSync(log, `\n[check] ${step.name} ${text}\n`),
  });
  return new Promise((resolveStep) => {
    const finish = (code) => {
      if (!running.delete(child)) return;
      unwatch();
      let status = code;
      if (status === 0 && watch && step.unchangedFiles() !== before) {
        appendFileSync(
          log,
          `[check] ${step.name} changed files under packages/.\n`
        );
        status = 1;
      }
      const elapsedMs = Date.now() - started;
      resolveStep({
        elapsedMs,
        seconds: Math.round(elapsedMs / 1000),
        status,
      });
    };
    child.once('error', (error) => {
      appendFileSync(log, `${error.message}\n`);
      finish(1);
    });
    child.once('exit', (code) => finish(code ?? 1));
  });
};

// The longest steps start first, because a half-hour step that waits for
// free cores behind short ones runs past Local CI's hour and reports nothing.
const schedule = async (entries, budget, start, stopped, seconds) => {
  const slots = ({ step }) => Math.min(step.cores ?? 1, budget);
  const pending = entries
    .filter(({ step }) => !step.alone)
    .toSorted(
      (a, b) =>
        (seconds.get(b.step.name) ?? 0) - (seconds.get(a.step.name) ?? 0) ||
        (b.step.cores ?? 1) - (a.step.cores ?? 1)
    );
  const unfinished = new Set(pending.map(({ step }) => step.name));
  const held = new Set();
  const active = new Set();
  let free = budget;
  const launch = () => {
    for (const entry of [...pending]) {
      const holds = entry.step.holds ?? [];
      const after = entry.step.after ?? [];
      if (
        slots(entry) > free ||
        holds.some((name) => held.has(name)) ||
        after.some((name) => unfinished.has(name))
      ) {
        continue;
      }
      pending.splice(pending.indexOf(entry), 1);
      free -= slots(entry);
      for (const name of holds) held.add(name);
      const run = start(entry).then(() => {
        free += slots(entry);
        for (const name of holds) held.delete(name);
        unfinished.delete(entry.step.name);
        active.delete(run);
      });
      active.add(run);
    }
  };
  launch();
  while (active.size > 0) {
    await Promise.race(active);
    if (!stopped()) launch();
  }
  for (const entry of entries.filter(({ step }) => step.alone)) {
    if (stopped()) break;
    await start(entry);
  }
};

const main = async () => {
  const rawArgs = process.argv.slice(2);
  let baseRef = null;
  const args = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    if (rawArgs[i] === '--base') {
      const value = rawArgs[i + 1];
      if (!value || value.startsWith('--')) {
        console.error('[check] --base needs a git ref.');
        return 1;
      }
      baseRef = value;
      i += 1;
      continue;
    }
    args.push(rawArgs[i]);
  }
  const flags = [
    '--affected',
    '--audit',
    '--browser',
    '--build',
    '--deep',
    '--light',
    '--list',
    '--perf',
    '--reads',
    '--write',
  ];
  const unknownFlags = args.filter(
    (arg) => arg.startsWith('--') && !flags.includes(arg)
  );
  if (unknownFlags.length > 0) {
    console.error(
      `[check] unknown flag: ${unknownFlags.join(', ')}. Flags: ${flags.join(', ')}.`
    );
    return 1;
  }
  const writing = args.includes('--write');
  const names = args.filter((arg) => !arg.startsWith('--'));
  if (args.includes('--list')) {
    for (const step of steps) {
      console.info(
        `${step.name}\t${step.run}${step.optIn ? `\t(opt-in: ${step.optIn} or by name)` : ''}${step.light === true ? '\t(--light: the gate)' : step.light ? `\t(--light: ${step.light})` : ''}`
      );
    }
    return 0;
  }
  const unknown = names.filter(
    (name) => !steps.some((step) => step.name === name)
  );
  if (unknown.length > 0) {
    console.error(
      `[check] unknown step: ${unknown.join(', ')}. Run pnpm check --list.`
    );
    return 1;
  }
  const optIns = args.filter((arg) => steps.some((step) => step.optIn === arg));
  if (writing && optIns.length > 0) {
    console.error(
      `[check] ${optIns.join(' and ')} runs a step with no writer; run it without --write.`
    );
    return 1;
  }
  const affected = args.includes('--affected');
  if (baseRef && !affected) {
    console.error('[check] --base needs --affected.');
    return 1;
  }
  if (affected && (writing || optIns.length > 0 || names.length > 0)) {
    console.error(
      '[check] --affected picks its own steps; run it without step names, --write, --audit, --build, --browser or --reads.'
    );
    return 1;
  }
  const deep = args.includes('--deep');
  if (deep && (affected || writing || optIns.length > 0 || names.length > 0)) {
    console.error(
      '[check] --deep runs every step that --build --browser runs; run it without --affected, step names, --write, --audit, --build, --browser or --reads.'
    );
    return 1;
  }
  const light = args.includes('--light');
  const heavy = names.filter(
    (name) => !steps.find((step) => step.name === name).light
  );
  if (light && (deep || writing || optIns.length > 0)) {
    console.error(
      '[check] --light runs the light bound of the formal checks it names, of affected active formal checks with --affected, or of every one; run it without --deep, --write, --audit, --build, --browser or --reads.'
    );
    return 1;
  }
  if (light && heavy.length > 0) {
    console.error(
      `[check] ${heavy.join(', ')} has no light bound. Steps with one: ${steps
        .filter((step) => step.light)
        .map((step) => step.name)
        .join(', ')}.`
    );
    return 1;
  }

  if (lockfileInstalled(root) === false) {
    console.info(
      `[check] ${LOCKFILE} differs from the lockfile pnpm last installed; installing it.`
    );
    const failure = installLockfile(root);
    if (failure !== null) {
      console.error(
        `[check] pnpm install failed, so the steps would run against stale node_modules:\n${failure}`
      );
      return 1;
    }
  }

  let chosen = affected
    ? steps.filter((step) => !step.optIn && (!light || step.light))
    : deep
      ? deepSteps
      : selectSteps(args);
  if (affected && !light) {
    const later = chosen.filter((step) => !step.land);
    if (later.length > 0) {
      console.info(
        `  skip ${later.map((step) => step.name).join(', ')}: Local CI runs them on next after landing`
      );
    }
    chosen = chosen.filter((step) => step.land);
  }
  chosen = chosen.filter((step) => {
    if (!step.partOf) return true;
    const owners = Array.isArray(step.partOf) ? step.partOf : [step.partOf];
    return !owners.every((name) => chosen.some((other) => other.name === name));
  });
  if (!hasPrivateHalf(root)) {
    const asked = chosen.filter(
      (step) =>
        step.private && (names.includes(step.name) || args.includes(step.optIn))
    );
    if (asked.length > 0) {
      console.error(
        `[check] ${asked.map((step) => step.name).join(', ')} reads udecode/plate-private's files, which this checkout does not have; in a team clone, node tooling/scripts/git-private.mjs start puts them on disk.`
      );
      return 1;
    }
    for (const step of chosen.filter((entry) => entry.private)) {
      console.info(
        `  skip ${step.name}: it reads udecode/plate-private's files`
      );
    }
    chosen = chosen.filter((step) => !step.private);
  }
  // A light pass is a pass of its own command, logged under its own name, so
  // it never covers a full run or moves the step's typical time.
  if (light) {
    chosen = chosen.map((step) => ({
      ...step,
      baseName: step.name,
      name: `${step.name} --light`,
      run: step.light === true ? step.run : step.light,
    }));
  }
  const fresh = freshRun(process.env);
  const landing = process.env.PSTACK_LAND_CHECK === '1';
  const logStep = stepLogger(root, { affected, deep, fresh, landing });
  const near = affected || deep;
  const cache = openCache(root, { fresh: writing || fresh });
  const selected = [];
  for (const step of chosen) {
    const scope = {
      command: expand(step.run),
      filesOnly: step.filesOnly,
      key: step.key,
      name: step.name,
    };
    const {
      base,
      cover: covered,
      need,
    } = planStep(
      step,
      cache.bases(scope, { baseRef, mergeBase: affected, near })
    );
    const ran = Array.isArray(need) ? { ...scope, tests: need } : scope;
    const cover =
      covered ??
      (ran === scope ? null : planStep(step, cache.bases(ran, { near })).cover);
    if (cover) {
      console.info(
        `  skip ${step.name}: ${cover.label}${cover.files.length > 0 ? `, and none of the ${cover.files.length} files changed since reaches it` : ''}`
      );
      logStep({ step: step.name, covered: cover.label });
      continue;
    }
    let shadow = null;
    if (step.name === 'test' && !writing) {
      const fastFiles = fastTestSuiteFiles();
      const shadowEligibleCount = fastFiles.length;
      const noBase = () => ({
        reachedFiles: null,
        selectedFiles: null,
        shadowBase: null,
        shadowEligibleCount,
        shadowFallback: 'no-base',
        shadowSelected: fastFiles.length,
        shadowTotal: fastFiles.length,
      });
      if (affected) {
        if (Array.isArray(need)) {
          const fastSet = new Set(fastFiles);
          const reachedFiles = [...need].sort((a, b) => a.localeCompare(b));
          const selectedFiles = reachedFiles.filter((file) =>
            fastSet.has(file)
          );
          shadow = {
            reachedFiles,
            selectedFiles,
            shadowBase: resolveShadowBase(root, { affected, base, baseRef }),
            shadowEligibleCount,
            shadowFallback: null,
            shadowSelected: selectedFiles.length,
            shadowTotal: fastFiles.length,
          };
        } else if (base) {
          const computed = computeTestShadowSelection(base.files, {
            fastFiles,
            versions: base.versions,
          });
          shadow =
            computed.shadowFallback === null
              ? noBase()
              : {
                  ...computed,
                  shadowBase: resolveShadowBase(root, {
                    affected,
                    base,
                    baseRef,
                  }),
                  shadowEligibleCount,
                };
        } else {
          shadow = noBase();
        }
      } else {
        const diffFiles = changedSince(root, 'HEAD~1');
        shadow =
          diffFiles === null
            ? noBase()
            : {
                ...computeTestShadowSelection(diffFiles, { fastFiles }),
                shadowBase: resolveShadowBase(root, { affected }),
                shadowEligibleCount,
              };
      }
    }
    selected.push({
      command: writing ? step.write : commandFor(step, need),
      scope: ran,
      shadow,
      step,
    });
  }
  runtimeImports?.save();
  if (selected.some(({ step }) => step.standaloneLockfiles)) {
    const standalone = ensureStandaloneLockfiles(root, {
      onInstall: (dir) =>
        console.info(
          `[check] ${relative(root, dir)}/${LOCKFILE} is missing or out of date in node_modules; installing it.`
        ),
    });
    if (standalone !== null) {
      console.error(
        `[check] pnpm install in ${relative(root, standalone.dir)} failed, so the steps would run against missing or stale node_modules:\n${standalone.output}`
      );
      return 1;
    }
  }
  const group = Boolean(process.env.GITHUB_ACTIONS);
  const results = new Map();
  const share = workerBudget();
  const typical = typicalSeconds(root);
  // Writers can read each other's output, so --write keeps one step at a time.
  let budget = 1;
  const proofPath = join(root, '.agents', 'pstack', 'proof.mjs');
  const { reserve, watchMemory } = existsSync(proofPath)
    ? await import(pathToFileURL(proofPath).href)
    : {
        reserve: () => () => {},
        watchMemory: () => () => {},
      };
  const logs = mkdtempSync(join(tmpdir(), 'plate-check-'));
  const running = new Set();
  let interrupted = 0;
  // Steps share this process group, so a terminal's or supervisor's signal to
  // the group reaches each of them; this passes on one sent to this process.
  const stop = (signal) => {
    interrupted ||= 128 + osConstants.signals[signal];
    for (const child of running) child.kill(signal);
  };
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, stop);
  const recordsPasses = selected.some(({ scope }) => scope.key);
  if (recordsPasses) cache.watch();
  let firstFailure = null;
  let forcedPliteBuild = false;
  const legacyHeavy =
    affected && !light && !writing ? legacyHeavyLandSteps(root) : null;
  const enforceLandSpeed = legacyHeavy !== null;
  const start = async ({ command, scope, shadow, step }) => {
    console.info(`[check] ${step.name} started`);
    const log = join(logs, `${step.name}.log`);
    cache.begin(step.name);
    const usesPliteBuild = step.holds?.includes('apps/plite/out');
    const forceBuild = fresh && (!usesPliteBuild || !forcedPliteBuild);
    if (usesPliteBuild && forceBuild) forcedPliteBuild = true;
    const result = await runStep(step, command, {
      cores: Math.min(step.cores ?? 1, budget),
      forceBuild,
      fresh,
      log,
      running,
      watchMemory,
      writing,
    });
    const reason = cache.end(step.name);
    const landSpeedGuard = interrupted
      ? { level: 'ok', message: null }
      : evaluateLandSpeedGuard({
          affected: enforceLandSpeed,
          elapsedMs: result.elapsedMs,
          isLoaded: loadavg()[0] >= cpus().length,
          legacyHeavy,
          light,
          seconds: result.seconds,
          status: result.status,
          step,
        });
    if (landSpeedGuard.level === 'fail') {
      result.status = 1;
    }
    results.set(step.name, result);
    const logOutput = readFileSync(log, 'utf-8');
    const exit = interrupted ? INTERRUPTED : result.status;
    const shadowTelemetry =
      shadow && step.name === 'test'
        ? formatShadowTelemetry(shadow, logOutput, { exit, root })
        : {};
    logStep({
      cores: Math.min(step.cores ?? 1, budget),
      exit,
      seconds: result.seconds,
      step: step.name,
      ...shadowTelemetry,
    });
    // pnpm exits 0 when an interrupt stops its script, so a step that ends
    // after one never counts as passed.
    if (!interrupted && result.status !== 0) {
      firstFailure ??= step.name;
    } else if (!interrupted) {
      cache.record(scope, result.seconds, reason);
    }
    if (group) console.info(`::group::${step.name}`);
    console.info(`${group ? '' : '\n'}[check] ${step.name}: ${command}`);
    process.stdout.write(logOutput);
    rmSync(log, { force: true });
    const state = interrupted
      ? 'interrupted'
      : result.status === 0
        ? 'ok'
        : `failed (exit ${result.status})`;
    console.info(`[check] ${step.name} ${state} in ${result.seconds}s`);
    if (landSpeedGuard.level === 'fail') {
      console.error(landSpeedGuard.message);
    } else if (landSpeedGuard.level === 'warn') {
      console.warn(landSpeedGuard.message);
    }
    if (!interrupted && result.status !== 0) {
      for (const line of formatStepFailure(step, { writing })) {
        console.info(line);
      }
    }
    if (group) console.info('::endgroup::');
  };
  const stopped = () =>
    interrupted !== 0 || (affected && firstFailure !== null);
  try {
    if (writing) {
      for (const entry of selected) {
        if (stopped()) break;
        await start(entry);
      }
    } else {
      const tiers = affected
        ? [
            selected.filter(({ step }) => step.quick),
            selected.filter(({ step }) => !step.quick),
          ]
        : [selected];
      // Each tier asks the pool for only the cores its own steps use, so a
      // landing whose change reaches only the quick steps waits for one or two.
      for (const tier of tiers.filter((entries) => entries.length > 0)) {
        if (stopped()) break;
        budget = Math.min(
          share,
          tier.reduce(
            (sum, { step }) => sum + Math.min(step.cores ?? 1, share),
            0
          )
        );
        const release = reserve(budget, 'pnpm check');
        try {
          await schedule(tier, budget, start, stopped, typical);
        } finally {
          release();
        }
      }
    }
  } finally {
    for (const signal of signals) process.removeListener(signal, stop);
    rmSync(logs, { force: true, recursive: true });
  }
  if (interrupted) return interrupted;
  const { dropped } = cache.flush();
  if (dropped) console.info(`[check] ${dropped}.`);

  console.info('\n[check] summary');
  let failed = 0;
  for (const { step } of selected) {
    if (!results.has(step.name)) {
      console.info(
        `  ${step.name.padEnd(20)}     -  not started: ${firstFailure} failed first`
      );
      continue;
    }
    const { seconds, status } = results.get(step.name);
    const fix = resolveStepFix(step, { writing });
    if (status !== 0) failed += 1;
    const state =
      status === 0
        ? 'ok'
        : `failed (exit ${status})${fix ? `; fix: ${fix}` : ''}`;
    console.info(
      `  ${step.name.padEnd(20)} ${String(seconds).padStart(4)}s  ${state}`
    );
    if (status !== 0 && step.invariant) {
      console.info(`    invariant: ${step.invariant}`);
    }
  }
  if (failed > 0) {
    const unstarted = selected.length - results.size;
    console.error(
      `[check] ${failed} of ${selected.length} steps failed${unstarted > 0 ? `, and ${unstarted} did not start` : ''}.`
    );
    return 1;
  }
  const covered = chosen.length - selected.length;
  console.info(
    `[check] all ${selected.length} steps passed${covered > 0 ? `; ${covered} skipped on an earlier pass` : ''}.`
  );
  return 0;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // exitCode instead of exit, so the step logs written to a pipe drain first.
  void main().then((code) => {
    process.exitCode = code;
  });
}
