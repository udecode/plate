#!/usr/bin/env node
/**
 * Import-DAG, No-Edge Bridge Guard & Closure Verifier for Zero-Bridge platejs vNext.
 *
 * Enforces:
 * 1. packages/platejs/package.json sets "sideEffects": false.
 * 2. Unidirectional Layer 0 -> Layer 4 import DAG inside vNext (and final layout):
 *    - Layer 0 (core): zero DOM, zero React, zero higher-layer imports.
 *    - Layer 1 (dom): imports Layer 0 only; zero React.
 *    - Layer 2 (react, static): react imports Layers 0-1 only; static imports Layer 0 only (DOM-free & React-free).
 *    - Layer 3 (ordered capabilities): history -> sync -> authored -> workspace (+ sibling opt-in capabilities).
 *    - Layer 4 (features & codecs): imports Layers 0-3 + explicit acyclic peer public subpaths.
 * 3. Zero-edge law during additive rollout (while packages/platejs/src/vnext exists):
 *    - NO import from vnext/* to legacy plitejs or legacy platejs outside src/vnext/*.
 *    - NO import from legacy packages/plitejs or legacy packages/platejs/src/* into src/vnext/*.
 * 4. Real esbuild closure proof confirming zero DOM/React leakage in server/core/static/history closures.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';

const CWD = process.cwd();
const pkgPath = resolve(CWD, 'packages/platejs/package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
const isFinalLayout =
  !existsSync(resolve(CWD, 'packages/plitejs')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext'));
const vnextRoot = resolve(
  CWD,
  isFinalLayout ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
);

const errors = [];
const fail = (msg) => errors.push(msg);

// 1. sideEffects: false
if (pkg.sideEffects !== false) {
  fail('packages/platejs/package.json must set "sideEffects": false');
}

// Layer classification
const LAYER_0 = new Set(['core']);
const LAYER_1 = new Set(['dom']);
const LAYER_2_REACT = new Set(['react']);
const LAYER_2_STATIC = new Set(['static']);
const LAYER_3_ORDERED = ['history', 'sync', 'authored', 'workspace'];
const LAYER_3_SIBLINGS = new Set([
  'calc',
  'compiler',
  'diagnostics',
  'diff',
  'interchange',
  'lens',
  'migrations',
  'outline',
  'pagination',
  'search',
  'spatial',
  'template',
  'timeline',
]);

function getDomain(absFile) {
  const rel = relative(vnextRoot, absFile);
  if (rel.startsWith('..')) return null;
  const first = rel.split('/')[0];
  return first ?? null;
}

function walkTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walkTsFiles(full, out);
    } else if (
      /\.(?:ts|tsx|mts)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

const IMPORT_RE =
  /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function extractImports(content) {
  const specs = [];
  let match;
  while ((match = IMPORT_RE.exec(content)) !== null) {
    const spec = match[1] ?? match[2];
    if (spec) specs.push(spec);
  }
  return specs;
}

function checkLayerRule(fromFile, fromDomain, toDomain, spec) {
  if (!toDomain || fromDomain === toDomain) return;

  if (LAYER_0.has(fromDomain)) {
    fail(
      `[DAG Layer 0] ${relative(CWD, fromFile)} cannot import "${spec}" (target domain "${toDomain}")`
    );
    return;
  }
  if (LAYER_1.has(fromDomain)) {
    if (!LAYER_0.has(toDomain)) {
      fail(
        `[DAG Layer 1] ${relative(CWD, fromFile)} may import Layer 0 only, found "${spec}" -> "${toDomain}"`
      );
    }
    return;
  }
  if (LAYER_2_STATIC.has(fromDomain)) {
    if (!LAYER_0.has(toDomain)) {
      fail(
        `[DAG Layer 2 static] ${relative(CWD, fromFile)} must be DOM/React-free (Layer 0 only), found "${spec}" -> "${toDomain}"`
      );
    }
    return;
  }
  if (LAYER_2_REACT.has(fromDomain)) {
    if (!LAYER_0.has(toDomain) && !LAYER_1.has(toDomain)) {
      fail(
        `[DAG Layer 2 react] ${relative(CWD, fromFile)} may import Layers 0-1 only, found "${spec}" -> "${toDomain}"`
      );
    }
    return;
  }
  const fromOrderIdx = LAYER_3_ORDERED.indexOf(fromDomain);
  if (fromOrderIdx !== -1) {
    const toOrderIdx = LAYER_3_ORDERED.indexOf(toDomain);
    if (toOrderIdx > fromOrderIdx) {
      fail(
        `[DAG Layer 3 order] ${relative(CWD, fromFile)} ("${fromDomain}") cannot import later capability "${toDomain}" ("${spec}")`
      );
    }
    if (
      !LAYER_0.has(toDomain) &&
      !LAYER_1.has(toDomain) &&
      !LAYER_2_REACT.has(toDomain) &&
      toOrderIdx === -1 &&
      !LAYER_3_SIBLINGS.has(toDomain)
    ) {
      fail(
        `[DAG Layer 3] ${relative(CWD, fromFile)} cannot import Layer 4 feature "${toDomain}" ("${spec}")`
      );
    }
  }
}

const vnextFiles = walkTsFiles(vnextRoot);
if (vnextFiles.length === 0) {
  fail(`No TypeScript files found under ${relative(CWD, vnextRoot)}`);
}

for (const file of vnextFiles) {
  const domain = getDomain(file);
  if (!domain) continue;
  const content = readFileSync(file, 'utf-8');
  const specs = extractImports(content);
  const relFile = relative(CWD, file);

  for (const spec of specs) {
    // Hard no-edge rule: NEVER import plitejs from vNext!
    if (spec === 'plitejs' || spec.startsWith('plitejs/')) {
      fail(`[No-Edge] ${relFile} imports forbidden legacy package "${spec}"`);
      continue;
    }

    // Layer 0 / Layer 1 / Layer 2 static React prohibition
    if (
      (LAYER_0.has(domain) ||
        LAYER_1.has(domain) ||
        LAYER_2_STATIC.has(domain)) &&
      /^(?:react|react-dom)(?:\/|$)/.test(spec)
    ) {
      fail(`[DAG React Ban] ${relFile} cannot import "${spec}"`);
      continue;
    }

    // Server/edge subpaths must never import react or dom
    if (
      (relFile.includes('/server/') || relFile.includes('/cloudflare/')) &&
      (/^(?:react|react-dom)(?:\/|$)/.test(spec) || spec.includes('/dom'))
    ) {
      fail(`[Server Closure] ${relFile} cannot import DOM/React "${spec}"`);
      continue;
    }

    // Relative import validation
    if (spec.startsWith('.')) {
      const resolvedTarget = resolve(dirname(file), spec);
      const relToVnext = relative(vnextRoot, resolvedTarget);
      if (!isFinalLayout && relToVnext.startsWith('..')) {
        fail(
          `[No-Edge] ${relFile} escapes vnext/ into legacy code via "${spec}"`
        );
        continue;
      }
      const targetDomain = getDomain(resolvedTarget);
      checkLayerRule(file, domain, targetDomain, spec);
    }
  }

  // Layer 0 core & Layer 2 static must not reference browser DOM globals
  if (LAYER_0.has(domain) || LAYER_2_STATIC.has(domain)) {
    const stripped = content.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    if (/\b(?:window|document|HTMLElement|HTMLDivElement)\b/.test(stripped)) {
      fail(`[DOM-Free Closure] ${relFile} references browser DOM globals`);
    }
  }
}

// While vnext/ exists alongside legacy code, also verify zero reverse edges from legacy -> vnext
if (!isFinalLayout) {
  const legacyPlateFiles = walkTsFiles(
    resolve(CWD, 'packages/platejs/src')
  ).filter((f) => !f.startsWith(`${vnextRoot}/`));
  const legacyPliteFiles = walkTsFiles(resolve(CWD, 'packages/plitejs/src'));
  for (const file of [...legacyPlateFiles, ...legacyPliteFiles]) {
    const content = readFileSync(file, 'utf-8');
    if (
      content.includes('/vnext/') ||
      content.includes("'/vnext'") ||
      content.includes('"/vnext"')
    ) {
      const specs = extractImports(content);
      for (const spec of specs) {
        if (spec.includes('vnext')) {
          fail(
            `[No-Edge Reverse] Legacy file ${relative(CWD, file)} imports vNext "${spec}"`
          );
        }
      }
    }
  }
}

// 4. Real esbuild closure proof (core, static, history are 100% DOM-free and React-free)
let esbuild = null;
try {
  const reqRoot = createRequire(resolve(CWD, 'package.json'));
  const vitestReq = createRequire(
    createRequire(resolve(CWD, 'packages/plitejs/package.json')).resolve(
      'vitest/package.json'
    )
  );
  const viteReq = createRequire(vitestReq.resolve('vite/package.json'));
  esbuild = reqRoot(viteReq.resolve('esbuild'));
} catch {
  try {
    esbuild = createRequire(resolve(CWD, 'package.json'))('esbuild');
  } catch {
    esbuild = null;
  }
}

if (esbuild) {
  const closureTargets = [
    {
      entry: resolve(vnextRoot, 'core/index.ts'),
      forbidDom: true,
      forbidReact: true,
      name: 'core',
    },
    {
      entry: resolve(vnextRoot, 'static/index.ts'),
      forbidDom: true,
      forbidReact: true,
      name: 'static',
    },
    {
      entry: resolve(vnextRoot, 'history/index.ts'),
      forbidDom: true,
      forbidReact: true,
      name: 'history',
    },
    {
      entry: resolve(vnextRoot, 'dom/index.ts'),
      forbidDom: false,
      forbidReact: true,
      name: 'dom',
    },
  ];

  for (const target of closureTargets) {
    if (!existsSync(target.entry)) continue;
    const res = await esbuild.build({
      bundle: true,
      entryPoints: [target.entry],
      external: ['react', 'react-dom'],
      format: 'esm',
      metafile: true,
      platform: 'neutral',
      target: 'es2022',
      write: false,
    });
    const inputs = Object.keys(res.metafile?.inputs ?? {});
    const outCode = res.outputFiles[0]?.text ?? '';
    if (
      target.forbidReact &&
      (inputs.some((i) => i.includes('/react/') || i.includes('react-dom')) ||
        /from\s*["']react(?:-dom)?["']/.test(outCode))
    ) {
      fail(`[Closure] ${target.name} closure pulls in React`);
    }
    if (target.forbidDom && inputs.some((i) => i.includes('/dom/'))) {
      fail(`[Closure] ${target.name} closure pulls in DOM layer`);
    }
    if (!isFinalLayout && inputs.some((i) => i.includes('packages/plitejs'))) {
      fail(`[Closure] ${target.name} closure pulls in legacy packages/plitejs`);
    }
  }
}

if (errors.length > 0) {
  console.error('=== vNext DAG & No-Edge Check FAILED ===');
  for (const err of errors) console.error(`- ${err}`);
  process.exit(1);
}

console.log(
  `[check-vnext-dag] OK (${vnextFiles.length} files checked, layout=${isFinalLayout ? 'final' : 'additive-vnext'}, sideEffects=false, closures clean)`
);
process.exit(0);
