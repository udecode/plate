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

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLATE_PKG_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(PLATE_PKG_DIR, '../..');
const PLATE_SRC_DIR = resolve(PLATE_PKG_DIR, 'src');
const PLATE_DIST_DIR = resolve(PLATE_PKG_DIR, 'dist');
const DTS_CONFIG_DIR = resolve(REPO_ROOT, '.tmp/platejs-dts-config');

export const SUBPATH_SOURCE_MAP = JSON.parse(
  readFileSync(resolve(__dirname, 'subpath-source-map.json'), 'utf-8')
);

export function subpathEntryName(exportKey) {
  if (exportKey === '.') return 'index';
  if (exportKey === './react/virtualized') return 'react/virtualized';
  return `${exportKey.slice(2)}/index`;
}

export const PLATFORM_SOURCE_MAP = {
  'dom/html-platform': 'dom/html-platform.ts',
  'html/htmlAstBackend.internal': 'html/htmlAstBackend.internal.ts',
  'html/htmlBrowserBackend.internal': 'html/htmlBrowserBackend.internal.ts',
  'html/platform': 'html/platform.ts',
};

// Separate entry points keep shell helpers out of the editor's shared chunks.
const shellModules = [
  'subpaths/react/shortcuts',
  'subpaths/root/document-envelope.internal',
  'subpaths/workspace/document-store',
  'subpaths/workspace/home-hub',
  'subpaths/workspace/panel-layout',
  'subpaths/workspace/react/default-template',
  'subpaths/workspace/react/panel-layout',
  'subpaths/workspace/react/sidebar-tree',
  'subpaths/workspace/session-mode',
  'subpaths/workspace/sidebar-tree',
];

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
  for (const name of shellModules) {
    entryPoints[name] = resolve(PLATE_SRC_DIR, `${name}.ts`);
  }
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

  const livePkg = JSON.parse(
    readFileSync(resolve(PLATE_PKG_DIR, 'package.json'), 'utf-8')
  );
  const externalPkgs = new Set([
    'katex',
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    ...Object.keys(livePkg.dependencies ?? {}),
    ...Object.keys(livePkg.peerDependencies ?? {}),
    ...Object.keys(livePkg.optionalDependencies ?? {}),
  ]);

  const { oldDir: OLD_DIST_DIR, stageDir: STAGE_DIST_DIR } = distSwapPaths(
    PLATE_PKG_DIR,
    process.pid
  );
  rmSync(STAGE_DIST_DIR, { force: true, recursive: true });
  mkdirSync(STAGE_DIST_DIR, { recursive: true });

  try {
    await esbuild.build({
      // Let the consumer select the HTML host when bundling the published package.
      alias: {
        '#html-backend-source': '#html-backend',
        '#html-platform-source': '#html-platform',
      },
      bundle: true,
      chunkNames: 'chunks/[name]-[hash]',
      entryPoints,
      external: ['#html-backend', '#html-platform', 'node:*', ...externalPkgs],
      format: 'esm',
      jsx: 'automatic',
      loader: {
        '.css': 'empty',
        '.eot': 'empty',
        '.otf': 'empty',
        '.svg': 'empty',
        '.ttf': 'empty',
        '.woff': 'empty',
        '.woff2': 'empty',
      },
      logLevel: 'error',
      mainFields: ['module', 'main'],
      outdir: STAGE_DIST_DIR,
      platform: 'neutral',
      plugins: [
        {
          name: 'forbid-plitejs',
          setup(build) {
            build.onResolve({ filter: /^plitejs(?:\/|$)/ }, (args) => ({
              errors: [
                {
                  text: `Forbidden plitejs import "${args.path}" from ${args.importer}`,
                },
              ],
            }));
          },
        },
      ],
      splitting: true,
      target: 'es2022',
    });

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

    const REACT_FREE_SUBPATHS = [
      './static',
      './html/server',
      './sync/server',
      './sync/cloudflare',
      './sync/postgres',
      './sync/mesh',
      './workspace/server',
      './workspace/query',
      './docx/export',
      './docx/import',
      './markdown',
      './template',
      './lens',
      './authored',
      './workspace',
      './core',
    ];
    for (const subpathKey of REACT_FREE_SUBPATHS) {
      const visited = new Set();
      const walk = (filePath) => {
        const abs = resolve(filePath);
        if (visited.has(abs) || !existsSync(abs)) return;
        visited.add(abs);
        const code = readFileSync(abs, 'utf-8');
        if (
          /from\s+['"]react(?:\/|['"-])|require\(['"]react(?:\/|['"-])/u.test(
            code
          )
        ) {
          throw new Error(
            `Built ${subpathKey} transitively imports React in ${relative(STAGE_DIST_DIR, abs)}`
          );
        }
        for (const m of code.matchAll(
          /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gu
        )) {
          walk(resolve(dirname(abs), m[1]));
        }
      };
      walk(resolve(STAGE_DIST_DIR, `${subpathEntryName(subpathKey)}.js`));
    }

    swapDistDirectory({
      distDir: PLATE_DIST_DIR,
      oldDir: OLD_DIST_DIR,
      stageDir: STAGE_DIST_DIR,
    });

    console.log(
      `[platejs] Built unified dist directly from src/: ${Object.keys(SUBPATH_SOURCE_MAP).length} subpaths, 0 plitejs imports, ${REACT_FREE_SUBPATHS.length} headless subpaths 0-React verified.`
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
