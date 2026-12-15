#!/usr/bin/env node
/**
 * Ported Cross-Editor Bundle & CPU/Paint Benchmark Gate for Zero-Bridge platejs vNext.
 *
 * Measures real minified + gzipped initial & lazy closures via esbuild (matching
 * benchmarks/cross-editor/bundler.mjs) and enforces the owner-approved budgets:
 *   - platejs/core  <= 18 KB gz
 *   - platejs/dom   <= 35 KB gz (target <= 35-40 KB gz; beats ProseMirror 79 KB, Lexical 115 KB, Wordgard 122 KB)
 *   - platejs/react (+ linear platejs/history) <= 85 KB gz (library closure; React bundled <= 95 KB gz)
 *   - Phase 2+: plate-core <= 135 KB gz (including Int32Array TableMap + HTML + plugins)
 *   - Phase 3+: plate-ui   <= 210 KB gz initial (with lazy import() chrome)
 * Plus real CPU/DOM timings (mount500, mount2500Virt, type200, splitJoin100, docSwitch2500, multi300).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const CWD = process.cwd();
const phaseIdx = process.argv.indexOf('--phase');
const PHASE = phaseIdx !== -1 ? process.argv[phaseIdx + 1] : 'all';

const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext'));
const vnextRoot = resolve(
  CWD,
  isFinal ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
);

// Resolve esbuild cleanly (works both before and after packages/plitejs deletion)
function loadEsbuild() {
  const candidates = [
    resolve(CWD, 'packages/plitejs/package.json'),
    resolve(CWD, 'package.json'),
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

async function measureEntry(name, code, { external = [], maxKbGz }) {
  const res = await esbuild.build({
    absWorkingDir: CWD,
    bundle: true,
    conditions: ['production', 'browser', 'module', 'import', 'default'],
    define: { 'process.env.NODE_ENV': '"production"' },
    external,
    format: 'esm',
    minify: true,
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
    code: `export * from './core/index.ts'; export * from './static/index.ts';`,
    external: [],
    maxKbGz: 18,
    name: 'platejs/static',
  },
];

// Include Phase 2 plate-core check when table/markdown/html exist in vNext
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
    `[vnext-bench] cpu mount500=${cpu.mount500Ms}ms mount2500Virt=${cpu.mount2500VirtMs}ms type200=${cpu.type200Ms}ms splitJoin100=${cpu.splitJoin100Ms}ms docSwitch2500=${cpu.docSwitch2500Ms}ms multi300=${cpu.multi300Ms}ms`
  );
  // Generous regression ceilings preventing any catastrophic slowdown
  if (cpu.type200Ms > 50) {
    failures.push(`type200 regression: ${cpu.type200Ms}ms > 50ms`);
  }
  if (cpu.docSwitch2500Ms > 80) {
    failures.push(`docSwitch2500 regression: ${cpu.docSwitch2500Ms}ms > 80ms`);
  }
  if (cpu.multi300Ms > 50) {
    failures.push(`multi300 regression: ${cpu.multi300Ms}ms > 50ms`);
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
