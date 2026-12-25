#!/usr/bin/env node
/** Production browser bundles and CPU/work-count checks for platejs. */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { resolveEsbuildStrict, resolveVnextLayout } from './vnext-esbuild.mjs';
import ratchet from './vnext-ratchet.json' with { type: 'json' };

const CWD = process.cwd();
export const { isFinalLayout, vnextRoot } = resolveVnextLayout(CWD);

const esbuild = resolveEsbuildStrict(CWD);
if (!esbuild) throw new Error('Could not resolve esbuild');

function bundleOptions({ code, external = [], nodePaths = [] }) {
  return {
    absWorkingDir: CWD,
    bundle: true,
    conditions: ['production', 'browser', 'module', 'import', 'default'],
    define: { 'process.env.NODE_ENV': '"production"' },
    external,
    format: 'esm',
    minify: true,
    nodePaths,
    platform: 'browser',
    stdin: { contents: code, loader: 'tsx', resolveDir: vnextRoot },
    target: 'es2022',
    write: false,
  };
}

async function measureEntry(entry) {
  const { metafile, outputFiles } = await esbuild.build({
    ...bundleOptions(entry),
    metafile: true,
    splitting: false,
  });
  if (outputFiles.length !== 1) {
    throw new Error(
      `${entry.name} expected one output, got ${outputFiles.length}`
    );
  }
  const { contents } = outputFiles[0];
  const retained = Object.entries(Object.values(metafile.outputs)[0].inputs)
    .filter(([, input]) => input.bytesInOutput > 0)
    .map(([path]) => path);
  const gzBytes = gzipSync(contents).length;
  const { name, maxKbGz } = entry;
  const kbGz = Number((gzBytes / 1024).toFixed(2));
  const ok = gzBytes <= maxKbGz * 1024;
  return { bytes: contents.length, gzBytes, kbGz, maxKbGz, name, ok, retained };
}

async function measureSplit(entry, entryPoints = []) {
  const { metafile, outputFiles } = await esbuild.build({
    ...bundleOptions(entry),
    entryPoints,
    metafile: true,
    outdir: resolve(CWD, '.tmp/vnext-split-check', entry.name),
    splitting: true,
  });
  const root = Object.keys(metafile.outputs).find(
    (path) => metafile.outputs[path].entryPoint === '<stdin>'
  );
  if (!root) throw new Error(`Missing split entry for ${entry.name}`);

  // A shared chunk is initial if any static path from the entry reaches it.
  const initial = new Set([root]);
  for (const path of initial) {
    for (const imp of metafile.outputs[path].imports) {
      if (!imp.external && imp.kind === 'import-statement') {
        initial.add(imp.path);
      }
    }
  }
  const outputs = new Map(
    outputFiles.map((file) => [
      relative(CWD, file.path).replaceAll('\\', '/'),
      file,
    ])
  );
  let initialGzBytes = 0;
  for (const path of initial) {
    const file = outputs.get(path);
    if (!file) {
      throw new Error(`Missing split output for ${entry.name}: ${path}`);
    }
    initialGzBytes += gzipSync(file.contents).length;
  }
  return { initialGzBytes, lazyChunks: outputs.size - initial.size };
}

// Match the named consumers in verify-milestone.mjs.
const waveAEntries = [
  {
    name: 'coreMin',
    code: `import { createEditor, compilePlugins, createDocumentSession } from './core/index.ts'; export { createEditor, compilePlugins, createDocumentSession };`,
  },
  {
    name: 'historyLinear',
    code: `import { HistoryPlugin } from './history/linear.ts'; export { HistoryPlugin };`,
  },
  {
    name: 'domMin',
    code: `import { createEditor, compilePlugins } from './core/index.ts'; import { mountEditor } from './dom/index.ts'; import { HistoryPlugin } from './history/linear.ts'; export { createEditor, compilePlugins, mountEditor, HistoryPlugin };`,
  },
  {
    name: 'reactMinPeer',
    code: `import { createEditor, compilePlugins } from './core/index.ts'; import { mountEditor } from './dom/index.ts'; import { Plate, PlateView } from './react/index.ts'; import { HistoryPlugin } from './history/linear.ts'; export { createEditor, compilePlugins, mountEditor, Plate, PlateView, HistoryPlugin };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    name: 'publicDom',
    code: `import { createEditor, BaseParagraphPlugin } from './subpaths/root/index.ts'; import { mountEditor } from './dom/index.ts'; export { createEditor, BaseParagraphPlugin, mountEditor };`,
  },
  {
    name: 'publicReactPeer',
    code: `import { createEditor, BaseParagraphPlugin } from './subpaths/root/index.ts'; import { EditorContent, Plate } from './subpaths/react/index.ts'; export { createEditor, BaseParagraphPlugin, EditorContent, Plate };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    name: 'editorRootPeer',
    budget: 'publicReactPeer',
    code: `import { createEditor, BaseParagraphPlugin } from './subpaths/root/index.ts'; import { EditorContent, EditorRoot } from './subpaths/react/index.ts'; export { createEditor, BaseParagraphPlugin, EditorContent, EditorRoot };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  // Charge the same budgets to public barrels and the paragraph harness.
  {
    name: 'historyBarrel',
    budget: 'historyLinear',
    code: `export { HistoryPlugin } from './history/index.ts';`,
  },
  {
    name: 'domParagraph',
    budget: 'domMin',
    code: `export { createEditor, compilePlugins } from './core/index.ts'; export { mountEditor } from './dom/index.ts'; export { HistoryPlugin } from './history/index.ts'; export { ParagraphPlugin } from './features/basic/index.ts';`,
  },
  {
    name: 'reactParagraphPeer',
    budget: 'reactMinPeer',
    code: `export { createEditor, compilePlugins } from './core/index.ts'; export { mountEditor } from './dom/index.ts'; export { Plate, PlateView } from './react/index.ts'; export { HistoryPlugin } from './history/index.ts'; export { ParagraphPlugin } from './features/basic/index.ts';`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
];

const hasReachableDynamicImport = (metaInputs, outMeta) => {
  const seen = new Set(Object.keys(outMeta?.inputs ?? {}));
  if (outMeta?.entryPoint) seen.add(outMeta.entryPoint);
  for (const current of seen) {
    const info = metaInputs?.[current];
    if (!info?.imports) continue;
    for (const imp of info.imports) {
      if (imp.kind === 'dynamic-import') return true;
      if (!imp.external && imp.path && metaInputs[imp.path]) {
        seen.add(imp.path);
      }
    }
  }
  return false;
};

export async function verifyWaveABundles(fail, { log = console.log } = {}) {
  const groups = new Map();
  for (const entry of waveAEntries) {
    const external = entry.external ?? [];
    const key = external.join('\0');
    let group = groups.get(key);
    if (!group) {
      group = { entries: [], external };
      groups.set(key, group);
    }
    group.entries.push(entry);
  }

  const measuredByName = new Map();
  let groupIndex = 0;
  await Promise.all(
    [...groups.values()].map(async (group) => {
      const idx = groupIndex;
      groupIndex += 1;
      const codeByName = new Map(
        group.entries.map((entry) => [entry.name, entry.code])
      );
      const entryPoints = Object.fromEntries(
        group.entries.map((entry) => [entry.name, `wavea:${entry.name}`])
      );
      try {
        const res = await esbuild.build({
          absWorkingDir: CWD,
          bundle: true,
          conditions: ['production', 'browser', 'module', 'import', 'default'],
          define: { 'process.env.NODE_ENV': '"production"' },
          entryPoints,
          external: group.external,
          format: 'esm',
          metafile: true,
          minify: true,
          outdir: resolve(CWD, '.tmp/vnext-wavea-batch', `g${idx}`),
          platform: 'browser',
          plugins: [
            {
              name: 'wavea-virtual-entries',
              setup(build) {
                build.onResolve({ filter: /^wavea:/ }, (args) => ({
                  namespace: 'wavea',
                  path: args.path.slice('wavea:'.length),
                }));
                build.onLoad({ filter: /.*/, namespace: 'wavea' }, (args) => ({
                  contents: codeByName.get(args.path),
                  loader: 'tsx',
                  resolveDir: vnextRoot,
                }));
              },
            },
          ],
          splitting: false,
          target: 'es2022',
          write: false,
        });

        const outputByRel = new Map(
          res.outputFiles.map((file) => [
            relative(CWD, file.path).replaceAll('\\', '/'),
            file,
          ])
        );
        const outMetaByName = new Map();
        for (const [outRel, outMeta] of Object.entries(
          res.metafile.outputs ?? {}
        )) {
          if (outMeta.entryPoint?.startsWith('wavea:')) {
            outMetaByName.set(outMeta.entryPoint.slice('wavea:'.length), {
              file: outputByRel.get(outRel),
              outMeta,
            });
          }
        }

        await Promise.all(
          group.entries.map(async (entry) => {
            const { name, budget = name } = entry;
            const maxKbGz = ratchet.maxGzipKiB[budget];
            const maxLazy = ratchet.maxLazyChunks[budget];
            const found = outMetaByName.get(name);
            if (!found?.file || !found.outMeta) {
              measuredByName.set(name, {
                error: new Error(`Missing batched output for ${name}`),
                name,
              });
              return;
            }
            const { contents } = found.file;
            const retained = Object.entries(found.outMeta.inputs ?? {})
              .filter(([, input]) => input.bytesInOutput > 0)
              .map(([path]) => path);
            const gzBytes = gzipSync(contents).length;
            const kbGz = Number((gzBytes / 1024).toFixed(2));
            const total = {
              bytes: contents.length,
              gzBytes,
              kbGz,
              maxKbGz,
              name,
              ok: gzBytes <= maxKbGz * 1024,
              retained,
            };
            const split = hasReachableDynamicImport(
              res.metafile.inputs,
              found.outMeta
            )
              ? await measureSplit(entry)
              : { initialGzBytes: gzBytes, lazyChunks: 0 };
            measuredByName.set(name, { maxKbGz, maxLazy, name, split, total });
          })
        );
      } catch (error) {
        for (const entry of group.entries) {
          measuredByName.set(entry.name, { error, name: entry.name });
        }
      }
    })
  );

  const results = waveAEntries.map((entry) => measuredByName.get(entry.name));

  for (const res of results) {
    if (res.error) {
      fail(`${res.name} bundle measurement failed: ${res.error.message}`);
      continue;
    }
    const { maxKbGz, maxLazy, name, split, total } = res;
    for (const path of total.retained) {
      if (
        /(?:^|\/)(?:view-stages\/[^/]+|dom\/input\/roots|cross-root-runtime|view-overlays|external-text-host|unmounted-boundary-runtime|legacy-renderers)\.tsx?$/u.test(
          path
        )
      ) {
        fail(`${name} retains optional view code from ${path}`);
      }
      if (
        /\/(?:history\/rebase|html\/(?:compiler|html-input|htmlDecode))\.tsx?$/u.test(
          path
        )
      ) {
        fail(`${name} retains optional editor code from ${path}`);
      }
    }
    const { initialGzBytes, lazyChunks } = split;
    const initial = (initialGzBytes / 1024).toFixed(2);
    log(
      `[vnext-bench] ${name} total=${total.kbGz} KiB gz initial=${initial} KiB gz cap=${maxKbGz} KiB gz lazyChunks=${lazyChunks}/${maxLazy}`
    );
    if (!total.ok) {
      fail(
        `${name} total closure ${total.gzBytes} B gz exceeds ${maxKbGz} KiB gz`
      );
    }
    if (initialGzBytes > maxKbGz * 1024) {
      fail(
        `${name} split initial ${initialGzBytes} B gz exceeds ${maxKbGz} KiB gz`
      );
    }
    if (!(lazyChunks <= maxLazy)) {
      fail(`${name} emitted ${lazyChunks} lazy chunks, maximum ${maxLazy}`);
    }
  }
}

if (import.meta.main) {
  const phaseIdx = process.argv.indexOf('--phase');
  const PHASE = phaseIdx !== -1 ? process.argv[phaseIdx + 1] : 'all';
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

  await verifyWaveABundles((message) => failures.push(message));

  for (const c of checks) {
    const m = await measureEntry(c);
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

  // Keep the table and Markdown chunks in the boot benchmark's shared graph.
  const { initialGzBytes } = await measureSplit(
    {
      name: 'boot',
      code: `import { createEditor } from './core/index.ts';
      import { mountEditor } from './dom/index.ts';
      export const boot = (host: HTMLElement) => {
        const ed = createEditor({ plugins: [], value: [{ children: [{ text: 'hi' }], type: 'paragraph' }] });
        const m = mountEditor(host, ed);
        return { ed, m };
      };`,
    },
    [
      resolve(vnextRoot, 'features/table/index.ts'),
      resolve(vnextRoot, 'markdown/index.ts'),
    ]
  );
  const initialKbGz = (initialGzBytes / 1024).toFixed(2);
  console.log(`[vnext-bench] code-split static-initial=${initialKbGz} KB gz`);
  if (initialGzBytes > 40 * 1024) {
    failures.push(
      `Code-split static-initial bundle exceeded 40 KB gz: ${initialKbGz} KB gz`
    );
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
      failures.push(
        `docSwitch2500 regression: ${cpu.docSwitch2500Ms}ms > 500ms`
      );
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
}
