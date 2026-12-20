#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveEsbuildStrict } from '../../../tooling/scripts/vnext-esbuild.mjs';
import { buildEsm } from './build-esm.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLATE_PKG_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(PLATE_PKG_DIR, '../..');
const PLATE_SRC_DIR = resolve(PLATE_PKG_DIR, 'src');
const PLATE_DIST_DIR = resolve(PLATE_PKG_DIR, 'dist');
const DTS_CONFIG_DIR = resolve(REPO_ROOT, '.tmp/platejs-dts-config');

export const SUBPATH_SOURCE_MAP = JSON.parse(
  readFileSync(resolve(__dirname, 'subpath-source-map.json'), 'utf-8')
);

const livePkg = JSON.parse(
  readFileSync(resolve(PLATE_PKG_DIR, 'package.json'), 'utf-8')
);

export function subpathEntryName(exportKey) {
  const target = livePkg.exports[exportKey]?.import;
  if (!target?.startsWith('./dist/') || !target.endsWith('.js')) {
    throw new Error(`Invalid entry target for ${exportKey}: ${target}`);
  }
  return target.slice('./dist/'.length, -'.js'.length);
}

export const PLATFORM_SOURCE_MAP = {
  'dnd/browser-platform': 'features/dnd/dnd-pointer.ts',
  'dnd/platform': 'features/dnd/platform.ts',
  'html/browser-platform': 'html/browser-platform.ts',
  'html/htmlAstBackend.internal': 'html/htmlAstBackend.internal.ts',
  'html/htmlBrowserBackend.internal': 'html/htmlBrowserBackend.internal.ts',
  'html/platform': 'html/platform.ts',
  'react/browser-markup': 'react/browser-markup.ts',
  'react/server-markup': 'react/server-markup.ts',
};

export function distSwapPaths(pkgDir = PLATE_PKG_DIR, pid = process.pid) {
  // Stage and retire dist under git-ignored .turbo on the same filesystem so
  // concurrent git snapshots in check-cache never see disappearing swap dirs.
  const swapRoot = resolve(pkgDir, '.turbo');
  return {
    oldDir: resolve(swapRoot, `dist-old-${pid}`),
    stageDir: resolve(swapRoot, `dist-build-${pid}`),
  };
}

export function swapDistDirectory({ distDir, oldDir, stageDir }) {
  mkdirSync(dirname(oldDir), { recursive: true });
  rmSync(oldDir, { force: true, recursive: true });

  let movedOld = false;
  try {
    if (existsSync(distDir)) {
      renameSync(distDir, oldDir);
      movedOld = true;
    }
    renameSync(stageDir, distDir);
  } catch (error) {
    if (movedOld && !existsSync(distDir) && existsSync(oldDir)) {
      renameSync(oldDir, distDir);
    }
    throw error;
  } finally {
    rmSync(oldDir, { force: true, recursive: true });
  }
}

async function buildLiveVnext() {
  const entryPoints = Object.fromEntries(
    Object.entries(PLATFORM_SOURCE_MAP).map(([name, file]) => [
      name,
      resolve(PLATE_SRC_DIR, file),
    ])
  );
  for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
    const abs = resolve(PLATE_SRC_DIR, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing source file for ${key}: ${abs}`);
    }
    entryPoints[subpathEntryName(key)] = abs;
  }

  const esbuild = resolveEsbuildStrict(REPO_ROOT);
  if (!esbuild) {
    throw new Error('Could not resolve esbuild for platejs build');
  }

  const { oldDir: OLD_DIST_DIR, stageDir: STAGE_DIST_DIR } = distSwapPaths();
  rmSync(STAGE_DIST_DIR, { force: true, recursive: true });
  mkdirSync(STAGE_DIST_DIR, { recursive: true });

  try {
    const headless = [
      './static',
      './html/server',
      './sync/server',
      './workspace/server',
      './workspace/query',
      './markdown',
      './template',
      './authored',
      './workspace',
      './core',
      './docx',
      '.',
      './history',
      './toc',
      './find',
      './sync',
      './diagnostics',
    ];
    const modules = await buildEsm(
      esbuild,
      PLATE_SRC_DIR,
      STAGE_DIST_DIR,
      entryPoints,
      livePkg,
      headless.map(subpathEntryName)
    );

    // Emit real .d.ts files into STAGE_DIST_DIR/types directly from packages/platejs/src
    mkdirSync(DTS_CONFIG_DIR, { recursive: true });
    const dtsConfigPath = resolve(
      DTS_CONFIG_DIR,
      `tsconfig.dts-${process.pid}.json`
    );
    const dtsTsconfig = {
      compilerOptions: {
        declaration: true,
        declarationMap: false,
        emitDeclarationOnly: true,
        esModuleInterop: true,
        isolatedModules: false,
        jsx: 'react-jsx',
        lib: ['ESNext', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'bundler',
        noEmit: false,
        outDir: resolve(STAGE_DIST_DIR, 'types'),
        rootDir: PLATE_SRC_DIR,
        skipLibCheck: true,
        strict: true,
        target: 'ES2022',
        types: ['node'],
      },
      exclude: [
        `${PLATE_SRC_DIR}/**/*.spec.ts`,
        `${PLATE_SRC_DIR}/**/*.spec.tsx`,
        `${PLATE_SRC_DIR}/**/*.test.ts`,
        `${PLATE_SRC_DIR}/**/*.test.tsx`,
        `${PLATE_SRC_DIR}/**/*-contract.ts`,
        `${PLATE_SRC_DIR}/**/*-contract.tsx`,
        `${PLATE_SRC_DIR}/**/__tests__/**`,
      ],
      include: [`${PLATE_SRC_DIR}/**/*`],
    };
    writeFileSync(dtsConfigPath, `${JSON.stringify(dtsTsconfig, null, 2)}\n`);

    const tscBin = resolve(REPO_ROOT, 'node_modules/.bin/tsc');
    const dtsRes = spawnSync(tscBin, ['-p', dtsConfigPath], {
      cwd: PLATE_PKG_DIR,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 180_000,
    });
    rmSync(dtsConfigPath, { force: true });
    if (dtsRes.status !== 0) {
      throw new Error(
        `platejs .d.ts build failed (exit ${dtsRes.status}):\n${(dtsRes.stdout + dtsRes.stderr).slice(0, 4000)}`
      );
    }

    for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
      const entryName = subpathEntryName(key);
      const entryDtsPath = resolve(STAGE_DIST_DIR, `${entryName}.d.ts`);
      const targetDtsAbs = resolve(
        STAGE_DIST_DIR,
        'types',
        rel.replace(/\.(ts|tsx)$/u, '.d.ts')
      );
      if (!existsSync(targetDtsAbs)) {
        throw new Error(`Missing emitted .d.ts for ${key}: ${targetDtsAbs}`);
      }
      let relSpec = relative(dirname(entryDtsPath), targetDtsAbs)
        .replaceAll('\\', '/')
        .replace(/\.d\.ts$/u, '.js');
      if (!relSpec.startsWith('.')) relSpec = `./${relSpec}`;
      mkdirSync(dirname(entryDtsPath), { recursive: true });
      writeFileSync(entryDtsPath, `export * from '${relSpec}';\n`, 'utf-8');
    }

    const fixRes = spawnSync(
      process.execPath,
      [
        resolve(REPO_ROOT, 'tooling/scripts/fix-declaration-specifiers.mjs'),
        STAGE_DIST_DIR,
      ],
      { cwd: PLATE_PKG_DIR, encoding: 'utf-8' }
    );
    if (fixRes.status !== 0) {
      throw new Error(
        `fix-declaration-specifiers failed:\n${fixRes.stdout}\n${fixRes.stderr}`
      );
    }

    const rgPlite = spawnSync(
      'rg',
      [
        '-l',
        '--no-ignore',
        'from [\'"]plitejs(/|[\'"])|require\\([\'"]plitejs(/|[\'"])',
        STAGE_DIST_DIR,
      ],
      { cwd: REPO_ROOT, encoding: 'utf-8' }
    );
    if (rgPlite.status === 0 && rgPlite.stdout.trim()) {
      throw new Error(
        `packages/platejs/dist leaked plitejs imports:\n${rgPlite.stdout.trim()}`
      );
    }

    swapDistDirectory({
      distDir: PLATE_DIST_DIR,
      oldDir: OLD_DIST_DIR,
      stageDir: STAGE_DIST_DIR,
    });

    console.log(
      `[platejs] Built unified dist directly from src/: ${Object.keys(SUBPATH_SOURCE_MAP).length} subpaths, ${modules} ESM modules, 0 plitejs imports, ${headless.length} headless subpaths 0-React verified.`
    );
  } finally {
    rmSync(STAGE_DIST_DIR, { force: true, recursive: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  buildLiveVnext().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
