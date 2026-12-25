#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript5';

import { checkInitializers } from './build-initializers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLATE_PKG_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(PLATE_PKG_DIR, '../..');
const PLATE_SRC_DIR = resolve(PLATE_PKG_DIR, 'src');
const PLATE_DIST_DIR = resolve(PLATE_PKG_DIR, 'dist');

// These implementations ship with Plate. None is a consumer dependency.
const VENDOR_PACKAGES = new Set([
  'diff-match-patch-ts',
  'remark-gfm',
  'remark-math',
]);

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

function specifier(from, to) {
  const rel = relative(dirname(from), to).replaceAll('\\', '/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function moduleReferences(file) {
  const references = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) references.push(node.moduleSpecifier);
      return;
    }
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (!ts.isStringLiteralLike(node.arguments[0])) {
          throw new Error(`Nonliteral dynamic import in ${file.fileName}`);
        }
        references.push(node.arguments[0]);
      } else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require'
      ) {
        throw new Error(`Unexpected require in ${file.fileName}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return references;
}

function buildLiveVnext() {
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

  const bunBin = resolve(REPO_ROOT, 'node_modules/.bin/bun');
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
      './lens',
      './non-printing',
      './toc',
      './find',
      './sync',
      './diagnostics',
    ].map(subpathEntryName);

    const external = new Set([
      ...Object.keys(livePkg.dependencies),
      ...Object.keys(livePkg.peerDependencies),
      ...Object.keys(livePkg.optionalDependencies ?? {}),
    ]);

    const allSrc = globSync('**/*.{ts,tsx}', { cwd: PLATE_SRC_DIR })
      .filter(
        (name) =>
          !/(?:\.d|\.spec|\.test|-contract)\.tsx?$|__tests__\//u.test(name)
      )
      .map((name) => resolve(PLATE_SRC_DIR, name));

    const esmDir = resolve(STAGE_DIST_DIR, 'esm');
    const buildRes = spawnSync(
      bunBin,
      [
        'build',
        '--no-bundle',
        '--dts',
        '--minify-syntax',
        '--emit-dce-annotations',
        '--target=browser',
        '--format=esm',
        '--root',
        PLATE_SRC_DIR,
        '--outdir',
        esmDir,
        ...allSrc,
      ],
      {
        cwd: PLATE_PKG_DIR,
        encoding: 'utf-8',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 180_000,
      }
    );
    if (buildRes.status !== 0) {
      throw new Error(
        `platejs bun build failed (exit ${buildRes.status}):\n${(buildRes.stdout + buildRes.stderr).slice(0, 4000)}`
      );
    }

    for (const aotFile of globSync('**/*.aot.ts', { cwd: esmDir })) {
      rmSync(resolve(esmDir, aotFile), { force: true });
    }

    const jsFiles = new Set(
      globSync('**/*.js', { cwd: esmDir }).map((name) => resolve(esmDir, name))
    );
    const roots = new Map();
    for (const [name, source] of Object.entries(entryPoints)) {
      const target = resolve(
        esmDir,
        relative(PLATE_SRC_DIR, source).replace(/\.tsx?$/u, '.js')
      );
      const wrapper = resolve(STAGE_DIST_DIR, `${name}.js`);
      if (!jsFiles.has(target)) {
        throw new Error(`Missing implementation for ${name}`);
      }
      const content = readFileSync(target, 'utf-8');
      const directive =
        content.startsWith('"use client";') ||
        content.startsWith("'use client';")
          ? '"use client";\n'
          : '';
      mkdirSync(dirname(wrapper), { recursive: true });
      writeFileSync(
        wrapper,
        `${directive}export * from '${specifier(wrapper, target)}';\n`
      );
      roots.set(wrapper, target);
    }

    for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
      const entryName = subpathEntryName(key);
      const entryDtsPath = resolve(STAGE_DIST_DIR, `${entryName}.d.ts`);
      const targetDtsAbs = resolve(
        esmDir,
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

    const graph = new Map();
    const pending = new Set(roots.values());
    const vendors = new Set();
    for (const filePath of pending) {
      const rawCode = readFileSync(filePath, 'utf-8');
      // Bun's unbundled enum emit uses a two-statement top-level call; rewrite
      // it to the standard pure IIFE expression so bundlers can tree-shake it.
      const code = rawCode.replace(
        /^export var (\w+);\n\(\(\1\) => \{([\s\S]*?)\n\}\)\(\1 \|\|= \{\}\);/gmu,
        (_, name, body) =>
          `export var ${name} = /*#__PURE__*/ ((${name}) => {${body}\n  return ${name};\n})(${name} || {});`
      );
      const file = ts.createSourceFile(
        relative(esmDir, filePath),
        code,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS
      );
      const edits = checkInitializers(file);
      const edges = [];
      graph.set(filePath, edges);
      for (const ref of moduleReferences(file)) {
        const name = ref.text;
        const fail = () => {
          throw new Error(
            `Unresolved or forbidden import "${name}" in ${file.fileName}`
          );
        };
        let replacement;
        if (/\.(?:css|eot|otf|svg|ttf|woff2?)$/u.test(name)) fail();
        if (name.startsWith('.')) {
          const base = resolve(
            dirname(filePath),
            name.replace(/\.tsx?$/u, '.js')
          );
          const target = [base, `${base}.js`, resolve(base, 'index.js')].find(
            (candidate) => jsFiles.has(candidate)
          );
          if (!target) fail();
          pending.add(target);
          edges.push(target);
          replacement = specifier(filePath, target);
        } else if (name.startsWith('#')) {
          replacement = name.replace(/-source$/u, '');
          const conditions = livePkg.imports[replacement];
          if (!conditions) fail();
          for (const [condition, dest] of Object.entries(conditions)) {
            if (condition === 'types') continue;
            const target = roots.get(
              resolve(STAGE_DIST_DIR, dest.replace(/^\.\/dist\//u, ''))
            );
            if (!target) fail();
            edges.push(target);
          }
        } else if (VENDOR_PACKAGES.has(name)) {
          const target = resolve(STAGE_DIST_DIR, 'vendor', `${name}.js`);
          vendors.add(name);
          edges.push(target);
          replacement = specifier(filePath, target);
        } else {
          const dep = name
            .split('/')
            .slice(0, name.startsWith('@') ? 2 : 1)
            .join('/');
          if (
            dep === 'plitejs' ||
            (!name.startsWith('node:') && !external.has(dep))
          ) {
            fail();
          }
          edges.push(name);
        }
        if (replacement && replacement !== name) {
          edits.push({
            start: ref.getStart(),
            end: ref.end,
            text: JSON.stringify(replacement),
          });
        }
      }
      if (edits.length > 0 || code !== rawCode) {
        let offset = 0;
        let output = '';
        for (const { start, end, text } of edits.sort(
          (a, b) => a.start - b.start
        )) {
          output += code.slice(offset, start) + text;
          offset = end;
        }
        writeFileSync(filePath, output + code.slice(offset));
      }
    }

    if (vendors.size > 0) {
      const requireFromPkg = createRequire(
        resolve(PLATE_PKG_DIR, 'package.json')
      );
      const vendorShimDir = resolve(STAGE_DIST_DIR, '.vendor-shims');
      const vendorDir = resolve(STAGE_DIST_DIR, 'vendor');
      const vendorMetaPath = resolve(STAGE_DIST_DIR, '.vendor-meta.json');
      mkdirSync(vendorShimDir, { recursive: true });
      const vendorEntries = [];
      for (const vendorName of vendors) {
        const resolved = requireFromPkg.resolve(vendorName);
        const modSrc = readFileSync(resolved, 'utf-8');
        const hasDefault =
          /export\s+(?:default\b|\{[^}]*\bdefault\b)|module\.exports|exports\.default/u.test(
            modSrc
          );
        const shim = resolve(vendorShimDir, `${vendorName}.ts`);
        writeFileSync(
          shim,
          hasDefault
            ? `export { default } from ${JSON.stringify(vendorName)};\nexport * from ${JSON.stringify(vendorName)};\n`
            : `export * from ${JSON.stringify(vendorName)};\n`
        );
        vendorEntries.push(shim);
      }

      const externalArgs = ['node:*', ...external].flatMap((dep) => [
        '--external',
        dep,
      ]);
      const vendorRes = spawnSync(
        bunBin,
        [
          'build',
          '--splitting',
          '--minify-syntax',
          '--emit-dce-annotations',
          '--format=esm',
          '--target=browser',
          '--root',
          vendorShimDir,
          '--outdir',
          vendorDir,
          `--metafile=${vendorMetaPath}`,
          ...externalArgs,
          ...vendorEntries,
        ],
        {
          cwd: PLATE_PKG_DIR,
          encoding: 'utf-8',
          maxBuffer: 32 * 1024 * 1024,
        }
      );
      rmSync(vendorShimDir, { force: true, recursive: true });
      if (vendorRes.status !== 0) {
        rmSync(vendorMetaPath, { force: true });
        throw new Error(
          `platejs vendor bun build failed (exit ${vendorRes.status}):\n${(vendorRes.stdout + vendorRes.stderr).slice(0, 4000)}`
        );
      }

      const metafile = JSON.parse(readFileSync(vendorMetaPath, 'utf-8'));
      rmSync(vendorMetaPath, { force: true });
      for (const [outKey, meta] of Object.entries(metafile.outputs ?? {})) {
        const fromVendor = resolve(vendorDir, outKey);
        const keyAbs = existsSync(fromVendor)
          ? fromVendor
          : resolve(PLATE_PKG_DIR, outKey);
        graph.set(
          keyAbs,
          (meta.imports ?? []).map((entry) => {
            if (entry.external) return entry.path;
            const depFromVendor = resolve(vendorDir, entry.path);
            return existsSync(depFromVendor)
              ? depFromVendor
              : resolve(dirname(keyAbs), entry.path);
          })
        );
      }
    }

    for (const name of headless) {
      const root = roots.get(resolve(STAGE_DIST_DIR, `${name}.js`));
      if (!root) throw new Error(`Missing headless entry ${name}`);
      const visited = new Set([root]);
      for (const filePath of visited) {
        if (!graph.has(filePath)) {
          throw new Error(`Missing emitted module ${filePath}`);
        }
        for (const dep of graph.get(filePath)) {
          if (/^react(?:$|\/|-)/u.test(dep)) {
            throw new Error(
              `Built ${name} transitively imports React in ${relative(STAGE_DIST_DIR, filePath)}`
            );
          }
          if (dep.startsWith(STAGE_DIST_DIR)) visited.add(dep);
        }
      }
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
      `[platejs] Built unified dist directly from src/: ${Object.keys(SUBPATH_SOURCE_MAP).length} subpaths, ${pending.size} ESM modules, 0 plitejs imports, ${headless.length} headless subpaths 0-React verified.`
    );
  } finally {
    rmSync(STAGE_DIST_DIR, { force: true, recursive: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    buildLiveVnext();
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
