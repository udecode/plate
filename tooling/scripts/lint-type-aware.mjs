#!/usr/bin/env node
// Single-process type-aware linter runner backed by Bun 1.5 `bun lint --type-aware`.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const LINTABLE_FILE_RE = /\.[cm]?[jt]sx?$/u;

const IGNORED_TOP_DIRS = new Set([
  'content',
  'docs',
  'execution',
  'node_modules',
  'patches',
  'private-apps',
  'public',
  'skills',
  'test-results',
  'tmp',
]);

const CONTAINER_DIRS = new Set(['apps', 'packages']);

// Heaviest workspaces first (LPT) so concurrent runs finish with minimal tail.
const UNIT_WEIGHT = new Map([
  ['packages/platejs', 100],
  ['apps/www', 85],
  ['packages/plitejs', 60],
  ['apps/plite', 25],
  ['api', 20],
  ['tooling', 18],
  ['business', 14],
  ['packages/cli', 12],
  ['packages/test', 10],
  ['benchmarks', 8],
  ['plate-verify', 8],
]);

const weightOf = (unit) => {
  if (unit.length === 1 && UNIT_WEIGHT.has(unit[0])) {
    return UNIT_WEIGHT.get(unit[0]);
  }
  return 5;
};

const isDirectory = (relPath, root = REPO_ROOT) => {
  try {
    return statSync(path.join(root, relPath)).isDirectory();
  } catch {
    return false;
  }
};

export const expandWorkspaceUnits = (root = REPO_ROOT) => {
  const units = [];
  const rootFiles = [];

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (entry.isFile()) {
      if (LINTABLE_FILE_RE.test(entry.name)) {
        rootFiles.push(entry.name);
      }
      continue;
    }
    if (!entry.isDirectory() || IGNORED_TOP_DIRS.has(entry.name)) continue;

    if (CONTAINER_DIRS.has(entry.name)) {
      const containerAbs = path.join(root, entry.name);
      for (const child of readdirSync(containerAbs, { withFileTypes: true })) {
        if (!child.isDirectory() || child.name.startsWith('.')) continue;
        units.push([`${entry.name}/${child.name}`]);
      }
      continue;
    }

    units.push([entry.name]);
  }

  if (rootFiles.length > 0) {
    units.push(rootFiles.sort((a, b) => a.localeCompare(b)));
  }

  return units.sort(
    (a, b) => weightOf(b) - weightOf(a) || a[0].localeCompare(b[0])
  );
};

export const planLintUnits = (rawTargets, root = REPO_ROOT) => {
  const cleaned = [
    ...new Set(
      rawTargets
        .map((target) => target.replace(/^\.\//u, '').replace(/\/+$/u, ''))
        .filter(Boolean)
    ),
  ];

  if (cleaned.length === 0 || cleaned.includes('.')) {
    return expandWorkspaceUnits(root);
  }

  const dirUnits = [];
  const files = [];
  for (const target of cleaned) {
    if (!existsSync(path.join(root, target))) continue;
    if (isDirectory(target, root)) {
      if (CONTAINER_DIRS.has(target)) {
        for (const child of readdirSync(path.join(root, target), {
          withFileTypes: true,
        })) {
          if (!child.isDirectory() || child.name.startsWith('.')) continue;
          dirUnits.push([`${target}/${child.name}`]);
        }
      } else {
        dirUnits.push([target]);
      }
    } else {
      files.push(target);
    }
  }

  const units = [...dirUnits];
  if (files.length > 0) {
    units.push(files.sort((a, b) => a.localeCompare(b)));
  }

  return units.sort(
    (a, b) => weightOf(b) - weightOf(a) || a[0].localeCompare(b[0])
  );
};

const parseArgs = (argv) => {
  let jobs = null;
  let threads = null;
  const targets = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--jobs' || arg.startsWith('--jobs=')) {
      let value;
      if (arg === '--jobs') {
        i += 1;
        value = argv[i];
      } else {
        value = arg.slice('--jobs='.length);
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --jobs value: ${value}`);
      }
      jobs = parsed;
      continue;
    }
    if (arg === '--threads' || arg.startsWith('--threads=')) {
      let value;
      if (arg === '--threads') {
        i += 1;
        value = argv[i];
      } else {
        value = arg.slice('--threads='.length);
      }
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`Invalid --threads value: ${value}`);
      }
      threads = parsed;
      continue;
    }
    if (arg === '--') {
      targets.push(...argv.slice(i + 1));
      break;
    }
    targets.push(arg);
  }

  return { jobs, targets, threads };
};

const bunBin = (root = REPO_ROOT) => {
  const local = path.join(root, 'node_modules', '.bin', 'bun');
  if (existsSync(local)) return local;
  const repoLocal = path.join(REPO_ROOT, 'node_modules', '.bin', 'bun');
  return existsSync(repoLocal) ? repoLocal : 'bun';
};

const runBunLint = (targets, { root, threads }) =>
  new Promise((resolve, reject) => {
    const args = [
      'lint',
      '--no-script',
      '--disable-nested-config',
      '--type-aware',
      `--threads=${threads}`,
      '--report-unused-disable-directives-severity=error',
      '--no-error-on-unmatched-pattern',
      '--',
      ...targets,
    ];
    const child = spawn(bunBin(root), args, {
      cwd: root,
      env: process.env,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      resolve(code ?? (signal ? 128 : 1));
    });
  });

export const MAX_DEFAULT_LINT_THREADS = 16;
export const FULL_BUDGET_CHECK_CORES = 8;

export const resolveLintThreads = ({
  checkCores = process.env.CHECK_CORES,
  cliThreads = null,
  cpuCount = availableParallelism(),
} = {}) => {
  if (cliThreads !== null && cliThreads !== undefined) {
    return cliThreads;
  }
  const parsedCheckCores = Number(checkCores);
  if (Number.isInteger(parsedCheckCores) && parsedCheckCores > 0) {
    const target =
      parsedCheckCores >= FULL_BUDGET_CHECK_CORES
        ? Math.max(parsedCheckCores, MAX_DEFAULT_LINT_THREADS)
        : parsedCheckCores;
    return Math.min(target, cpuCount);
  }
  return Math.min(MAX_DEFAULT_LINT_THREADS, cpuCount);
};

export const main = async (argv = process.argv.slice(2), root = REPO_ROOT) => {
  const { targets, threads: cliThreads } = parseArgs(argv);
  const units = planLintUnits(targets, root);
  if (units.length === 0) return 0;

  const threads = resolveLintThreads({ cliThreads });

  const flatTargets = units.flat();
  const exitCode = await runBunLint(flatTargets, { root, threads });
  if (exitCode !== 0) {
    process.stderr.write(
      `[lint-type-aware] bun lint failed (exit ${exitCode})\n`
    );
  }
  return exitCode;
};

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  process.exitCode = await main();
}
