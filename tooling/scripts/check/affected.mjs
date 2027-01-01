import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { cpus, freemem } from 'node:os';
import { delimiter, join, relative } from 'node:path';

import { commonDir } from '../check-steps.mjs';
import { storedGraph } from '../import-graph.mjs';
import { gauntletReach } from './affected-gauntlets.mjs';
import {
  CODE,
  FORMATTER_ONLY,
  formatted,
  inTestSuite,
  isProse,
  matches,
  PROSE,
  reachesProduct,
  repoTrackedFiles,
  RESOLVER_CONFIG,
  root,
  source,
  TEST,
  toolingReach,
  touches,
  TYPED,
} from './affected-reach.mjs';
import {
  directPackageImporters,
  directPackageTestImporters,
  directWorkspaceImporters,
  isVersionOnlyPackageJson,
  reachesTests,
  reachesTestsDetail,
} from './affected-tests.mjs';

export {
  CODE,
  directPackageImporters,
  directPackageTestImporters,
  directWorkspaceImporters,
  FORMATTER_ONLY,
  formatted,
  gauntletReach,
  inTestSuite,
  isProse,
  isVersionOnlyPackageJson,
  matches,
  PROSE,
  reachesProduct,
  reachesTests,
  reachesTestsDetail,
  repoTrackedFiles,
  RESOLVER_CONFIG,
  root,
  source,
  TEST,
  toolingReach,
  touches,
  TYPED,
};

export const PRIVATE_FILES_INPUTS = [
  'tooling/scripts/private-files.mjs',
  'tooling/scripts/private-files-git.mjs',
  'tooling/scripts/private-files-history.mjs',
  'tooling/scripts/private-files-pairs.mjs',
  'tooling/scripts/private-files-worktree.mjs',
];

// Resolution never tries a prose extension, and an import that names one by
// its full path could not resolve before the file was added.
export const canRetargetImports = (files, retargeted) =>
  retargeted.some((file) => !PROSE.test(file)) ||
  touches(
    '.gitprivate',
    'packages/platejs/scripts/subpath-source-map.json',
    'tooling/scripts/git-private-imports-cache.mjs',
    'tooling/scripts/import-graph-store.mjs',
    'tooling/scripts/import-graph.mjs',
    'tooling/scripts/import-graph/',
    ...PRIVATE_FILES_INPUTS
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
  process.once('exit', () => {
    runtimeImports?.save();
  });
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
    if (touches(script, 'config/plate-source-aliases.ts', ...paths)(files)) {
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
export const saveRuntimeImports = () => {
  runtimeImports?.save();
};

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
const splitLockfileDocuments = (text) => {
  const docs = text
    .replaceAll('\r\n', '\n')
    .split(/^---[ \t]*$/mu)
    .map((doc) => doc.trim())
    .filter(Boolean);
  if (docs.length === 0) return { boot: '', project: '' };
  return {
    boot: docs.slice(0, -1).join('\n---\n'),
    project: docs.at(-1),
  };
};
const lockfileChange = (before, after) => {
  const beforeDocs = splitLockfileDocuments(before);
  const afterDocs = splitLockfileDocuments(after);
  // Boot-document edits change pnpm/configDependencies and reach every step.
  if (beforeDocs.boot !== afterDocs.boot) return null;
  const [was, now] = [
    lockfileSections(beforeDocs.project),
    lockfileSections(afterDocs.project),
  ];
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

export const packageDiff = () =>
  spawnSync(
    'bash',
    [
      '-c',
      'git diff --no-ext-diff -- packages; git ls-files --others --exclude-standard -- packages',
    ],
    { cwd: root, encoding: 'utf-8', maxBuffer: 1024 * 1024 * 256 }
  ).stdout;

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

export const prependWorkspaceBinPath = (
  envPath = '',
  repoRoot = root,
  pathDelimiter = delimiter
) => {
  const binDir = join(repoRoot, 'node_modules/.bin');
  const entries = String(envPath ?? '')
    .split(pathDelimiter)
    .filter(Boolean);
  if (entries[0] === binDir) return String(envPath ?? '');
  return [binDir, ...entries.filter((entry) => entry !== binDir)].join(
    pathDelimiter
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

// Steps run side by side within the worker share that land.mjs reserves for
// its checks. `cores` is how many of those slots a step occupies, default 1,
// passed to its command as CHECK_CORES. `holds` are exclusive write locks and
// `reads` are shared read locks: multiple `reads` on the same folder overlap
// concurrently, while a `holds` writer drains active readers (blocking trailing
// readers via writeWaiting fairness) and excludes both readers and writers. An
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
