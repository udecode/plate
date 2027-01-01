import { relative, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { resolveEsbuildStrict, resolveVnextLayout } from './vnext-esbuild.mjs';
import ratchet from './vnext-ratchet.json' with { type: 'json' };

const CWD = process.cwd();
export const { isFinalLayout, vnextRoot } = resolveVnextLayout(CWD);

let cachedEsbuild = null;
const getEsbuild = () => {
  if (cachedEsbuild) return cachedEsbuild;
  const resolved = resolveEsbuildStrict(CWD);
  if (!resolved) throw new Error('Could not resolve esbuild');
  cachedEsbuild = resolved;
  return cachedEsbuild;
};

export function bundleOptions({ code, external = [], nodePaths = [] }) {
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

export async function measureEntry(entry) {
  const { metafile, outputFiles } = await getEsbuild().build({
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

export async function measureSplit(entry, entryPoints = []) {
  const { metafile, outputFiles } = await getEsbuild().build({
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
    code: `import { HistoryPlugin } from './history/index.ts'; export { HistoryPlugin };`,
  },
  {
    name: 'domMin',
    code: `import { createEditor, compilePlugins } from './core/index.ts'; import { mountEditor } from './dom/index.ts'; import { HistoryPlugin } from './history/index.ts'; export { createEditor, compilePlugins, mountEditor, HistoryPlugin };`,
  },
  {
    name: 'reactMinPeer',
    code: `import { createEditor, compilePlugins } from './core/index.ts'; import { mountEditor } from './dom/index.ts'; import { Plate, PlateView } from './react/index.ts'; import { HistoryPlugin } from './history/index.ts'; export { createEditor, compilePlugins, mountEditor, Plate, PlateView, HistoryPlugin };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    name: 'publicDom',
    code: `import { createEditor, ParagraphPlugin } from './subpaths/root/index.ts'; import { mountEditor } from './dom/index.ts'; export { createEditor, ParagraphPlugin, mountEditor };`,
  },
  {
    name: 'publicReactPeer',
    code: `import { createEditor, ParagraphPlugin } from './subpaths/root/index.ts'; import { Plate, PlateView } from './react/index.ts'; export { createEditor, ParagraphPlugin, Plate, PlateView };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    name: 'editorRootPeer',
    code: `import { createEditor, ParagraphPlugin } from './subpaths/root/index.ts'; import { EditorRoot, PlateView } from './react/index.ts'; export { createEditor, ParagraphPlugin, EditorRoot, PlateView };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    name: 'platejsReactCreateEditorPeer',
    code: `import { createEditor, ParagraphPlugin, Plate, PlateView } from './react/index.ts'; export { createEditor, ParagraphPlugin, Plate, PlateView };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    name: 'platejsReactEditorRootPeer',
    code: `import { createEditor, EditorRoot, ParagraphPlugin, PlateView } from './react/index.ts'; export { createEditor, EditorRoot, ParagraphPlugin, PlateView };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    allowNodeView: true,
    name: 'platejsReactCustomComponentPeer',
    code: `import React from 'react'; import { createEditor, nodeView, ParagraphPlugin, Plate, PlateView } from './react/index.ts'; const CustomP = (props: any) => React.createElement('p', props.attributes, props.children); export const App = () => { const editor = createEditor({ plugins: [ParagraphPlugin, nodeView({ component: CustomP, hydrate: 'eager', type: ParagraphPlugin.key })] }); return React.createElement(Plate, { editor }, React.createElement(PlateView)); };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    allowNodeView: true,
    name: 'platejsReactListPluginPeer',
    code: `import React from 'react'; import { createEditor, ListPlugin, ParagraphPlugin, Plate, PlateView } from './react/index.ts'; export const App = () => { const editor = createEditor({ plugins: [ParagraphPlugin, ListPlugin] }); return React.createElement(Plate, { editor }, React.createElement(PlateView)); };`,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    allowNodeView: true,
    name: 'platejsReactCommentsPluginPeer',
    code: `import React from 'react'; import { CommentsPlugin } from './features/comments/react/index.ts'; import { createEditor, ParagraphPlugin, Plate, PlateView } from './react/index.ts'; export const App = () => { const editor = createEditor({ plugins: [ParagraphPlugin, CommentsPlugin] }); return React.createElement(Plate, { editor }, React.createElement(PlateView)); };`,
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
  {
    name: 'sync',
    code: `export * from './sync/index.ts';`,
  },
  {
    name: 'syncE2ee',
    code: `export * from './sync/e2ee/index.ts';`,
  },
  {
    name: 'e2eeVault',
    code: `export * from './e2ee-vault/index.ts';`,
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
        const res = await getEsbuild().build({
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
            const maxKbGz = entry.maxGzipKiB ?? ratchet.maxGzipKiB[budget];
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
            const retainedEntries = Object.entries(
              found.outMeta.inputs ?? {}
            ).filter(([, input]) => input.bytesInOutput > 0);
            const retained = retainedEntries.map(([path]) => path);
            const topInputs = retainedEntries
              .sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput)
              .slice(0, 5)
              .map(
                ([path, input]) =>
                  `${path} (${(input.bytesInOutput / 1024).toFixed(1)} KiB raw)`
              );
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
              topInputs,
            };
            const split = hasReachableDynamicImport(
              res.metafile.inputs,
              found.outMeta
            )
              ? await measureSplit(entry)
              : { initialGzBytes: gzBytes, lazyChunks: 0 };
            measuredByName.set(name, {
              allowNodeView: Boolean(entry.allowNodeView),
              maxKbGz,
              maxLazy,
              name,
              split,
              total,
            });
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
    const { allowNodeView, maxKbGz, maxLazy, name, split, total } = res;
    for (const path of total.retained) {
      const optPattern = allowNodeView
        ? /(?:^|\/)(?:view-stages\/[^/]+|dom\/input\/roots|cross-root-runtime|view-overlays|external-text-host|unmounted-boundary-runtime|legacy-renderers|node-wrappers|table-view(?:\.internal)?|external-drop|react\/decorations|dom\/decoration-compiler)\.tsx?$/u
        : /(?:^|\/)(?:view-stages\/[^/]+|dom\/input\/roots|cross-root-runtime|view-overlays|external-text-host|unmounted-boundary-runtime|legacy-renderers|node-wrappers|node-slots|table-view(?:\.internal)?|external-drop|react\/decorations|dom\/decoration-compiler)\.tsx?$/u;
      if (optPattern.test(path)) {
        fail(`${name} retains optional view code from ${path}`);
      }
      if (/\/html\/(?:compiler|html-input|htmlDecode)\.tsx?$/u.test(path)) {
        fail(`${name} retains optional editor code from ${path}`);
      }
    }
    const { initialGzBytes, lazyChunks } = split;
    const initial = (initialGzBytes / 1024).toFixed(2);
    log(
      `[vnext-bench] ${name} total=${total.kbGz} KiB gz initial=${initial} KiB gz cap=${maxKbGz} KiB gz lazyChunks=${lazyChunks}/${maxLazy}`
    );
    if (!total.ok) {
      const breakdown =
        total.topInputs?.length > 0
          ? ` [top raw inputs: ${total.topInputs.join(', ')}]`
          : '';
      fail(
        `${name} total closure ${total.gzBytes} B gz exceeds ${maxKbGz} KiB gz${breakdown}`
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
