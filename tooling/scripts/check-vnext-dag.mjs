#!/usr/bin/env node
/**
 * Import-DAG, No-Edge Bridge Guard & Closure Verifier for Zero-Bridge platejs vNext.
 *
 * Enforces:
 * 1. packages/platejs/package.json sets "sideEffects": false and preserves imports["#html-parser"].
 * 2. Unidirectional Layer 0 -> Layer 4 import DAG inside vNext (and final layout):
 *    - Layer 0 (core): zero DOM, zero React, zero higher-layer imports.
 *    - Layer 1 (dom): imports Layer 0 only; zero React.
 *    - Layer 2 (react, static): react imports Layers 0-1 only; static imports Layer 0 only (DOM-free & React-free).
 *    - Layer 3 (ordered capabilities): history -> sync -> authored -> workspace (+ sibling opt-in capabilities; no Layer 4, no React).
 *    - Layer 4 (features & codecs): headless files cannot import React; client UI lives only in react/ or react subpaths.
 * 3. Zero-edge law during additive rollout (while packages/platejs/src/vnext exists):
 *    - NO import from vnext/* to legacy plitejs, bare platejs/platejs/*, or legacy platejs outside src/vnext/*.
 *    - NO import from legacy packages/plitejs or legacy packages/platejs/src/* into src/vnext/*.
 * 4. Neutral esbuild closures and production browser bundle budgets.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

import {
  isFinalLayout,
  verifyWaveABundles,
  vnextRoot,
} from './verify-vnext-benchmarks.mjs';
import {
  extractImportsFromAst,
  findBrowserDomGlobalsInCode,
  parseSourceAst,
  resolveAstParserStrict,
  resolveEsbuildStrict,
} from './vnext-esbuild.mjs';
import ratchet from './vnext-ratchet.json' with { type: 'json' };

const CWD = process.cwd();
const pkgPath = resolve(CWD, 'packages/platejs/package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));

const errors = [];
const fail = (msg) => errors.push(msg);

// 1. sideEffects: false + #html-parser preservation
if (pkg.sideEffects !== false) {
  fail('packages/platejs/package.json must set "sideEffects": false');
}
if (!pkg.imports || !pkg.imports['#html-parser']) {
  fail('packages/platejs/package.json must preserve imports["#html-parser"]');
}

// Layer classification
const LAYER_0 = new Set(['core', 'internal']);
// Only these relocated modules retain their original headless layer rules.
const CORE_LEAVES = new Set([
  'framework/editor-api',
  'html/html-inline-style',
  'html/html-scan',
  'html/html-dom.internal',
  'html/core-html',
  'html/html-parse',
  'lens/sensitivity',
  'lens/sensitivity-document',
  'view/editor-view',
]);
// Keep moved headless modules separate in the cycle graph. Only the adapters
// and re-exports below may point back out of core.
const CORE_ADAPTER_IMPORTS = new Map([
  ['core/index.ts', ['html/core-html', 'html/html-parse']],
  ['core/input-surfaces.ts', ['framework/editor-api']],
  ['core/paragraph-style.ts', ['html/core-html']],
  ['core/standard-surfaces.ts', ['framework/editor-api']],
  ['core/static-html.ts', ['html/core-html', 'html/html-scan']],
  ['core/surfaces.ts', ['framework/editor-api']],
  ['core/url-policy.ts', ['html/html-scan']],
]);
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
// Browser clients still have to pass the React ban.
const BROWSER_CLIENT_DOMAINS = [
  'ai/workspace',
  'doc-share',
  'docx/html',
  'docx/index.ts',
  'docx/paste',
  'subpaths/testing/index.ts',
  'subpaths/workspace',
  'testing/browser-handle.ts',
];

function isBrowserClientFile(absFile) {
  const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
  return BROWSER_CLIENT_DOMAINS.some(
    (prefix) => rel === prefix || rel.startsWith(`${prefix}/`)
  );
}

function getDomain(absFile) {
  const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
  if (rel.startsWith('..')) return null;
  if (CORE_LEAVES.has(rel.replace(/\.[jt]s$/, ''))) return 'core';
  return rel.split('/')[0];
}

function isReactAllowedFile(absFile, domain) {
  if (LAYER_2_REACT.has(domain)) return true;
  const rel = relative(vnextRoot, absFile);
  return (
    rel === 'react.ts' ||
    rel === 'react.tsx' ||
    rel.includes('/react/') ||
    rel.endsWith('/react.ts') ||
    rel.endsWith('/react.tsx')
  );
}

function walkTsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === '__tests__'
      ) {
        continue;
      }
      walkTsFiles(full, out);
    } else if (
      /\.(?:ts|tsx|mts)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts') &&
      !/\.(?:spec|test)\.(?:ts|tsx|mts)$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

const astParser = resolveAstParserStrict(CWD);
if (!astParser) {
  fail(
    '[DOM-Free Closure] Could not resolve @babel/parser; refusing to skip AST checks'
  );
}

function extractImports(content, filePath) {
  if (!astParser) return [];
  return extractImportsFromAst(astParser, content, filePath);
}

function countDynamicImports(node) {
  if (!node || typeof node !== 'object') return 0;
  if (node.type === 'Import' || node.type === 'ImportExpression') return 1;
  let count = 0;
  for (const child of Object.values(node)) count += countDynamicImports(child);
  return count;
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
      toOrderIdx === -1 &&
      !LAYER_3_SIBLINGS.has(toDomain)
    ) {
      fail(
        `[DAG Layer 3] ${relative(CWD, fromFile)} cannot import "${toDomain}" ("${spec}")`
      );
    }
    return;
  }

  if (LAYER_3_SIBLINGS.has(fromDomain)) {
    const allowed =
      LAYER_0.has(toDomain) ||
      LAYER_3_ORDERED.includes(toDomain) ||
      LAYER_3_SIBLINGS.has(toDomain);
    if (!allowed) {
      fail(
        `[DAG Layer 3 sibling] ${relative(CWD, fromFile)} ("${fromDomain}") cannot import "${toDomain}" ("${spec}")`
      );
    }
    return;
  }

  // Layer 4 headless files cannot import Layer 2 react
  if (
    LAYER_2_REACT.has(toDomain) &&
    !isReactAllowedFile(fromFile, fromDomain)
  ) {
    fail(
      `[DAG Layer 4] Headless file ${relative(CWD, fromFile)} cannot import React layer ("${spec}")`
    );
  }
}

const vnextFiles = walkTsFiles(vnextRoot);
if (vnextFiles.length === 0) {
  fail(`No TypeScript files found under ${relative(CWD, vnextRoot)}`);
}

const domainGraph = new Map();
const addEdge = (fromKey, toKey) => {
  if (!fromKey || !toKey || fromKey === toKey) return;
  let set = domainGraph.get(fromKey);
  if (!set) {
    set = new Set();
    domainGraph.set(fromKey, set);
  }
  set.add(toKey);
};

function getSubDomain(absFile, domain) {
  if (domain === 'core') {
    const key = relative(vnextRoot, absFile)
      .replaceAll('\\', '/')
      .replace(/\.[jt]s$/, '');
    if (CORE_LEAVES.has(key)) return key;
  }
  if (domain === 'features') {
    const feature = relative(vnextRoot, absFile)
      .replaceAll('\\', '/')
      .split('/')[1];
    if (feature) return `features/${feature}`;
  }
  return domain;
}

const dynamicImports = { core: 0, dom: 0, react: 0 };
for (const file of vnextFiles) {
  const domain = getDomain(file);
  const subDomain = getSubDomain(file, domain);
  if (!domain) continue;
  const content = readFileSync(file, 'utf-8');
  const specs = extractImports(content, file);
  const relFile = relative(CWD, file);

  if (
    astParser &&
    Object.hasOwn(dynamicImports, domain) &&
    /\bimport\s*[(/]/.test(content)
  ) {
    dynamicImports[domain] += countDynamicImports(
      parseSourceAst(astParser, content, file).program
    );
  }

  for (const spec of specs) {
    // Hard no-edge rule: NEVER import plitejs or bare platejs/* from vNext!
    if (spec === 'plitejs' || spec.startsWith('plitejs/')) {
      fail(`[No-Edge] ${relFile} imports forbidden legacy package "${spec}"`);
      continue;
    }
    if (spec === 'platejs' || spec.startsWith('platejs/')) {
      fail(
        `[No-Edge] ${relFile} imports bare package specifier "${spec}" instead of local layer DAG`
      );
      continue;
    }

    // Headless React prohibition across Layers 0, 1, 2 static, 3, and headless Layer 4
    if (
      !isReactAllowedFile(file, domain) &&
      /^(?:react|react-dom)(?:\/|$)/.test(spec)
    ) {
      fail(`[DAG React Ban] ${relFile} cannot import "${spec}"`);
      continue;
    }

    // Server/edge subpaths must never import react or dom
    if (
      (relFile.includes('/server/') ||
        relFile.includes('/cloudflare/') ||
        relFile.includes('/postgres/')) &&
      (/^(?:react|react-dom)(?:\/|$)/.test(spec) ||
        /(?:^|\/)dom(?:\/|$)/.test(spec))
    ) {
      fail(`[Server Closure] ${relFile} cannot import DOM/React "${spec}"`);
      continue;
    }

    // Relative import validation
    if (spec.startsWith('.')) {
      const resolvedTarget = resolve(dirname(file), spec);
      const relToVnext = relative(vnextRoot, resolvedTarget);
      if (relToVnext.startsWith('..')) {
        fail(
          `[No-Edge] ${relFile} escapes vNext root into outside code via "${spec}"`
        );
        continue;
      }
      const targetDomain = getDomain(resolvedTarget);
      const targetSubDomain = getSubDomain(resolvedTarget, targetDomain);
      checkLayerRule(file, domain, targetDomain, spec);
      if (subDomain === 'core' && CORE_LEAVES.has(targetSubDomain)) {
        const from = relative(vnextRoot, file).replaceAll('\\', '/');
        if (!CORE_ADAPTER_IMPORTS.get(from)?.includes(targetSubDomain)) {
          fail(`[DAG Layer 0] ${from} cannot import "${spec}"`);
        }
        continue;
      }
      addEdge(subDomain, targetSubDomain);
    }
  }

  // All headless files (outside Layer 1 dom, React files, and SSR-guarded browser-client SDK subpaths) must be DOM-global free
  if (
    astParser &&
    !LAYER_1.has(domain) &&
    !isReactAllowedFile(file, domain) &&
    !isBrowserClientFile(file)
  ) {
    const domHits = findBrowserDomGlobalsInCode(astParser, content, file);
    if (domHits.length > 0) {
      fail(
        `[DOM-Free Closure] ${relFile} references browser DOM globals: ${domHits.slice(0, 5).join(', ')}`
      );
    }
  }
}

for (const [domain, count] of Object.entries(dynamicImports)) {
  const limit = ratchet.maxDynamicImports[domain];
  if (!(count <= limit)) {
    fail(
      `[Dynamic imports] ${domain} has ${count} runtime import() sites, maximum ${limit}`
    );
  }
}

// Acyclicity check across all vNext domains and Layer 4 features
{
  const state = new Map();
  const stack = [];
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    const neighbors = domainGraph.get(node);
    if (neighbors) {
      for (const next of neighbors) {
        const st = state.get(next) ?? 0;
        if (st === 1) {
          const cycleStart = stack.indexOf(next);
          const cycle = [...stack.slice(cycleStart), next].join(' -> ');
          fail(`[DAG Cycle] Circular dependency detected: ${cycle}`);
        } else if (st === 0) {
          visit(next);
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const node of domainGraph.keys()) {
    if ((state.get(node) ?? 0) === 0) visit(node);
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
      content.includes('vnext') ||
      content.includes('platejs/core') ||
      content.includes('platejs/lens')
    ) {
      const specs = extractImports(content, file);
      for (const spec of specs) {
        if (
          spec.includes('vnext') ||
          spec === 'platejs/core' ||
          spec === 'platejs/lens'
        ) {
          fail(
            `[No-Edge Reverse] Legacy file ${relative(CWD, file)} imports vNext "${spec}"`
          );
        }
      }
    }
  }
}

const esbuild = resolveEsbuildStrict(CWD);
if (!esbuild) {
  fail(
    '[Closure] Could not resolve esbuild; refusing to skip DOM/React closure verification'
  );
} else {
  const discoveredEntries = new Map();
  const browserHandle = resolve(vnextRoot, 'testing/browser-handle.ts');
  for (const file of vnextFiles) {
    const rel = relative(vnextRoot, file).replaceAll('\\', '/');
    if (
      !rel.endsWith('/index.ts') &&
      rel !== 'index.ts' &&
      file !== browserHandle &&
      rel !== 'history/linear.ts'
    ) {
      continue;
    }
    const domain = getDomain(file);
    if (!domain || isReactAllowedFile(file, domain)) continue;
    const name = rel.replace(/\/index\.ts$/, '');
    discoveredEntries.set(name, {
      entry: file,
      forbidDom: !LAYER_1.has(domain) && !isBrowserClientFile(file),
      forbidReact: true,
      name,
    });
  }
  const requiredNames = [
    'core',
    'static',
    'history',
    'dom',
    'subpaths/testing/fixtures',
    'sync/server',
    'sync/cloudflare',
    'sync/postgres',
    'workspace',
    'workspace/query',
    'workspace/server',
    'authored',
    'lens',
    'markdown',
    'docx/export',
    'docx/import',
    'docx/paste',
    'html',
    'html/server',
  ];
  for (const name of requiredNames) {
    if (!discoveredEntries.has(name)) {
      discoveredEntries.set(name, {
        entry: resolve(vnextRoot, `${name}/index.ts`),
        forbidDom: name !== 'dom',
        forbidReact: true,
        name,
      });
    }
  }
  const closureTargets = [...discoveredEntries.values()];

  for (const target of closureTargets) {
    if (!existsSync(target.entry)) {
      fail(
        `[Closure] Missing required closure entrypoint "${target.name}" (${relative(CWD, target.entry)})`
      );
      continue;
    }
    const res = await esbuild.build({
      bundle: true,
      entryPoints: [target.entry],
      external: [
        'katex',
        'react',
        'react-dom',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        'node:*',
        'bun:*',
        // Check the browser handle separately so the other testing exports stay headless.
        ...(target.name === 'subpaths/testing' && existsSync(browserHandle)
          ? [browserHandle]
          : []),
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
      ],
      format: 'esm',
      metafile: true,
      platform: 'neutral',
      target: 'es2022',
      write: false,
    });
    const inputs = Object.keys(res.metafile?.inputs ?? {});
    const metaImports = Object.values(res.metafile?.outputs ?? {}).flatMap(
      (o) => (o.imports ?? []).map((i) => i.path)
    );
    const outCode = res.outputFiles[0]?.text ?? '';
    const leakedReact = metaImports.filter(
      (p) =>
        p === 'react' || p.startsWith('react/') || p.startsWith('react-dom')
    );
    if (
      target.forbidReact &&
      (leakedReact.length > 0 ||
        inputs.some(
          (i) => /(?:^|\/)react\//.test(i) || i.includes('react-dom')
        ) ||
        /from\s*["']react(?:-dom)?(?:\/[^"']*)?["']/.test(outCode))
    ) {
      fail(
        `[Closure] ${target.name} closure pulls in React (${leakedReact.join(', ') || 'bundle'})`
      );
    }
    const leakedRuntime = metaImports.filter(
      (p) => p.startsWith('node:') || p.startsWith('bun:')
    );
    if (leakedRuntime.length > 0) {
      fail(
        `[Closure] ${target.name} closure pulls in non-neutral runtime imports: ${leakedRuntime.join(', ')}`
      );
    }
    if (target.forbidDom && inputs.some((i) => /(?:^|\/)dom\//.test(i))) {
      fail(`[Closure] ${target.name} closure pulls in DOM layer`);
    }
    if (target.forbidDom && astParser) {
      const domHits = findBrowserDomGlobalsInCode(
        astParser,
        outCode,
        `${target.name}.js`
      );
      if (domHits.length > 0) {
        fail(
          `[Closure] ${target.name} neutral bundle references browser DOM globals: ${domHits.slice(0, 5).join(', ')}`
        );
      }
    }
    if (inputs.some((i) => i.includes('packages/plitejs'))) {
      fail(`[Closure] ${target.name} closure pulls in legacy packages/plitejs`);
    }
  }
}

await verifyWaveABundles(fail);

if (errors.length > 0) {
  console.error('=== vNext DAG & No-Edge Check FAILED ===');
  for (const err of errors) console.error(`- ${err}`);
  process.exit(1);
}

console.log(
  `[check-vnext-dag] OK (${vnextFiles.length} files checked, layout=${isFinalLayout ? 'final' : 'additive-vnext'}, sideEffects=false, closures clean)`
);
process.exit(0);
