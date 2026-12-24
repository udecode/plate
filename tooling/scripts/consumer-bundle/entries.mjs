// Package entrypoint resolution, source tsconfig builder, and git provenance helpers.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const BROWSER_IMPORT_CONDITIONS = ['browser', 'import', 'default'];
const SOURCE_RESOLVE_EXTS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
  '.cjs',
];
const PACKAGE_SOURCE_PATHS = [
  'packages/platejs/src',
  'packages/platejs/package.json',
  'packages/platejs/scripts/build-vnext.mjs',
  'packages/platejs/scripts/build-initializers.mjs',
];
const CONSUMER_SUBPATHS = {
  core: './core',
  outline: './toc',
  react: './react',
  static: './static',
};

export const round1 = (value) => Math.round(value * 10) / 10;

export const sha256Short = (data) =>
  createHash('sha256').update(data).digest('hex').slice(0, 16);

export function detectDirtyPackageSources(root = REPO_ROOT) {
  try {
    const out = execFileSync(
      'git',
      ['status', '--porcelain', '--', ...PACKAGE_SOURCE_PATHS],
      {
        cwd: root,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }
    ).trimEnd();
    if (!out) return [];
    return out
      .split('\n')
      .map((line) => line.slice(3).trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export const readHeadCommit = (root) => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
};

function readJsonIfExists(filePath) {
  return existsSync(filePath)
    ? JSON.parse(readFileSync(filePath, 'utf-8'))
    : null;
}

function resolveConditionTarget(value, conditionOrder) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  for (const key of conditionOrder) {
    if (key in value) {
      const resolved = resolveConditionTarget(value[key], conditionOrder);
      if (resolved) return resolved;
    }
  }
  return null;
}

function resolveExportDistTarget(pkgJson, exportKey) {
  const entry = pkgJson?.exports?.[exportKey];
  const target = resolveConditionTarget(entry, BROWSER_IMPORT_CONDITIONS);
  return typeof target === 'string' && !target.includes('*') ? target : null;
}

function mapPackageTargetToSource(pkgDir, targetRel) {
  if (typeof targetRel !== 'string' || targetRel.includes('*')) return null;
  const normalized = targetRel.replace(/^\.\//u, '');
  if (normalized.startsWith('src/')) {
    const direct = path.resolve(pkgDir, normalized);
    return existsSync(direct) ? direct : null;
  }
  if (!normalized.startsWith('dist/')) return null;
  const stem = `src/${normalized.slice('dist/'.length)}`.replace(
    /\.[cm]?js$/u,
    ''
  );
  for (const ext of SOURCE_RESOLVE_EXTS) {
    const candidate = path.resolve(pkgDir, `${stem}${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function plateConsumerDistEntries(root) {
  const pkgDir = path.join(root, 'packages/platejs');
  const pkgJson = readJsonIfExists(path.join(pkgDir, 'package.json'));
  if (pkgJson?.exports && typeof pkgJson.exports === 'object') {
    return Object.fromEntries(
      Object.entries(CONSUMER_SUBPATHS).map(([key, exportKey]) => {
        const target = resolveExportDistTarget(pkgJson, exportKey);
        return [key, target ? path.resolve(pkgDir, target) : null];
      })
    );
  }
  const dist = path.join(pkgDir, 'dist');
  return {
    core: path.join(dist, 'core/index.js'),
    outline: path.join(dist, 'toc/index.js'),
    react: path.join(dist, 'react/index.js'),
    static: path.join(dist, 'static/index.js'),
  };
}

export function plateConsumerSourceEntries(root) {
  const pkgDir = path.join(root, 'packages/platejs');
  const src = path.join(pkgDir, 'src');
  const pkgJson = readJsonIfExists(path.join(pkgDir, 'package.json'));
  const sourceMap = readJsonIfExists(
    path.join(pkgDir, 'scripts/subpath-source-map.json')
  );
  if (pkgJson?.exports && typeof pkgJson.exports === 'object') {
    return Object.fromEntries(
      Object.entries(CONSUMER_SUBPATHS).map(([key, exportKey]) => {
        const target = resolveExportDistTarget(pkgJson, exportKey);
        if (!target) return [key, null];
        if (sourceMap) {
          const rel = sourceMap[exportKey];
          return [key, typeof rel === 'string' ? path.join(src, rel) : null];
        }
        return [key, mapPackageTargetToSource(pkgDir, target)];
      })
    );
  }
  const reactSource = path.join(src, 'subpaths/react/index.ts');
  return {
    core: path.join(src, 'core/index.ts'),
    outline: path.join(src, 'features/toc/index.ts'),
    react: existsSync(reactSource)
      ? reactSource
      : path.join(src, 'react/index.tsx'),
    static: path.join(src, 'static/index.ts'),
  };
}

export function buildSourceTsconfig(resolvedRoot) {
  const plateTsPath = path.join(resolvedRoot, 'packages/platejs/tsconfig.json');
  const paths = {};
  if (existsSync(plateTsPath)) {
    const plateTs = JSON.parse(readFileSync(plateTsPath, 'utf-8'));
    for (const [key, values] of Object.entries(
      plateTs.compilerOptions?.paths ?? {}
    )) {
      if (!Array.isArray(values)) continue;
      paths[key] = values.map((entry) =>
        path.resolve(resolvedRoot, 'packages/platejs', entry)
      );
    }
  }
  // Override tsconfig paths for conditional package #imports (e.g. #html-parser)
  // with their browser-condition source files so --from-source matches --target=browser dist.
  const pkgDir = path.join(resolvedRoot, 'packages/platejs');
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  if (existsSync(pkgJsonPath)) {
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf-8'));
    for (const [subpath, target] of Object.entries(pkgJson.imports ?? {})) {
      if (!subpath.startsWith('#') || subpath.includes('*')) continue;
      const browserTarget = resolveConditionTarget(
        target,
        BROWSER_IMPORT_CONDITIONS
      );
      const sourceTarget = mapPackageTargetToSource(pkgDir, browserTarget);
      if (sourceTarget) {
        paths[subpath] = [sourceTarget];
      }
    }
  }
  return {
    compilerOptions: {
      jsx: 'react-jsx',
      moduleResolution: 'bundler',
      paths,
    },
  };
}
