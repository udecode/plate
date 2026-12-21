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

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyWaveABundles } from './verify-vnext-benchmarks.mjs';
import {
  extractImportsFromParsedAst,
  findBrowserDomGlobalsInAst,
  findBrowserDomGlobalsInCode,
  mayReferenceBrowserDomGlobals,
  parseSourceAst,
  resolveAstParserStrict,
  resolveEsbuildStrict,
  resolveVnextLayout,
} from './vnext-esbuild.mjs';
import ratchet from './vnext-ratchet.json' with { type: 'json' };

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
  'view/editor-view',
  'view/authored-state',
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
  'docx/paste',
  'subpaths/testing/index.ts',
  'subpaths/workspace',
  'testing/browser-handle.ts',
];

const DEFAULT_REQUIRED_CLOSURE_NAMES = [
  'core',
  'static',
  'history',
  'dom',
  'subpaths/testing/fixtures',
  'sync/server',
  'workspace',
  'workspace/query',
  'workspace/server',
  'authored',
  'lens',
  'markdown',
  'docx',
  'subpaths/docx',
  'docx/paste',
  'html',
  'html/server',
];

const SCANNABLE_JS_TS_FILE = /\.(?:[cm]?js|[cm]?ts|tsx|jsx)$/;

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

const SKIP_AST_KEYS = new Set([
  'comments',
  'end',
  'extra',
  'leadingComments',
  'loc',
  'start',
  'tokens',
  'trailingComments',
]);

function countDynamicImports(node) {
  if (!node || typeof node !== 'object') return 0;
  if (Array.isArray(node)) {
    let count = 0;
    for (const item of node) count += countDynamicImports(item);
    return count;
  }
  if (node.type === 'Import' || node.type === 'ImportExpression') return 1;
  let count = 0;
  for (const key in node) {
    if (SKIP_AST_KEYS.has(key)) continue;
    const child = node[key];
    if (child && typeof child === 'object') count += countDynamicImports(child);
  }
  return count;
}

function extractDomHitToken(hit) {
  if (hit.startsWith('globalThis')) return 'globalThis';
  const token = hit.startsWith('JSX ')
    ? hit.slice(4).split(' ', 1)[0]
    : hit.split(' ', 1)[0];
  return /^[A-Za-z_]\w*$/.test(token) ? token : null;
}

function collectReachableInputs(metaInputs, entryPoint, emittedInputs) {
  const reachable = new Set(emittedInputs);
  if (!entryPoint || !metaInputs?.[entryPoint]) return [...reachable];
  reachable.add(entryPoint);
  for (const current of reachable) {
    const info = metaInputs[current];
    if (!info?.imports) continue;
    for (const imp of info.imports) {
      if (imp.external || !imp.path || !metaInputs[imp.path]) continue;
      reachable.add(imp.path);
    }
  }
  return [...reachable];
}

export async function runVnextDagCheck({
  cwd = process.cwd(),
  includeWaveA = true,
  log = console.log,
  requiredNames = DEFAULT_REQUIRED_CLOSURE_NAMES,
  resolveRoot = cwd,
} = {}) {
  const rootDir = existsSync(cwd) ? realpathSync(cwd) : cwd;
  const { isFinalLayout, vnextRoot } = resolveVnextLayout(rootDir);
  const pkgPath = resolve(rootDir, 'packages/platejs/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));

  const errors = [];
  const fail = (msg) => errors.push(msg);
  const stats = {
    bundleAstScans: 0,
    closureEsbuildCalls: 0,
    closureTargetCount: 0,
    sourceAstParses: 0,
    uncheckedInputAstScans: 0,
  };

  // 1. sideEffects: false + #html-parser preservation
  if (pkg.sideEffects !== false) {
    fail('packages/platejs/package.json must set "sideEffects": false');
  }
  if (!pkg.imports || !pkg.imports['#html-parser']) {
    fail('packages/platejs/package.json must preserve imports["#html-parser"]');
  }
  if (includeWaveA) {
    const sources = JSON.parse(
      readFileSync(
        resolve(dirname(pkgPath), 'scripts/subpath-source-map.json'),
        'utf-8'
      )
    );
    const keys = Object.keys(pkg.exports).filter(
      (key) => key !== './package.json'
    );
    if (keys.length !== 99 || Object.keys(sources).length !== keys.length) {
      fail(
        `[Exports] Expected 99 public entries. Found ${keys.length} exports and ${Object.keys(sources).length} source entries`
      );
    }
    for (const key of keys) {
      if (!sources[key] || !existsSync(resolve(vnextRoot, sources[key]))) {
        fail(`[Exports] Missing mapped source for ${key}`);
      }
    }
  }

  const isBrowserClientFile = (absFile) => {
    const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
    return BROWSER_CLIENT_DOMAINS.some(
      (prefix) => rel === prefix || rel.startsWith(`${prefix}/`)
    );
  };

  const getDomain = (absFile) => {
    const rel = relative(vnextRoot, absFile).replaceAll('\\', '/');
    if (rel.startsWith('..')) return null;
    // Providers share the host's layer and its zero-import() budget.
    if (rel.startsWith('view-stages/')) return 'react';
    if (CORE_LEAVES.has(rel.replace(/\.[jt]s$/, ''))) return 'core';
    return rel.split('/')[0];
  };

  const isReactAllowedFile = (absFile, domain) => {
    if (LAYER_2_REACT.has(domain)) return true;
    const rel = relative(vnextRoot, absFile);
    return (
      rel === 'react.ts' ||
      rel === 'react.tsx' ||
      rel.includes('/react/') ||
      rel.endsWith('/react.ts') ||
      rel.endsWith('/react.tsx')
    );
  };

  const astParser = resolveAstParserStrict(resolveRoot);
  if (!astParser) {
    fail(
      '[DOM-Free Closure] Could not resolve @babel/parser; refusing to skip AST checks'
    );
  }

  const checkLayerRule = (fromFile, fromDomain, toDomain, spec) => {
    if (!toDomain || fromDomain === toDomain) return;

    if (LAYER_0.has(fromDomain)) {
      fail(
        `[DAG Layer 0] ${relative(rootDir, fromFile)} cannot import "${spec}" (target domain "${toDomain}")`
      );
      return;
    }
    if (LAYER_1.has(fromDomain)) {
      if (!LAYER_0.has(toDomain)) {
        fail(
          `[DAG Layer 1] ${relative(rootDir, fromFile)} may import Layer 0 only, found "${spec}" -> "${toDomain}"`
        );
      }
      return;
    }
    if (LAYER_2_STATIC.has(fromDomain)) {
      if (!LAYER_0.has(toDomain)) {
        fail(
          `[DAG Layer 2 static] ${relative(rootDir, fromFile)} must be DOM/React-free (Layer 0 only), found "${spec}" -> "${toDomain}"`
        );
      }
      return;
    }
    if (LAYER_2_REACT.has(fromDomain)) {
      if (!LAYER_0.has(toDomain) && !LAYER_1.has(toDomain)) {
        fail(
          `[DAG Layer 2 react] ${relative(rootDir, fromFile)} may import Layers 0-1 only, found "${spec}" -> "${toDomain}"`
        );
      }
      return;
    }

    const fromOrderIdx = LAYER_3_ORDERED.indexOf(fromDomain);
    if (fromOrderIdx !== -1) {
      const toOrderIdx = LAYER_3_ORDERED.indexOf(toDomain);
      if (toOrderIdx > fromOrderIdx) {
        fail(
          `[DAG Layer 3 order] ${relative(rootDir, fromFile)} ("${fromDomain}") cannot import later capability "${toDomain}" ("${spec}")`
        );
      }
      if (
        !LAYER_0.has(toDomain) &&
        toOrderIdx === -1 &&
        !LAYER_3_SIBLINGS.has(toDomain)
      ) {
        fail(
          `[DAG Layer 3] ${relative(rootDir, fromFile)} cannot import "${toDomain}" ("${spec}")`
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
          `[DAG Layer 3 sibling] ${relative(rootDir, fromFile)} ("${fromDomain}") cannot import "${toDomain}" ("${spec}")`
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
        `[DAG Layer 4] Headless file ${relative(rootDir, fromFile)} cannot import React layer ("${spec}")`
      );
    }
  };

  const vnextFiles = walkTsFiles(vnextRoot);
  if (vnextFiles.length === 0) {
    fail(`No TypeScript files found under ${relative(rootDir, vnextRoot)}`);
  }

  // Start esbuild closure builds and Wave A bundle verification before the
  // synchronous AST pass so esbuild's Go service runs in parallel on other cores.
  const waveAErrors = [];
  const waveAPromise = includeWaveA
    ? verifyWaveABundles((message) => waveAErrors.push(message), { log }).then(
        () => ({ ok: true }),
        (error) => ({ error, ok: false })
      )
    : Promise.resolve({ ok: true });

  const esbuild = resolveEsbuildStrict(resolveRoot);
  const closureBuildJobs = [];
  const missingClosureErrors = [];
  if (!esbuild) {
    missingClosureErrors.push(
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
    const existingTargets = [];
    for (const target of discoveredEntries.values()) {
      if (!existsSync(target.entry)) {
        missingClosureErrors.push(
          `[Closure] Missing required closure entrypoint "${target.name}" (${relative(rootDir, target.entry)})`
        );
        continue;
      }
      existingTargets.push(target);
    }
    stats.closureTargetCount = existingTargets.length;

    const baseExternal = [
      'katex',
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'node:*',
      'bun:*',
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ];
    const hasBrowserHandle = existsSync(browserHandle);
    const regularTargets = existingTargets.filter(
      (target) => !(target.name === 'subpaths/testing' && hasBrowserHandle)
    );
    const testingTarget = existingTargets.find(
      (target) => target.name === 'subpaths/testing' && hasBrowserHandle
    );

    const closureOutDir = resolve(rootDir, '.tmp/vnext-closure-check');
    if (regularTargets.length > 0) {
      stats.closureEsbuildCalls += 1;
      const entryPoints = Object.fromEntries(
        regularTargets.map((target, idx) => [`entry-${idx}`, target.entry])
      );
      closureBuildJobs.push({
        promise: esbuild
          .build({
            absWorkingDir: rootDir,
            bundle: true,
            entryPoints,
            external: baseExternal,
            format: 'esm',
            metafile: true,
            outdir: closureOutDir,
            platform: 'neutral',
            splitting: false,
            target: 'es2022',
            write: false,
          })
          .then(
            (res) => ({ ok: true, res }),
            (error) => ({ error, ok: false })
          ),
        targets: regularTargets,
      });
    }
    if (testingTarget) {
      stats.closureEsbuildCalls += 1;
      // Check the browser handle separately so the other testing exports stay headless.
      closureBuildJobs.push({
        promise: esbuild
          .build({
            absWorkingDir: rootDir,
            bundle: true,
            entryPoints: { 'entry-0': testingTarget.entry },
            external: [...baseExternal, browserHandle],
            format: 'esm',
            metafile: true,
            outdir: resolve(closureOutDir, 'subpaths-testing'),
            platform: 'neutral',
            splitting: false,
            target: 'es2022',
            write: false,
          })
          .then(
            (res) => ({ ok: true, res }),
            (error) => ({ error, ok: false })
          ),
        targets: [testingTarget],
      });
    }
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

  const getSubDomain = (absFile, domain) => {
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
  };

  const inputDomScanCache = new Map();
  const dynamicImports = { core: 0, dom: 0, react: 0 };
  let substrateLoc = 0;
  let fullSubstrateLoc = 0;

  for (const file of vnextFiles) {
    const domain = getDomain(file);
    const subDomain = getSubDomain(file, domain);
    if (!domain) continue;
    const content = readFileSync(file, 'utf-8');
    const path = relative(vnextRoot, file).replaceAll('\\', '/');
    const baseline = /^(?:core|dom|react|subpaths\/(?:root|react))\//.test(
      path
    );
    if (baseline || /^(?:view-stages|framework)\//.test(path)) {
      const lines = content.split('\n').length;
      if (baseline) substrateLoc += lines;
      fullSubstrateLoc += lines;
    }
    let ast = null;
    if (astParser) {
      stats.sourceAstParses += 1;
      ast = parseSourceAst(astParser, content, file, { attachComment: false });
    }
    const specs = ast ? extractImportsFromParsedAst(ast, content) : [];
    const relFile = relative(rootDir, file);

    if (
      ast &&
      Object.hasOwn(dynamicImports, domain) &&
      /\bimport\s*[(/]/.test(content)
    ) {
      dynamicImports[domain] += countDynamicImports(ast.program);
    }

    // Single-editing-host invariant (SAT-06): ban contentEditable={false} directly wrapping editable contentDOM holes.
    if (
      (domain === 'view-stages' || domain === 'react') &&
      /contentEditable=\{false\}[^>]*>[\s\S]{0,120}data-widget-content/.test(
        content
      )
    ) {
      fail(
        `[Single-Host] ${relFile} wraps an editable content hole in contentEditable={false}; use chrome inversion instead.`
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
      ast &&
      !LAYER_1.has(domain) &&
      !isReactAllowedFile(file, domain) &&
      !isBrowserClientFile(file)
    ) {
      const domHits = mayReferenceBrowserDomGlobals(content)
        ? findBrowserDomGlobalsInAst(ast)
        : [];
      inputDomScanCache.set(resolve(file), { hits: domHits, unknown: false });
      if (domHits.length > 0) {
        fail(
          `[DOM-Free Closure] ${relFile} references browser DOM globals: ${domHits.slice(0, 5).join(', ')}`
        );
      }
    }
  }

  if (includeWaveA) {
    log(`[vnext-dag] substrate LOC ${substrateLoc}/${ratchet.substrateLoc}`);
    if (!(substrateLoc <= ratchet.substrateLoc)) {
      fail(`[Substrate] ${substrateLoc} lines exceed ${ratchet.substrateLoc}`);
    }
    // Keep the original milestone and count every framework and view stage line
    // in the second ceiling, so extracting a provider cannot buy more space.
    const gap = Math.max(0, fullSubstrateLoc - ratchet.substrateLoc);
    log(
      `[vnext-dag] full substrate LOC ${fullSubstrateLoc}/${ratchet.fullSubstrateLoc}, ${gap} lines above the ${ratchet.substrateLoc} target`
    );
    if (!(fullSubstrateLoc <= ratchet.fullSubstrateLoc)) {
      fail(
        `[Full substrate] ${fullSubstrateLoc} lines exceed ${ratchet.fullSubstrateLoc}`
      );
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
  if (!isFinalLayout && astParser) {
    const legacyPlateFiles = walkTsFiles(
      resolve(rootDir, 'packages/platejs/src')
    ).filter((f) => !f.startsWith(`${vnextRoot}/`));
    const legacyPliteFiles = walkTsFiles(
      resolve(rootDir, 'packages/plitejs/src')
    );
    for (const file of [...legacyPlateFiles, ...legacyPliteFiles]) {
      const content = readFileSync(file, 'utf-8');
      if (
        content.includes('vnext') ||
        content.includes('platejs/core') ||
        content.includes('platejs/lens')
      ) {
        const specs = extractImportsFromParsedAst(
          parseSourceAst(astParser, content, file, { attachComment: false }),
          content
        );
        for (const spec of specs) {
          if (
            spec.includes('vnext') ||
            spec === 'platejs/core' ||
            spec === 'platejs/lens'
          ) {
            fail(
              `[No-Edge Reverse] Legacy file ${relative(rootDir, file)} imports vNext "${spec}"`
            );
          }
        }
      }
    }
  }

  errors.push(...missingClosureErrors);

  const scanInputFileOnce = (inputPath) => {
    const abs = resolve(rootDir, inputPath);
    const cached = inputDomScanCache.get(abs);
    if (cached) return cached;
    if (abs.endsWith('.json')) {
      const clean = { hits: [], unknown: false };
      inputDomScanCache.set(abs, clean);
      return clean;
    }
    if (!existsSync(abs) || !SCANNABLE_JS_TS_FILE.test(abs)) {
      const unknown = { hits: [], unknown: true };
      inputDomScanCache.set(abs, unknown);
      return unknown;
    }
    try {
      const code = readFileSync(abs, 'utf-8');
      if (!mayReferenceBrowserDomGlobals(code)) {
        const clean = { hits: [], unknown: false };
        inputDomScanCache.set(abs, clean);
        return clean;
      }
      stats.uncheckedInputAstScans += 1;
      const hits = findBrowserDomGlobalsInCode(astParser, code, abs);
      const entry = { hits, unknown: false };
      inputDomScanCache.set(abs, entry);
      return entry;
    } catch {
      const unknown = { hits: [], unknown: true };
      inputDomScanCache.set(abs, unknown);
      return unknown;
    }
  };

  if (closureBuildJobs.length > 0) {
    const builtJobs = await Promise.all(
      closureBuildJobs.map(async (job) => {
        const outcome = await job.promise;
        if (!outcome.ok) throw outcome.error;
        return { res: outcome.res, targets: job.targets };
      })
    );

    const verifyClosureOutput = (target, metaInputs, outMeta, outCode) => {
      const emittedEntries = Object.entries(outMeta?.inputs ?? {});
      const inputs = collectReachableInputs(
        metaInputs,
        outMeta?.entryPoint,
        emittedEntries.map(([inputPath]) => inputPath)
      );
      const metaImports = (outMeta?.imports ?? []).map((i) => i.path);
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
        let needsBundleAstScan = false;
        const candidateTokens = new Set();
        for (const [inputPath, inputMeta] of emittedEntries) {
          if (inputMeta?.bytesInOutput === 0) continue;
          const scan = scanInputFileOnce(inputPath);
          if (scan.unknown) {
            needsBundleAstScan = true;
            break;
          }
          for (const hit of scan.hits) {
            const token = extractDomHitToken(hit);
            if (!token) {
              needsBundleAstScan = true;
              break;
            }
            candidateTokens.add(token);
          }
          if (needsBundleAstScan) break;
        }
        if (
          !needsBundleAstScan &&
          candidateTokens.size > 0 &&
          new RegExp(`\\b(?:${[...candidateTokens].join('|')})\\b`).test(
            outCode
          )
        ) {
          needsBundleAstScan = true;
        }
        if (needsBundleAstScan) {
          stats.bundleAstScans += 1;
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
      }
      if (inputs.some((i) => i.includes('packages/plitejs'))) {
        fail(
          `[Closure] ${target.name} closure pulls in legacy packages/plitejs`
        );
      }
    };

    for (const { res, targets } of builtJobs) {
      const outputFileByIndex = new Map();
      for (const file of res.outputFiles ?? []) {
        const match = /entry-(\d+)\.js$/.exec(file.path);
        if (match) outputFileByIndex.set(Number(match[1]), file);
      }
      const outputsByIndex = new Map();
      for (const [outPath, outMeta] of Object.entries(
        res.metafile?.outputs ?? {}
      )) {
        const match = /entry-(\d+)\.js$/.exec(outPath);
        if (!match) continue;
        outputsByIndex.set(Number(match[1]), outMeta);
      }
      for (let idx = 0; idx < targets.length; idx += 1) {
        const target = targets[idx];
        const outMeta = outputsByIndex.get(idx);
        const outputFile = outputFileByIndex.get(idx);
        if (!outMeta || !outputFile) {
          fail(`[Closure] Missing esbuild output for "${target.name}"`);
          continue;
        }
        verifyClosureOutput(
          target,
          res.metafile?.inputs,
          outMeta,
          outputFile.text
        );
      }
    }
  }

  const waveAOutcome = await waveAPromise;
  if (!waveAOutcome.ok) throw waveAOutcome.error;
  errors.push(...waveAErrors);

  return {
    errors,
    fileCount: vnextFiles.length,
    isFinalLayout,
    stats,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { errors, fileCount, isFinalLayout } = await runVnextDagCheck();
  if (errors.length > 0) {
    console.error('=== vNext DAG & No-Edge Check FAILED ===');
    for (const err of errors) console.error(`- ${err}`);
    process.exit(1);
  }
  console.log(
    `[check-vnext-dag] OK (${fileCount} files checked, layout=${isFinalLayout ? 'final' : 'additive-vnext'}, sideEffects=false, closures clean)`
  );
  process.exit(0);
}
