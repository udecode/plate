import { existsSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const LINTABLE_FILE_RE = /\.[cm]?[jt]sx?$/u;
export const TEST_FILE_RE =
  /(?:^|\/)__tests__\/|(?:\.(?:spec|test)\.[cm]?[jt]sx?)$/u;
export const CACHE_VERSION = 'v3';

export const MAX_DEFAULT_LINT_THREADS = 16;
export const FULL_BUDGET_CHECK_CORES = 8;

const IGNORED_TOP_DIRS = new Set([
  'content',
  'docs',
  'execution',
  'node_modules',
  'patches',
  'private-apps',
  'public',
  'references',
  'skills',
  'src',
  'test-results',
  'tmp',
]);

const CONTAINER_DIRS = new Set(['apps', 'packages']);
const SUB_UNIT_CONTAINERS = new Set(['apps/www', 'packages/platejs']);

export const HASH_SKIP_DIRS = new Set([
  '.git',
  '.next',
  '.next-plite-browser',
  '.next-plite-browser-prod',
  '.source',
  '.source-async',
  '.source-dev',
  '.tmp',
  '.turbo',
  '__registry__',
  'dist',
  'node_modules',
  'out',
  'public',
  'test-results',
  'tmp',
]);

// Heaviest workspaces first (LPT) so concurrent runs finish with minimal tail.
const UNIT_WEIGHT = new Map([
  ['packages/platejs/src', 95],
  ['packages/platejs', 100],
  ['apps/www/src', 80],
  ['apps/www', 85],
  ['apps/plite', 25],
  ['api', 20],
  ['tooling', 18],
  ['apps/www/tests', 16],
  ['business', 14],
  ['packages/cli', 12],
  ['packages/playwright', 10],
  ['apps/www/scripts', 9],
  ['packages/platejs/test', 9],
  ['benchmarks', 8],
  ['plate-verify', 8],
]);

// Conservative workspace dependency graph for type-aware lint cache invalidation.
// Dependency hashes exclude test-only files (*.spec.*, *.test.*, __tests__/) so
// test edits never invalidate downstream workspaces while self hashes include all files.
export const UNIT_DEPENDENCIES = new Map([
  ['packages/platejs', []],
  [
    'packages/platejs/src',
    ['packages/platejs/tsconfig.json', 'packages/platejs/package.json'],
  ],
  [
    'packages/platejs/test',
    [
      'packages/platejs/src',
      'packages/playwright',
      'packages/platejs/tsconfig.json',
      'packages/platejs/package.json',
    ],
  ],
  [
    'packages/platejs/type-tests',
    [
      'packages/platejs/src',
      'packages/platejs/tsconfig.type-tests.json',
      'packages/platejs/package.json',
    ],
  ],
  [
    'packages/platejs/scripts',
    ['packages/platejs/src', 'packages/platejs/package.json'],
  ],
  ['packages/platejs/tsconfig.entrypoints', []],
  [
    'packages/playwright',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/platejs/tsconfig.json',
    ],
  ],
  [
    'packages/cli',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/platejs/tsconfig.json',
    ],
  ],
  [
    'api',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/platejs/dist',
      'api/pnpm-lock.yaml',
    ],
  ],
  [
    'business',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/platejs/dist',
      'packages/playwright',
      'business/pnpm-lock.yaml',
    ],
  ],
  [
    'plate-verify',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
    ],
  ],
  [
    'benchmarks',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
    ],
  ],
  ['config', []],
  [
    'apps/www',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
      'apps/www/.next/types',
      'apps/www/.source',
    ],
  ],
  ['apps/www/docs', []],
  ['apps/www/types', []],
  [
    'apps/www/src',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
      'apps/www/.next/types',
      'apps/www/.source',
      'apps/www/tsconfig.json',
      'apps/www/package.json',
    ],
  ],
  [
    'apps/www/tests',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
      'apps/www/src',
      'apps/www/tsconfig.json',
      'apps/www/package.json',
      'apps/www/playwright.config.ts',
    ],
  ],
  [
    'apps/www/scripts',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
      'apps/www/src',
      'apps/www/tsconfig.json',
      'apps/www/package.json',
    ],
  ],
  [
    'apps/plite',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
      'apps/www/tsconfig.json',
      'apps/www/src/types',
      'apps/plite/.next/types',
    ],
  ],
  [
    'tooling',
    [
      'packages/platejs/src',
      'packages/platejs/package.json',
      'packages/playwright',
      'apps/www/src',
      'apps/www/scripts',
    ],
  ],
]);

export const ROOT_FILES_DEPS = [
  'packages/platejs/src',
  'apps/www/src',
  'tooling',
];

export const CONTAINER_ROOT_FILES_DEPS = new Map([
  ['apps/www', ['packages/platejs/src', 'packages/playwright', 'apps/www/src']],
  ['packages/platejs', ['packages/platejs/src']],
]);

const SORTED_UNIT_NAMES = [...UNIT_DEPENDENCIES.keys()].sort(
  (a, b) => b.length - a.length
);

export const ownerUnitOf = (filePath) => {
  for (const unitName of SORTED_UNIT_NAMES) {
    if (filePath.startsWith(`${unitName}/`)) return unitName;
  }
  return null;
};

const fileBucketKeyOf = (filePath) => {
  if (!filePath.includes('/')) return '__root__';
  for (const container of CONTAINER_ROOT_FILES_DEPS.keys()) {
    const prefix = `${container}/`;
    if (
      filePath.startsWith(prefix) &&
      !filePath.slice(prefix.length).includes('/')
    ) {
      return `${container}__files`;
    }
  }
  const owner = ownerUnitOf(filePath);
  return owner ? `unit:${owner}` : '__uncached__';
};

export const GLOBAL_CONFIG_FILES = [
  'oxlint.config.ts',
  'tsconfig.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
];

export const GLOBAL_CONFIG_DIRS = [
  'tooling/oxlint',
  'tooling/config',
  'tooling/entrypoints',
  'config',
];

export const GENERATED_SNAPSHOT_DIRS = [
  'packages/platejs/dist',
  'apps/www/.next/types',
  'apps/www/.source',
  'apps/plite/.next/types',
];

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

const expandSubUnits = (containerRel, root, units) => {
  const containerAbs = path.join(root, containerRel);
  const directFiles = [];
  for (const child of readdirSync(containerAbs, { withFileTypes: true })) {
    if (child.name.startsWith('.')) continue;
    if (child.isFile()) {
      if (LINTABLE_FILE_RE.test(child.name)) {
        directFiles.push(`${containerRel}/${child.name}`);
      }
      continue;
    }
    if (!child.isDirectory() || HASH_SKIP_DIRS.has(child.name)) continue;
    units.push([`${containerRel}/${child.name}`]);
  }
  if (directFiles.length > 0) {
    units.push(directFiles.sort((a, b) => a.localeCompare(b)));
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
        const unitRel = `${entry.name}/${child.name}`;
        if (SUB_UNIT_CONTAINERS.has(unitRel)) {
          expandSubUnits(unitRel, root, units);
        } else {
          units.push([unitRel]);
        }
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
          const unitRel = `${target}/${child.name}`;
          if (SUB_UNIT_CONTAINERS.has(unitRel)) {
            expandSubUnits(unitRel, root, dirUnits);
          } else {
            dirUnits.push([unitRel]);
          }
        }
      } else if (SUB_UNIT_CONTAINERS.has(target)) {
        expandSubUnits(target, root, dirUnits);
      } else {
        dirUnits.push([target]);
      }
    } else {
      files.push(target);
    }
  }

  const units = [...dirUnits];
  if (files.length > 0) {
    const buckets = new Map();
    for (const file of files) {
      const bucketKey = fileBucketKeyOf(file);
      const list = buckets.get(bucketKey);
      if (list) list.push(file);
      else buckets.set(bucketKey, [file]);
    }
    for (const bucketFiles of buckets.values()) {
      units.push(bucketFiles.sort((a, b) => a.localeCompare(b)));
    }
  }

  return units.sort(
    (a, b) => weightOf(b) - weightOf(a) || a[0].localeCompare(b[0])
  );
};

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
