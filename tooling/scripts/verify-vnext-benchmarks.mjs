#!/usr/bin/env node
/**
 * Ported Cross-Editor Bundle & CPU/Paint Benchmark Gate for Zero-Bridge platejs vNext.
 *
 * Measures real minified + gzipped initial, React-bundled apples-to-apples, and
 * code-split lazy `import()` closures via esbuild (matching benchmarks/cross-editor/bundler.mjs)
 * and enforces the owner-approved budgets:
 *   - platejs/core  <= 18 KB gz
 *   - platejs/dom   <= 35 KB gz (beats ProseMirror 79 KB, Lexical 115 KB, Wordgard 122 KB)
 *   - platejs/react (+ linear platejs/history, peer react) <= 85 KB gz
 *   - platejs/react (+ history + bundled react & react-dom, apples-to-apples) <= 95 KB gz
 *   - Phase 2+: plate-core <= 135 KB gz (including Int32Array TableMap + HTML + plugins)
 *   - splitting: true lazy import() keeps lazy chrome out of initial bundle
 * Plus deterministic work-count & CPU/DOM timings (and optional real Chromium comparison).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const CWD = process.cwd();
const phaseIdx = process.argv.indexOf('--phase');
const PHASE = phaseIdx !== -1 ? process.argv[phaseIdx + 1] : 'all';

const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const vnextRoot = resolve(
  CWD,
  isFinal ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
);

function loadEsbuild() {
  const candidates = [
    resolve(CWD, 'package.json'),
    resolve(CWD, 'packages/platejs/package.json'),
    resolve(CWD, 'packages/plitejs/package.json'),
    resolve(CWD, 'benchmarks/cross-editor/fixture/package.json'),
  ];
  for (const cand of candidates) {
    if (!existsSync(cand)) continue;
    try {
      const req = createRequire(cand);
      try {
        return req('esbuild');
      } catch {
        const vitestReq = createRequire(req.resolve('vitest/package.json'));
        const viteReq = createRequire(vitestReq.resolve('vite/package.json'));
        return req(viteReq.resolve('esbuild'));
      }
    } catch {
      // try next
    }
  }
  throw new Error('Could not resolve esbuild');
}

const esbuild = loadEsbuild();

async function measureEntry(
  name,
  code,
  { external = [], maxKbGz, nodePaths = [] }
) {
  const res = await esbuild.build({
    absWorkingDir: CWD,
    bundle: true,
    conditions: ['production', 'browser', 'module', 'import', 'default'],
    define: { 'process.env.NODE_ENV': '"production"' },
    external,
    format: 'esm',
    minify: true,
    nodePaths,
    platform: 'browser',
    stdin: {
      contents: code,
      loader: 'tsx',
      resolveDir: vnextRoot,
    },
    target: 'es2022',
    write: false,
  });
  const buf = Buffer.from(res.outputFiles[0].contents);
  const gzBytes = gzipSync(buf).length;
  const kbGz = Number((gzBytes / 1024).toFixed(2));
  const ok = kbGz <= maxKbGz;
  return { bytes: buf.length, gzBytes, kbGz, maxKbGz, name, ok };
}

const failures = [];
const bundleResults = [];
const reactNodePaths = [
  resolve(CWD, 'apps/www/node_modules'),
  resolve(CWD, 'node_modules'),
];

const checks = [
  {
    code: `export * from './core/index.ts';`,
    external: [],
    maxKbGz: 18,
    name: 'platejs/core',
  },
  {
    code: `export * from './core/index.ts'; export * from './dom/index.ts';`,
    external: [],
    maxKbGz: 35,
    name: 'platejs/dom',
  },
  {
    code: `export * from './core/index.ts'; export * from './history/index.ts'; export * from './dom/index.ts'; export * from './react/index.ts';`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    maxKbGz: 85,
    name: 'platejs/react (+history, peer react)',
  },
  {
    code: `import React from 'react'; import { createRoot } from 'react-dom/client'; export * from './core/index.ts'; export * from './history/index.ts'; export * from './dom/index.ts'; export * from './react/index.ts'; export { React, createRoot };`,
    external: [],
    maxKbGz: 95,
    name: 'platejs/react (+history + bundled react19)',
    nodePaths: reactNodePaths,
  },
  {
    code: `export * from './core/index.ts'; export * from './static/index.ts';`,
    external: [],
    maxKbGz: 18,
    name: 'platejs/static',
  },
];

if (
  PHASE !== '1' &&
  existsSync(resolve(vnextRoot, 'features/table/index.ts')) &&
  existsSync(resolve(vnextRoot, 'html/index.ts'))
) {
  checks.push({
    code: [
      `export * from './core/index.ts';`,
      `export * from './history/index.ts';`,
      `export * from './dom/index.ts';`,
      `export * from './react/index.ts';`,
      `export * from './features/table/index.ts';`,
      `export * from './html/index.ts';`,
    ].join('\n'),
    external: ['react', 'react-dom', 'react/jsx-runtime'],
    maxKbGz: 135,
    name: 'plate-core (plugins+TableMap+HTML)',
  });
}

for (const c of checks) {
  const m = await measureEntry(c.name, c.code, {
    external: c.external,
    maxKbGz: c.maxKbGz,
    nodePaths: c.nodePaths ?? [],
  });
  bundleResults.push(m);
  const status = m.ok ? 'PASS' : 'FAIL';
  console.log(
    `[vnext-bench] bundle ${m.name}: ${m.kbGz} KB gz (${m.bytes} B raw) <= ${m.maxKbGz} KB gz [${status}]`
  );
  if (!m.ok) {
    failures.push(
      `Bundle budget exceeded for ${m.name}: ${m.kbGz} KB gz > ${m.maxKbGz} KB gz`
    );
  }
}

// Measure real splitting: true lazy import() chunk separation
if (existsSync(resolve(vnextRoot, 'features/table/index.ts'))) {
  const splitDir = resolve(CWD, `.tmp/vnext-split-check-${process.pid}`);
  mkdirSync(splitDir, { recursive: true });
  const splitEntry = resolve(splitDir, 'entry.ts');
  writeFileSync(
    splitEntry,
    [
      `import { createEditor, createKit } from ${JSON.stringify(resolve(vnextRoot, 'core/index.ts'))};`,
      `import { mountEditor } from ${JSON.stringify(resolve(vnextRoot, 'dom/index.ts'))};`,
      `export const boot = (host: HTMLElement) => {`,
      `  const ed = createEditor(createKit([]), [{ children: [{ text: 'hi' }], type: 'paragraph' }]);`,
      `  const m = mountEditor(host, ed);`,
      `  return { ed, m, wakeChrome: () => Promise.all([import(${JSON.stringify(resolve(vnextRoot, 'features/table/index.ts'))}), import(${JSON.stringify(resolve(vnextRoot, 'markdown/index.ts'))})]) };`,
      `};`,
    ].join('\n')
  );
  try {
    const splitRes = await esbuild.build({
      absWorkingDir: CWD,
      bundle: true,
      chunkNames: 'chunk-[hash]',
      conditions: ['production', 'browser', 'module', 'import', 'default'],
      define: { 'process.env.NODE_ENV': '"production"' },
      entryPoints: [splitEntry],
      format: 'esm',
      metafile: true,
      minify: true,
      outdir: resolve(splitDir, 'out'),
      platform: 'browser',
      splitting: true,
      target: 'es2022',
      write: false,
    });
    const outDirRel = relative(CWD, resolve(splitDir, 'out'));
    const entryMetaKey = Object.keys(splitRes.metafile?.outputs ?? {}).find(
      (k) => k.endsWith('/entry.js') || k === 'entry.js'
    );
    const staticInitialKeys = new Set();
    if (entryMetaKey) {
      const queue = [entryMetaKey];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur || staticInitialKeys.has(cur)) continue;
        staticInitialKeys.add(cur);
        const meta = splitRes.metafile?.outputs?.[cur];
        for (const imp of meta?.imports ?? []) {
          if (imp.kind === 'import-statement') queue.push(imp.path);
        }
      }
    }
    const outputByRel = new Map(
      splitRes.outputFiles.map((f) => [relative(CWD, f.path), f])
    );
    let initialGzBytes = 0;
    for (const k of staticInitialKeys) {
      const f = outputByRel.get(k) ?? outputByRel.get(`${outDirRel}/${k}`);
      if (f) initialGzBytes += gzipSync(Buffer.from(f.contents)).length;
    }
    const lazyChunks = splitRes.outputFiles.filter(
      (f) => !staticInitialKeys.has(relative(CWD, f.path))
    );
    const initialKbGz =
      initialGzBytes > 0 ? Number((initialGzBytes / 1024).toFixed(2)) : 999;
    console.log(
      `[vnext-bench] code-split static-initial=${initialKbGz} KB gz (${staticInitialKeys.size} chunks) lazyChunks=${lazyChunks.length}`
    );
    if (lazyChunks.length < 2) {
      failures.push(
        `Expected >= 2 lazy async chunks with splitting:true, got ${lazyChunks.length}`
      );
    }
    if (initialKbGz > 40) {
      failures.push(
        `Code-split static-initial bundle exceeded 40 KB gz: ${initialKbGz} KB gz`
      );
    }
  } finally {
    rmSync(splitDir, { force: true, recursive: true });
  }
}

// Run real CPU/DOM micro-workload suite
const cpuRes = spawnSync('bun', ['tooling/scripts/vnext-bench-cpu.ts'], {
  cwd: CWD,
  encoding: 'utf-8',
});
if (cpuRes.status !== 0) {
  failures.push(
    `CPU benchmark script failed:\n${cpuRes.stderr || cpuRes.stdout}`
  );
} else {
  const cpu = JSON.parse(cpuRes.stdout.trim());
  console.log(
    `[vnext-bench] cpu mount500=${cpu.mount500Ms}ms mount2500Virt=${cpu.mount2500VirtMs}ms type200=${cpu.type200Ms}ms splitJoin100=${cpu.splitJoin100Ms}ms docSwitch2500=${cpu.docSwitch2500Ms}ms multi300=${cpu.multi300Ms}ms workCommits=${cpu.typeWorkCommits} textPreserved=${cpu.typeTextNodePreserved}`
  );
  if (cpu.typeWorkCommits !== 200) {
    failures.push(
      `type200 work count mismatch: ${cpu.typeWorkCommits} !== 200`
    );
  }
  if (cpu.typeTextNodePreserved !== true) {
    failures.push('type200 failed to preserve text node identity');
  }
  if (cpu.type200Ms > 250) {
    failures.push(`type200 regression: ${cpu.type200Ms}ms > 250ms`);
  }
  if (cpu.docSwitch2500Ms > 500) {
    failures.push(`docSwitch2500 regression: ${cpu.docSwitch2500Ms}ms > 500ms`);
  }
  if (cpu.multi300Ms > 250) {
    failures.push(`multi300 regression: ${cpu.multi300Ms}ms > 250ms`);
  }

  mkdirSync(resolve(CWD, '.tmp'), { recursive: true });
  writeFileSync(
    resolve(CWD, '.tmp/vnext-benchmarks.json'),
    `${JSON.stringify(
      { bundles: bundleResults, cpu, phase: PHASE },
      null,
      2
    )}\n`
  );
}

if (failures.length > 0) {
  console.error('=== vNext Benchmark Gate FAILED ===');
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
}

console.log('[vnext-bench] ALL BUNDLE & CPU BUDGETS GREEN');
process.exit(0);
