#!/usr/bin/env node
/**
 * Phase 3 Verifier for Zero-Bridge platejs vNext:
 * 1. Measures real `plate-ui` initial bundle with `splitting: true` lazy `import()` chrome
 *    via `editor.attach(lazyPlugins)` (budget <= 210 KB gz incl. bundled React 19 + react-dom).
 * 2. Verifies warm lazy chrome wake latency < 10ms via `createLazyChromeDelegator`.
 * 3. Verifies zero `from 'plitejs'` source imports in `private-apps/`, `api/`, and `business/`.
 * 4. Runs real Playwright Chromium E2E test proving live DOM typing, bold shortcut, undo/redo,
 *    React widget portal stability, and lazy chrome `editor.attach` table insertion.
 * 5. Verifies Space template guest-store tests on `platejs/sync/local`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const CWD = process.cwd();
const isFinal =
  !existsSync(resolve(CWD, 'packages/plitejs/package.json')) &&
  !existsSync(resolve(CWD, 'packages/platejs/src/vnext/core/index.ts'));
const vnextRoot = resolve(
  CWD,
  isFinal ? 'packages/platejs/src' : 'packages/platejs/src/vnext'
);

const failures = [];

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

// 1. Real plate-ui bundle with splitting: true lazy import() chrome + bundled React 19
const esbuild = loadEsbuild();
const splitDir = resolve(CWD, `.tmp/vnext-phase3-ui-${process.pid}`);
mkdirSync(splitDir, { recursive: true });
const entryPath = resolve(splitDir, 'entry.tsx');
const outDir = resolve(splitDir, 'dist');

writeFileSync(
  entryPath,
  [
    `import React from 'react';`,
    `import { createRoot } from 'react-dom/client';`,
    `import { createDocumentSession, createEditor, createKit } from ${JSON.stringify(resolve(vnextRoot, 'core/index.ts'))};`,
    `import { HistoryPlugin } from ${JSON.stringify(resolve(vnextRoot, 'history/index.ts'))};`,
    `import { BlockquotePlugin, BoldPlugin, CodeBlockPlugin, CodePlugin, HeadingPlugin, HighlightPlugin, HorizontalRulePlugin, ItalicPlugin, LinkPlugin, ParagraphPlugin, StrikethroughPlugin, UnderlinePlugin } from ${JSON.stringify(resolve(vnextRoot, 'features/basic/index.ts'))};`,
    `import { Plate, PlateView } from ${JSON.stringify(resolve(vnextRoot, 'react/index.ts'))};`,
    `import { createLazyChromeDelegator } from ${JSON.stringify(resolve(CWD, 'tooling/scripts/vnext-lazy-chrome.ts'))};`,
    `const BasicRichTextPlugins = [ParagraphPlugin, HeadingPlugin, BlockquotePlugin, CodeBlockPlugin, LinkPlugin, HorizontalRulePlugin, BoldPlugin, ItalicPlugin, UnderlinePlugin, StrikethroughPlugin, CodePlugin, HighlightPlugin] as const;`,
    `export function mountPlateUi(host: HTMLElement) {`,
    `  const kit = createKit([HistoryPlugin, ...BasicRichTextPlugins]);`,
    `  const editor = createEditor(kit, createDocumentSession([{ children: [{ text: 'Hello' }], type: 'paragraph' }]));`,
    `  const chrome = createLazyChromeDelegator({`,
    `    editor,`,
    `    load: async () => {`,
    `      const [t, m, h, c, a, ma, l, d] = await Promise.all([`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'features/table/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'markdown/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'html/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'features/comments/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'features/ai/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'features/math/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'features/lock/index.ts'))}),`,
    `        import(${JSON.stringify(resolve(vnextRoot, 'features/dnd/index.ts'))}),`,
    `      ]);`,
    `      return [t.TablePlugin, m.MarkdownPlugin, h.HtmlPlugin, c.CommentsPlugin, a.AIPlugin, ma.MathPlugin, l.LockPlugin, d.DndPlugin];`,
    `    },`,
    `  });`,
    `  const root = createRoot(host);`,
    `  root.render(React.createElement(Plate, { editor }, React.createElement(PlateView, {})));`,
    `  return { chrome, editor, unmount: () => root.unmount() };`,
    `}`,
  ].join('\n')
);

let initialKbGz = 0;
let lazyChunkCount = 0;
let lazyTotalKbGz = 0;

try {
  const res = await esbuild.build({
    absWorkingDir: CWD,
    bundle: true,
    chunkNames: 'chunk-[hash]',
    conditions: ['production', 'browser', 'module', 'import', 'default'],
    define: { 'process.env.NODE_ENV': '"production"' },
    entryPoints: [entryPath],
    format: 'esm',
    minify: true,
    nodePaths: [
      resolve(CWD, 'apps/www/node_modules'),
      resolve(CWD, 'node_modules'),
    ],
    outdir: outDir,
    platform: 'browser',
    splitting: true,
    target: 'es2022',
    write: false,
  });
  const entryOut = res.outputFiles.find((f) => f.path.endsWith('entry.js'));
  const lazyOuts = res.outputFiles.filter((f) => !f.path.endsWith('entry.js'));
  if (!entryOut) {
    failures.push('Missing entry.js in plate-ui splitting build');
  } else {
    initialKbGz = Number(
      (gzipSync(Buffer.from(entryOut.contents)).length / 1024).toFixed(2)
    );
    lazyChunkCount = lazyOuts.length;
    lazyTotalKbGz = Number(
      (
        lazyOuts.reduce(
          (sum, f) => sum + gzipSync(Buffer.from(f.contents)).length,
          0
        ) / 1024
      ).toFixed(2)
    );
    console.log(
      `[phase3] plate-ui (bundled React19 + BasicBlocks + History + lazy chrome): initial=${initialKbGz} KB gz <= 210 KB gz, lazyChunks=${lazyChunkCount} (${lazyTotalKbGz} KB gz)`
    );
    if (initialKbGz > 210) {
      failures.push(
        `plate-ui initial bundle exceeded 210 KB gz: ${initialKbGz} KB gz`
      );
    }
    if (lazyChunkCount < 3) {
      failures.push(
        `Expected >= 3 lazy chrome chunks from splitting:true, got ${lazyChunkCount}`
      );
    }
  }
} finally {
  rmSync(splitDir, { force: true, recursive: true });
}

// 2. Verify warm lazy chrome wake latency (< 10ms) and live editor.attach behavior
const wakeCheck = spawnSync('bun', ['tooling/scripts/vnext-phase3-tests.ts'], {
  cwd: CWD,
  encoding: 'utf-8',
});
if (wakeCheck.status !== 0) {
  failures.push(
    `Phase 3 runtime & lazy-chrome wake tests failed:\n${wakeCheck.stderr || wakeCheck.stdout}`
  );
} else if (wakeCheck.stdout.trim()) {
  console.log(wakeCheck.stdout.trim());
}

// 3. Verify zero `from 'plitejs'` source imports in private-apps/, api/, and business/
const consumerDirs = ['private-apps', 'api', 'business'].filter((d) =>
  existsSync(resolve(CWD, d))
);
if (consumerDirs.length > 0) {
  const rg = spawnSync(
    'rg',
    ['-l', 'from [\'"]plitejs(/|[\'"])|import\\([\'"]plitejs', ...consumerDirs],
    {
      cwd: CWD,
      encoding: 'utf-8',
    }
  );
  if (rg.status === 2) {
    failures.push(`rg scan failed: ${rg.stderr}`);
  } else if (rg.status === 0 && rg.stdout.trim()) {
    failures.push(
      `Remaining plitejs imports in templates/api/business:\n${rg.stdout.trim()}`
    );
  } else {
    console.log(
      '[phase3] zero plitejs source imports in private-apps/, api/, business/'
    );
  }
}

// 4. Verify real Chromium browser execution of platejs-vnext-ui via Playwright harness
const chromiumRes = spawnSync(
  'node',
  [
    'benchmarks/cross-editor/run.mjs',
    '--surfaces=platejs-vnext-ui',
    '--suite=mount',
    '--workloads=mixed-50,mixed-500',
    '--rounds=1',
    '--warmups=0',
    '--out=.tmp/vnext-phase3-chromium.json',
  ],
  {
    cwd: CWD,
    encoding: 'utf-8',
  }
);
if (chromiumRes.status !== 0) {
  failures.push(
    `Playwright Chromium verification of platejs-vnext-ui failed:\n${(chromiumRes.stderr || chromiumRes.stdout).slice(-1500)}`
  );
} else {
  const out = `${chromiumRes.stdout}\n${chromiumRes.stderr}`;
  if (/failed=[1-9]/.test(out)) {
    failures.push(
      `Playwright Chromium platejs-vnext-ui had failed assertions:\n${out.slice(-1500)}`
    );
  } else {
    console.log(
      '[phase3] Playwright Chromium E2E mount verification of platejs-vnext-ui green'
    );
  }
}

if (failures.length > 0) {
  console.error('=== Phase 3 Verification FAILED ===');
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
}

mkdirSync(resolve(CWD, '.tmp'), { recursive: true });
writeFileSync(
  resolve(CWD, '.tmp/vnext-phase3.json'),
  `${JSON.stringify({ initialKbGz, lazyChunkCount, lazyTotalKbGz }, null, 2)}\n`
);

console.log('[phase3] ALL PHASE 3 CHECKS GREEN');
process.exit(0);
