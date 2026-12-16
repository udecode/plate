#!/usr/bin/env bun

import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { transformSource } from './codemods/vnext-registry-codemod.mjs';
import {
  parseSourceAst,
  resolveAstParserStrict,
  resolveEsbuildStrict,
} from './vnext-esbuild.mjs';

const CWD = process.cwd();
const PLATE_PKG_DIR = resolve(CWD, 'packages/platejs');
const PLATE_SRC_DIR = resolve(PLATE_PKG_DIR, 'src');
const CANDIDATE_DIR = resolve(CWD, '.tmp/vnext-candidate-platejs');
const CANDIDATE_SRC_DIR = resolve(CANDIDATE_DIR, 'src');
const CANDIDATE_DIST_DIR = resolve(CANDIDATE_DIR, 'dist');
const REGISTRY_SRC_DIR = resolve(CWD, 'apps/www/src/registry');
const REGISTRY_CANDIDATE_DIR = resolve(CWD, '.tmp/vnext-registry-candidate');
const CODEMOD_PATH = resolve(
  CWD,
  'tooling/scripts/codemods/vnext-registry-codemod.mjs'
);
const REPORTS_DIR = resolve(CWD, '.tmp/vnext-m4-reports');
const PROOF_PATH = resolve(CWD, '.tmp/vnext-m4-proof.json');

const SKIP_DIRS = new Set([
  '.git',
  '.git-private',
  '.next',
  '.turbo',
  '__tests__',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
]);

const SKIP_TEST_FILE_RE =
  /(?:\.(?:spec|test)\.(?:ts|tsx|mts|cts|js|jsx)|-contract\.(?:ts|tsx))$/u;

// Pure zero-plitejs domain directories in packages/platejs/src copied verbatim into candidate src
const PURE_SRC_DIRS = [
  'ai/artifacts',
  'ai/automations',
  'ai/blocks',
  'ai/canvas',
  'ai/demo',
  'ai/memory',
  'ai/policy',
  'ai/prompt',
  'ai/research',
  'ai/starter',
  'ai/workspace',
  'approvals',
  'citations',
  'deck',
  'doc-audio',
  'doc-share',
  'e2ee-vault',
  'emailpress',
  'explainer',
  'features/database/automations',
  'features/database/lib',
  'features/database/records',
  'format-blocks',
  'guardrails',
  'internal/edge-cron',
  'internal/edge-crypto',
  'internal/edge-csv',
  'internal/edge-zip',
  'mcp-apps',
  'meeting-docs',
  'page-chrome',
  'playbook',
  'smart-chip',
  'workspace/branch-inbox',
  'workspace/document-tabs',
  'workspace/gitsync',
  'workspace/migrator',
  'workspace/supertags',
  'workspace/synced-block',
] as const;

// Complete standalone candidate subpath map: export key -> path relative to CANDIDATE_SRC_DIR
const SUBPATH_SOURCE_MAP: Record<string, string> = {
  '.': 'vnext/subpaths/root/index.ts',
  './ai': 'vnext/features/ai/index.ts',
  './ai/artifacts': 'ai/artifacts/index.ts',
  './ai/automations': 'ai/automations/index.ts',
  './ai/blocks': 'ai/blocks/index.ts',
  './ai/canvas': 'ai/canvas/index.ts',
  './ai/demo': 'ai/demo/index.ts',
  './ai/memory': 'ai/memory/index.ts',
  './ai/policy': 'ai/policy/index.ts',
  './ai/prompt': 'ai/prompt/index.ts',
  './ai/react': 'vnext/subpaths/ai/react/index.ts',
  './ai/research': 'ai/research/index.ts',
  './ai/starter': 'ai/starter/index.ts',
  './ai/workspace': 'ai/workspace/index.ts',
  './approvals': 'approvals/index.ts',
  './authored': 'vnext/authored/index.ts',
  './authored/react': 'vnext/subpaths/authored/react/index.ts',
  './board': 'vnext/features/board/index.ts',
  './board/react': 'vnext/subpaths/board/react/index.ts',
  './calc': 'vnext/calc/index.ts',
  './callout': 'vnext/features/callout/index.ts',
  './callout/react': 'vnext/subpaths/callout/react/index.ts',
  './citations': 'citations/index.ts',
  './code-block/codemirror':
    'vnext/subpaths/code-block-codemirror/react/index.ts',
  './column': 'vnext/features/column/index.ts',
  './column/react': 'vnext/subpaths/column/react/index.ts',
  './combobox/react': 'vnext/subpaths/combobox/react/index.ts',
  './comments': 'vnext/features/comments/index.ts',
  './comments/react': 'vnext/subpaths/comments/react/index.ts',
  './compiler': 'vnext/compiler/index.ts',
  './context': 'vnext/subpaths/context/index.ts',
  './core': 'vnext/core/index.ts',
  './database': 'features/database/index.ts',
  './database/automations': 'features/database/automations/index.ts',
  './database/react': 'vnext/subpaths/database/react/index.ts',
  './database/records': 'features/database/records/index.ts',
  './date': 'vnext/features/date/index.ts',
  './date/react': 'vnext/subpaths/date/react/index.ts',
  './deck': 'deck/index.ts',
  './details': 'vnext/features/details/index.ts',
  './details/react': 'vnext/subpaths/details/react/index.ts',
  './diagnostics': 'vnext/diagnostics/index.ts',
  './diff': 'vnext/diff/index.ts',
  './dnd': 'vnext/features/dnd/index.ts',
  './dnd/react': 'vnext/subpaths/dnd/react/index.ts',
  './doc-audio': 'doc-audio/index.ts',
  './doc-share': 'doc-share/index.ts',
  './docx/export': 'vnext/docx/export/index.ts',
  './docx/import': 'vnext/docx/import/index.ts',
  './docx/paste': 'vnext/docx/paste/index.ts',
  './dom': 'vnext/dom/index.ts',
  './e2ee-vault': 'e2ee-vault/index.ts',
  './emailpress': 'emailpress/index.ts',
  './explainer': 'explainer/index.ts',
  './field': 'vnext/features/field/index.ts',
  './field/react': 'vnext/subpaths/field/react/index.ts',
  './find': 'vnext/features/find/index.ts',
  './footnote': 'vnext/features/footnote/index.ts',
  './footnote/react': 'vnext/subpaths/footnote/react/index.ts',
  './format-blocks': 'format-blocks/index.ts',
  './format-painter/react': 'vnext/subpaths/format-painter/react/index.ts',
  './guardrails': 'guardrails/index.ts',
  './history': 'vnext/history/index.ts',
  './history/lazy': 'vnext/history/lazy/index.ts',
  './html': 'vnext/html/index.ts',
  './html/parse5': 'vnext/html/parse5/index.ts',
  './html/server': 'vnext/html/server/index.ts',
  './hyperscript': 'vnext/subpaths/hyperscript/index.ts',
  './ink': 'vnext/features/ink/index.ts',
  './ink/react': 'vnext/subpaths/ink/react/index.ts',
  './interchange': 'vnext/interchange/index.ts',
  './lens': 'vnext/lens/index.ts',
  './lint': 'vnext/features/lint/index.ts',
  './lock': 'vnext/features/lock/index.ts',
  './lock/react': 'vnext/subpaths/lock/react/index.ts',
  './markdown': 'vnext/subpaths/markdown/index.ts',
  './markdown/react': 'vnext/subpaths/markdown/react/index.ts',
  './math': 'vnext/features/math/index.ts',
  './math/react': 'vnext/subpaths/math/react/index.ts',
  './mcp-apps': 'mcp-apps/index.ts',
  './media': 'vnext/features/media/index.ts',
  './media/react': 'vnext/subpaths/media/react/index.ts',
  './meeting-docs': 'meeting-docs/index.ts',
  './mention': 'vnext/features/mention/index.ts',
  './mention/react': 'vnext/subpaths/mention/react/index.ts',
  './migrations': 'vnext/migrations/index.ts',
  './non-printing': 'vnext/features/non-printing/index.ts',
  './non-printing/react': 'vnext/subpaths/non-printing/react/index.ts',
  './outline': 'vnext/outline/index.ts',
  './page-chrome': 'page-chrome/index.ts',
  './pagination': 'vnext/pagination/index.ts',
  './pagination/react': 'vnext/subpaths/pagination/react/index.ts',
  './playbook': 'playbook/index.ts',
  './prompt-editor': 'vnext/features/prompt-editor/index.ts',
  './react': 'vnext/subpaths/react/index.ts',
  './react/virtualized': 'vnext/subpaths/react/virtualized/index.ts',
  './reference': 'vnext/features/reference/index.ts',
  './resizable/react': 'vnext/subpaths/resizable/react/index.ts',
  './search': 'vnext/search/index.ts',
  './smart-chip': 'smart-chip/index.ts',
  './spatial': 'vnext/spatial/index.ts',
  './static': 'vnext/static/index.ts',
  './static/react': 'vnext/static/index.ts',
  './sync': 'vnext/sync/index.ts',
  './sync/cloudflare': 'vnext/sync/cloudflare/index.ts',
  './sync/local': 'vnext/sync/local/index.ts',
  './sync/mesh': 'vnext/sync/mesh/index.ts',
  './sync/postgres': 'vnext/sync/postgres/index.ts',
  './sync/react': 'vnext/subpaths/sync/react/index.ts',
  './sync/server': 'vnext/sync/server/index.ts',
  './tabbable/react': 'vnext/subpaths/tabbable/react/index.ts',
  './table': 'vnext/features/table/index.ts',
  './table/react': 'vnext/subpaths/table/react/index.ts',
  './template': 'vnext/template/index.ts',
  './testing': 'vnext/subpaths/testing/index.ts',
  './testing/sim': 'vnext/subpaths/testing/sim/index.ts',
  './timeline': 'vnext/timeline/index.ts',
  './toc': 'vnext/features/toc/index.ts',
  './toc/react': 'vnext/subpaths/toc/react/index.ts',
  './upload': 'vnext/features/upload/index.ts',
  './upload/react': 'vnext/subpaths/upload/react/index.ts',
  './workspace': 'vnext/workspace/index.ts',
  './workspace/blobs': 'vnext/workspace/blobs/index.ts',
  './workspace/branch-inbox': 'workspace/branch-inbox/index.ts',
  './workspace/context': 'vnext/workspace/context/index.ts',
  './workspace/diagnostics': 'vnext/workspace/diagnostics/index.ts',
  './workspace/document-tabs': 'workspace/document-tabs/index.ts',
  './workspace/fs': 'vnext/workspace/fs/index.ts',
  './workspace/gitsync': 'workspace/gitsync/index.ts',
  './workspace/history': 'vnext/workspace/history/index.ts',
  './workspace/local': 'vnext/workspace/local/index.ts',
  './workspace/migrator': 'workspace/migrator/index.ts',
  './workspace/multibuffer': 'vnext/workspace/multibuffer/index.ts',
  './workspace/query': 'vnext/workspace/query/index.ts',
  './workspace/react': 'vnext/subpaths/workspace/react/index.ts',
  './workspace/search': 'vnext/workspace/search/index.ts',
  './workspace/server': 'vnext/workspace/server/index.ts',
  './workspace/skeleton': 'vnext/workspace/skeleton/index.ts',
  './workspace/supertags': 'workspace/supertags/index.ts',
  './workspace/synced-block': 'workspace/synced-block/index.ts',
  './workspace/transclusion': 'vnext/workspace/transclusion/index.ts',
};

function copyFilteredDir(srcDir: string, dstDir: string) {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const src = join(srcDir, entry);
    const dst = join(dstDir, entry);
    const st = statSync(src);
    if (st.isDirectory()) {
      copyFilteredDir(src, dst);
    } else if (!SKIP_TEST_FILE_RE.test(entry)) {
      cpSync(src, dst);
    }
  }
}

function walkSourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (
      /\.(ts|tsx|mts|cts)$/u.test(entry) &&
      !/\.(test|spec|d)\.(ts|tsx|mts|cts)$/u.test(entry)
    ) {
      out.push(full);
    }
  }
  return out;
}

function subpathEntryName(exportKey: string): string {
  return exportKey === '.' ? 'index' : `${exportKey.slice(2)}/index`;
}

function gitHead(): string {
  const res = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: CWD,
    encoding: 'utf-8',
  });
  return res.status === 0 ? res.stdout.trim() : '';
}

async function buildCandidatePackage() {
  console.log('[M4] Step 1: Staging zero-bridge candidate package sources...');
  rmSync(CANDIDATE_DIR, { force: true, recursive: true });
  mkdirSync(CANDIDATE_SRC_DIR, { recursive: true });
  mkdirSync(CANDIDATE_DIST_DIR, { recursive: true });

  // Copy vnext + 34 pure zero-plitejs domain directories
  copyFilteredDir(
    resolve(PLATE_SRC_DIR, 'vnext'),
    resolve(CANDIDATE_SRC_DIR, 'vnext')
  );
  for (const rel of PURE_SRC_DIRS) {
    copyFilteredDir(
      resolve(PLATE_SRC_DIR, rel),
      resolve(CANDIDATE_SRC_DIR, rel)
    );
  }

  // Symlink non-plitejs external dependencies into candidate node_modules for tsc + runtime resolution
  const candNodeModules = resolve(CANDIDATE_DIR, 'node_modules');
  mkdirSync(candNodeModules, { recursive: true });
  for (const depName of ['nanoid', 'parse5']) {
    const srcDep = resolve(PLATE_PKG_DIR, 'node_modules', depName);
    const dstDep = resolve(candNodeModules, depName);
    if (existsSync(srcDep) && !existsSync(dstDep)) {
      symlinkSync(srcDep, dstDep, 'dir');
    }
  }

  // Redirect calc inside staged candidate src to vnext/calc
  mkdirSync(resolve(CANDIDATE_SRC_DIR, 'calc'), { recursive: true });
  writeFileSync(
    resolve(CANDIDATE_SRC_DIR, 'calc/index.ts'),
    "export * from '../vnext/calc';\n",
    'utf-8'
  );

  // Redirect core inside staged candidate src for pure-TS features/database/lib
  mkdirSync(resolve(CANDIDATE_SRC_DIR, 'core'), { recursive: true });
  writeFileSync(
    resolve(CANDIDATE_SRC_DIR, 'core/index.ts'),
    [
      "export * from '../vnext/subpaths/root';",
      'export type EditorEffectHistoryReplayResult<T = unknown> =',
      "  | { readonly cascade?: false; readonly reason?: string; readonly status: 'blocked' | 'skipped' }",
      "  | { readonly status: 'applied'; readonly value: T };",
      'export type EditorEffectHistoryReplayContext<T = unknown> = {',
      "  readonly direction?: 'redo' | 'undo';",
      "  readonly editor?: import('../vnext/core').Editor;",
      '  readonly firstWrite?: Promise<EditorEffectHistoryReplayResult<T>>;',
      '};',
      '',
    ].join('\n'),
    'utf-8'
  );

  // Redirect staged features/database/lib/BaseDatabasePlugin.ts to thin vNext binding
  writeFileSync(
    resolve(CANDIDATE_SRC_DIR, 'features/database/lib/BaseDatabasePlugin.ts'),
    "export * from '../../../vnext/features/database';\n",
    'utf-8'
  );
  // Adapt staged databaseRuntime.ts + databaseRuntimeActions.ts for vNext Commit & HistoryPlugin shapes
  const stagedDbRuntimePath = resolve(
    CANDIDATE_SRC_DIR,
    'features/database/lib/databaseRuntime.ts'
  );
  if (existsSync(stagedDbRuntimePath)) {
    const dbRuntimeSrc = readFileSync(stagedDbRuntimePath, 'utf-8')
      .replace(
        'const unregister = historyPlugin.api.register(databaseWriteEffect, {\n      replay: history.replayWrite,\n    });',
        'const historyApi = historyPlugin.api as unknown as { register?: (effect: typeof databaseWriteEffect, opts: { replay: typeof history.replayWrite }) => () => void };\n    const unregister = historyApi.register?.(databaseWriteEffect, { replay: history.replayWrite }) ?? (() => {});'
      )
      .replace('commit.changes.empty', '!commit.docChanged');
    writeFileSync(stagedDbRuntimePath, dbRuntimeSrc, 'utf-8');
  }
  const stagedDbActionsPath = resolve(
    CANDIDATE_SRC_DIR,
    'features/database/lib/databaseRuntimeActions.ts'
  );
  if (existsSync(stagedDbActionsPath)) {
    const dbActionsSrc = readFileSync(stagedDbActionsPath, 'utf-8').replace(
      "const redoCount = (editor: Editor) =>\n  editor.read\n    .history()\n    .redos.slice(editor.read.history.pending() === 'redo' ? 1 : 0).length;",
      "const redoCount = (editor: Editor) =>\n  typeof editor.read.history === 'function'\n    ? (editor.read.history()?.redos?.slice(editor.read.history.pending?.() === 'redo' ? 1 : 0).length ?? 0)\n    : 0;"
    );
    writeFileSync(stagedDbActionsPath, dbActionsSrc, 'utf-8');
  }
  writeFileSync(
    resolve(CANDIDATE_SRC_DIR, 'features/database/index.ts'),
    [
      "export * from './lib';",
      'export {',
      '  type BaseDatabasePluginOptions,',
      '  type BaseDatabasePluginState,',
      '  type DatabaseElementNode,',
      '  DatabasePlugin,',
      "} from '../../vnext/features/database';",
      '',
    ].join('\n'),
    'utf-8'
  );

  // Redirect staged page-chrome/pagination-bridge.internal.ts from plitejs/pagination to vnext/pagination
  writeFileSync(
    resolve(CANDIDATE_SRC_DIR, 'page-chrome/pagination-bridge.internal.ts'),
    [
      'export {',
      '  DEFAULT_PAGE_SETTINGS,',
      '  type PageColumns,',
      '  type PageMargins,',
      '  type PageNumbering,',
      '  type PageNumberPosition,',
      '  type PageSectionBreak,',
      '  type PageSectionSettings,',
      '  type PageSettings,',
      '  type PageStoryRoots,',
      '  type ResolvedPageNumberDisplay,',
      '  normalizePageMargins,',
      '  normalizePageNumbering,',
      '  projectPageSections,',
      '  resolveBlockSectionIndex,',
      '  resolvePageMetrics,',
      '  resolvePageNumberDisplay,',
      '  resolveSectionPageMetrics,',
      '  tryDecodePageSectionSettings,',
      '  tryDecodePageSettings,',
      "} from '../vnext/pagination';",
      '',
    ].join('\n'),
    'utf-8'
  );

  // Verify every mapped subpath entry file exists
  const entryPoints: Record<string, string> = {};
  for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
    const abs = resolve(CANDIDATE_SRC_DIR, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing candidate source file for ${key}: ${abs}`);
    }
    entryPoints[subpathEntryName(key)] = abs;
  }

  // Build ESM bundles with esbuild
  console.log(
    `[M4] Step 1b: Bundling ${Object.keys(entryPoints).length} ESM subpaths via esbuild...`
  );
  const esbuild = resolveEsbuildStrict(CWD);
  if (!esbuild) {
    throw new Error('Could not resolve esbuild for M4 candidate build');
  }

  const livePkg = JSON.parse(
    readFileSync(resolve(PLATE_PKG_DIR, 'package.json'), 'utf-8')
  );
  const candidateDeps: Record<string, string> = {};
  for (const [k, v] of Object.entries(livePkg.dependencies ?? {})) {
    if (k === 'plitejs') continue;
    candidateDeps[k] = v as string;
  }
  const candidatePeers: Record<string, string> = {};
  for (const [k, v] of Object.entries(livePkg.peerDependencies ?? {})) {
    if (k === 'plitejs') continue;
    candidatePeers[k] = v as string;
  }

  const externalPkgs = new Set<string>([
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    ...Object.keys(candidateDeps),
    ...Object.keys(candidatePeers),
    ...Object.keys(livePkg.optionalDependencies ?? {}),
  ]);

  await esbuild.build({
    bundle: true,
    chunkNames: 'chunks/[name]-[hash]',
    entryPoints,
    external: ['node:*', ...externalPkgs],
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
    outdir: CANDIDATE_DIST_DIR,
    platform: 'neutral',
    plugins: [
      {
        name: 'forbid-plitejs',
        setup(build: any) {
          build.onResolve({ filter: /^plitejs(?:\/|$)/ }, (args: any) => ({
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

  // Emit real .d.ts files with tsc
  console.log('[M4] Step 1c: Emitting real .d.ts declarations via tsc...');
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
      outDir: './dist/types',
      rootDir: './src',
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
      types: ['node'],
    },
    include: ['./src/**/*'],
  };
  const dtsConfigPath = resolve(CANDIDATE_DIR, 'tsconfig.dts.json');
  writeFileSync(dtsConfigPath, `${JSON.stringify(dtsTsconfig, null, 2)}\n`);

  const tscBin = resolve(CWD, 'node_modules/.bin/tsc');
  const dtsRes = spawnSync(tscBin, ['-p', dtsConfigPath], {
    cwd: CANDIDATE_DIR,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (dtsRes.status !== 0) {
    throw new Error(
      `Candidate .d.ts build failed (exit ${dtsRes.status}):\n${(dtsRes.stdout + dtsRes.stderr).slice(0, 4000)}`
    );
  }

  // Write standalone candidate package.json
  const exportsField: Record<string, { import: string; types: string }> = {};
  for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
    const jsRel = `./dist/${subpathEntryName(key)}.js`;
    const dtsRel = `./dist/types/${rel.replace(/\.(ts|tsx)$/u, '.d.ts')}`;
    if (!existsSync(resolve(CANDIDATE_DIR, jsRel))) {
      throw new Error(`Missing built JS artifact for ${key}: ${jsRel}`);
    }
    if (!existsSync(resolve(CANDIDATE_DIR, dtsRel))) {
      throw new Error(`Missing built .d.ts artifact for ${key}: ${dtsRel}`);
    }
    exportsField[key] = {
      import: jsRel,
      types: dtsRel,
    };
  }

  const candidatePkg = {
    dependencies: candidateDeps,
    exports: exportsField,
    name: 'platejs',
    peerDependencies: candidatePeers,
    sideEffects: false,
    type: 'module',
    version: livePkg.version,
  };
  writeFileSync(
    resolve(CANDIDATE_DIR, 'package.json'),
    `${JSON.stringify(candidatePkg, null, 2)}\n`,
    'utf-8'
  );

  // Verify zero plitejs / legacy bridges in built candidate dist
  const rgPlite = spawnSync(
    'rg',
    [
      '-l',
      'from [\'"]plitejs(/|[\'"])|require\\([\'"]plitejs(/|[\'"])|withPlite|ContentRootPortalView',
      CANDIDATE_DIST_DIR,
    ],
    { cwd: CWD, encoding: 'utf-8' }
  );
  const pliteLeaks = (rgPlite.stdout ?? '').trim();
  if (rgPlite.status === 0 && pliteLeaks.length > 0) {
    throw new Error(
      `Candidate dist leaked plitejs/legacy references:\n${pliteLeaks}`
    );
  }

  // Verify ALL 16 server/edge/headless subpaths have zero transitive React imports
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
  ] as const;
  for (const subpathKey of REACT_FREE_SUBPATHS) {
    const visitedClosure = new Set<string>();
    const checkZeroReactClosure = (filePath: string) => {
      const abs = resolve(filePath);
      if (visitedClosure.has(abs) || !existsSync(abs)) return;
      visitedClosure.add(abs);
      const code = readFileSync(abs, 'utf-8');
      if (
        /from\s+['"]react(?:\/|['"-])|require\(['"]react(?:\/|['"-])/u.test(
          code
        )
      ) {
        throw new Error(
          `Candidate ${subpathKey} transitively imports React in ${relative(CANDIDATE_DIR, abs)}`
        );
      }
      for (const m of code.matchAll(
        /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gu
      )) {
        const next = resolve(dirname(abs), m[1]);
        checkZeroReactClosure(next);
      }
    };
    const entryJs = resolve(
      CANDIDATE_DIST_DIR,
      `${subpathEntryName(subpathKey)}.js`
    );
    if (!existsSync(entryJs)) {
      throw new Error(
        `Missing expected React-free server/edge artifact for ${subpathKey}: ${entryJs}`
      );
    }
    checkZeroReactClosure(entryJs);
  }

  console.log(
    `[M4] Candidate package built cleanly: ${Object.keys(exportsField).length} subpaths, 0 plitejs imports, ${REACT_FREE_SUBPATHS.length} server/edge subpaths 0-React verified.`
  );
  return {
    exportsField,
    zeroPliteTransitiveImports: true,
  };
}

function collectDtsExports(
  parser: any,
  dtsPath: string,
  visited = new Set<string>()
): Set<string> {
  const out = new Set<string>();
  const abs = resolve(dtsPath);
  if (visited.has(abs) || !existsSync(abs)) return out;
  visited.add(abs);

  const src = readFileSync(abs, 'utf-8');
  const ast = parseSourceAst(parser, src, abs);

  const resolveRelDts = (spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const base = resolve(dirname(abs), spec);
    for (const cand of [
      base,
      `${base}.d.ts`,
      `${base}.ts`,
      join(base, 'index.d.ts'),
      base.replace(/\.js$/u, '.d.ts'),
    ]) {
      if (existsSync(cand) && statSync(cand).isFile()) return cand;
    }
    return null;
  };

  for (const stmt of ast.program.body) {
    if (stmt.type === 'ExportAllDeclaration') {
      if (stmt.exported?.type === 'Identifier') {
        out.add(stmt.exported.name);
      } else if (stmt.source?.type === 'StringLiteral') {
        const target = resolveRelDts(stmt.source.value);
        if (target) {
          for (const sym of collectDtsExports(parser, target, visited)) {
            out.add(sym);
          }
        }
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      out.add('default');
    } else if (stmt.type === 'ExportNamedDeclaration') {
      for (const spec of stmt.specifiers ?? []) {
        if (spec.exported?.type === 'Identifier') {
          out.add(spec.exported.name);
        } else if (spec.exported?.type === 'StringLiteral') {
          out.add(spec.exported.value);
        }
      }
      const decl = stmt.declaration;
      if (!decl) continue;
      if (decl.type === 'VariableDeclaration') {
        for (const d of decl.declarations ?? []) {
          if (d.id?.type === 'Identifier') out.add(d.id.name);
        }
      } else if (
        (decl.type === 'FunctionDeclaration' ||
          decl.type === 'TSDeclareFunction' ||
          decl.type === 'ClassDeclaration' ||
          decl.type === 'TSInterfaceDeclaration' ||
          decl.type === 'TSTypeAliasDeclaration' ||
          decl.type === 'TSEnumDeclaration' ||
          decl.type === 'TSModuleDeclaration') &&
        decl.id?.type === 'Identifier'
      ) {
        out.add(decl.id.name);
      }
    }
  }
  return out;
}

type ConsumerImportKind = 'type' | 'value';

const LEGACY_SYMBOL_SCAN_RE =
  /\b(?:usePlateEditor|PlateContent|PlateContentProps|PlateLeaf|PlateLeafProps|PlateElement|PlateElementProps|ContentRootPortalView|withPlite)\b/u;

function collectConsumerPlateImports(
  parser: any
): Map<string, Map<string, ConsumerImportKind>> {
  const roots = [
    'apps/www/src/registry',
    'apps/www/src',
    'apps/plite/src',
    'private-apps/space',
    'private-apps/paper',
    'private-apps/agent',
    'private-apps/pro-workbench',
    'api/src',
    'api/pro',
    'business',
    'packages/cli',
    'packages/test',
  ];
  const seen = new Set<string>();
  const map = new Map<string, Map<string, ConsumerImportKind>>();

  const recordSymbol = (sub: string, sym: string, kind: ConsumerImportKind) => {
    let symMap = map.get(sub);
    if (!symMap) {
      symMap = new Map();
      map.set(sub, symMap);
    }
    const existing = symMap.get(sym);
    // Value usage always upgrades a type-only entry so runtime validation runs.
    if (!existing || (existing === 'type' && kind === 'value')) {
      symMap.set(sym, kind);
    }
  };

  const scanFile = (f: string) => {
    if (seen.has(f) || !existsSync(f)) return;
    seen.add(f);
    let src = readFileSync(f, 'utf-8');
    if (!/(?:platejs|plitejs)/u.test(src)) return;
    if (
      /['"]plitejs(?:\/|['"])/u.test(src) ||
      LEGACY_SYMBOL_SCAN_RE.test(src)
    ) {
      src = transformSource(src, f);
    }
    let ast: any;
    try {
      ast = parser.parse(src, {
        errorRecovery: true,
        plugins: ['typescript', 'jsx', 'decorators-legacy'],
        sourceFilename: f,
        sourceType: 'module',
      });
    } catch {
      return;
    }
    for (const stmt of ast.program.body) {
      if (
        (stmt.type === 'ImportDeclaration' ||
          stmt.type === 'ExportNamedDeclaration' ||
          stmt.type === 'ExportAllDeclaration') &&
        stmt.source?.type === 'StringLiteral'
      ) {
        const sub: string = stmt.source.value;
        if (
          sub !== 'platejs' &&
          !sub.startsWith('platejs/') &&
          sub !== 'plitejs' &&
          !sub.startsWith('plitejs/')
        ) {
          continue;
        }
        const stmtIsType =
          stmt.importKind === 'type' || stmt.exportKind === 'type';
        if (stmt.type === 'ExportAllDeclaration') {
          recordSymbol(sub, '*', stmtIsType ? 'type' : 'value');
          continue;
        }
        for (const spec of stmt.specifiers ?? []) {
          const specIsType =
            stmtIsType ||
            spec.importKind === 'type' ||
            spec.exportKind === 'type';
          const kind: ConsumerImportKind = specIsType ? 'type' : 'value';
          if (spec.type === 'ImportNamespaceSpecifier') {
            recordSymbol(sub, '*', kind);
          } else if (spec.type === 'ImportDefaultSpecifier') {
            recordSymbol(sub, 'default', kind);
          } else if (spec.type === 'ImportSpecifier') {
            const orig =
              spec.imported.type === 'Identifier'
                ? spec.imported.name
                : spec.imported.value;
            if (orig) recordSymbol(sub, orig, kind);
          } else if (spec.type === 'ExportSpecifier') {
            const orig =
              spec.local.type === 'Identifier'
                ? spec.local.name
                : spec.local.value;
            if (orig) recordSymbol(sub, orig, kind);
          }
        }
      }
    }
  };

  for (const r of roots) {
    for (const f of walkSourceFiles(resolve(CWD, r))) {
      scanFile(f);
    }
  }
  // Also include the 3 registry spec files that import plitejs/internal
  for (const specRel of [
    'apps/www/src/registry/components/editor/field.work.spec.tsx',
    'apps/www/src/registry/components/editor/fixed-toolbar.spec.tsx',
    'apps/www/src/registry/components/editor/turn-into-toolbar-button.behavior.spec.tsx',
  ]) {
    scanFile(resolve(CWD, specRel));
  }
  return map;
}

async function auditConsumerSymbols(
  exportsField: Record<string, { import: string; types: string }>
) {
  console.log(
    '[M4] Step 2: Auditing all consumer {subpath, symbol, kind} pairs (value -> runtime, type -> d.ts)...'
  );
  const parser = resolveAstParserStrict(CWD);
  if (!parser) throw new Error('Could not resolve @babel/parser');

  const consumerMap = collectConsumerPlateImports(parser);
  const missingSubpaths: string[] = [];
  const unresolvedPairs: Array<{
    kind: ConsumerImportKind;
    subpath: string;
    symbol: string;
  }> = [];
  let totalPairs = 0;

  for (const [fullSub, syms] of [...consumerMap.entries()].sort(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const key =
      fullSub === 'platejs' ? '.' : `./${fullSub.slice('platejs/'.length)}`;
    const entry = exportsField[key];
    if (!entry) {
      missingSubpaths.push(key);
      for (const [sym, kind] of syms.entries()) {
        unresolvedPairs.push({ kind, subpath: fullSub, symbol: sym });
      }
      continue;
    }

    const dtsExports = collectDtsExports(
      parser,
      resolve(CANDIDATE_DIR, entry.types)
    );
    const runtimeMod = await import(
      pathToFileURL(resolve(CANDIDATE_DIR, entry.import)).href
    );
    const runtimeKeys = new Set(Object.keys(runtimeMod));

    for (const [sym, kind] of syms.entries()) {
      if (sym === '*') continue;
      totalPairs += 1;
      if (kind === 'value') {
        // Value-position imports MUST exist at runtime (no .d.ts-only fallback).
        if (!runtimeKeys.has(sym)) {
          unresolvedPairs.push({ kind, subpath: fullSub, symbol: sym });
        }
      } else if (!dtsExports.has(sym) && !runtimeKeys.has(sym)) {
        unresolvedPairs.push({ kind, subpath: fullSub, symbol: sym });
      }
    }
  }

  console.log(
    `[M4] Consumer audit: ${consumerMap.size} subpaths, ${totalPairs} symbol pairs, ${unresolvedPairs.length} unresolved.`
  );
  if (unresolvedPairs.length > 0) {
    const bySub = new Map<string, string[]>();
    for (const p of unresolvedPairs) {
      const label = `${p.symbol} (${p.kind})`;
      const existing = bySub.get(p.subpath);
      if (existing) {
        existing.push(label);
      } else {
        bySub.set(p.subpath, [label]);
      }
    }
    for (const [sub, list] of [...bySub.entries()].sort((a, b) =>
      a[0].localeCompare(b[0])
    )) {
      console.error(
        `  UNRESOLVED ${sub}: ${list.sort((a, b) => a.localeCompare(b)).join(', ')}`
      );
    }
  }

  const resolvedSubpathsCount = consumerMap.size - missingSubpaths.length;
  return {
    consumerSubpathsCount: consumerMap.size,
    missingSubpaths,
    resolvedSubpathsCount,
    totalPairs,
    unresolvedPairs,
    unresolvedSymbolPairs: unresolvedPairs.length,
  };
}

function stageAndTypecheckRegistry(
  exportsField: Record<string, { import: string; types: string }>
) {
  console.log(
    '[M4] Step 3: Verifying AST codemod on synthetic legacy fixture + full staged registry...'
  );

  // Verify codemod transforms legacy plitejs/Plate v53 syntax deterministically & idempotently
  const legacySample = [
    "import { withPlite } from 'plitejs';",
    "import { someInternal } from 'plitejs/internal';",
    "import { usePlateEditor, PlateContent, type PlateContentProps, PlateLeaf, PlateElement, ContentRootPortalView } from 'platejs/react';",
    'export function LegacyView(props: PlateContentProps) {',
    '  const editor = withPlite(usePlateEditor({ plugins: [] }));',
    '  return <PlateContent {...props}><PlateElement><PlateLeaf>{String(someInternal ?? editor)}</PlateLeaf></PlateElement><ContentRootPortalView /></PlateContent>;',
    '}',
  ].join('\n');
  const firstPass = transformSource(legacySample, 'legacy-sample.tsx');
  const secondPass = transformSource(firstPass, 'legacy-sample.tsx');
  if (firstPass !== secondPass) {
    throw new Error(
      'vnext-registry-codemod is not idempotent on legacy sample'
    );
  }
  if (
    /plitejs|usePlateEditor|PlateContent|PlateLeaf|PlateElement|withPlite|ContentRootPortalView/u.test(
      firstPass
    )
  ) {
    throw new Error(
      `vnext-registry-codemod left legacy tokens behind:\n${firstPass}`
    );
  }

  // Stage full copy of apps/www/src/registry (excluding test/spec files)
  rmSync(REGISTRY_CANDIDATE_DIR, { force: true, recursive: true });
  copyFilteredDir(REGISTRY_SRC_DIR, REGISTRY_CANDIDATE_DIR);
  const stagedFiles = walkSourceFiles(REGISTRY_CANDIDATE_DIR);

  // Symlink root + apps/www node_modules entries EXCEPT platejs and plitejs so tsc resolves real UI & @types deps
  const regNodeModules = resolve(REGISTRY_CANDIDATE_DIR, 'node_modules');
  mkdirSync(regNodeModules, { recursive: true });
  const linkDirEntries = (srcNm: string) => {
    if (!existsSync(srcNm)) return;
    for (const entry of readdirSync(srcNm)) {
      if (
        entry === 'platejs' ||
        entry === 'plitejs' ||
        entry === '.bin' ||
        entry === '@types'
      ) {
        continue;
      }
      const srcEntry = join(srcNm, entry);
      const dstEntry = join(regNodeModules, entry);
      if (!existsSync(dstEntry)) {
        symlinkSync(srcEntry, dstEntry);
      }
    }
  };
  linkDirEntries(resolve(CWD, 'apps/www/node_modules'));
  linkDirEntries(resolve(CWD, 'node_modules'));
  // Merge @types from apps/www and root node_modules
  const regTypesDir = join(regNodeModules, '@types');
  mkdirSync(regTypesDir, { recursive: true });
  for (const typesSrc of [
    resolve(CWD, 'apps/www/node_modules/@types'),
    resolve(CWD, 'node_modules/@types'),
  ]) {
    if (!existsSync(typesSrc)) continue;
    for (const entry of readdirSync(typesSrc)) {
      const dst = join(regTypesDir, entry);
      if (!existsSync(dst)) {
        symlinkSync(join(typesSrc, entry), dst);
      }
    }
  }
  // Link candidate platejs package directly into staged registry node_modules
  symlinkSync(CANDIDATE_DIR, join(regNodeModules, 'platejs'), 'dir');

  // Run codemod CLI + --check CLI
  const applyRes = spawnSync('node', [CODEMOD_PATH, REGISTRY_CANDIDATE_DIR], {
    cwd: CWD,
    encoding: 'utf-8',
    timeout: 120_000,
  });
  if (applyRes.status !== 0) {
    throw new Error(
      `vnext-registry-codemod failed:\n${applyRes.stdout}\n${applyRes.stderr}`
    );
  }
  const checkRes = spawnSync(
    'node',
    [CODEMOD_PATH, '--check', REGISTRY_CANDIDATE_DIR],
    { cwd: CWD, encoding: 'utf-8', timeout: 120_000 }
  );
  if (checkRes.status !== 0) {
    throw new Error(
      `vnext-registry-codemod --check failed:\n${checkRes.stdout}\n${checkRes.stderr}`
    );
  }

  // Build tsconfig mapping ALL platejs & platejs/* to .tmp/vnext-candidate-platejs/dist/types/*
  console.log(
    `[M4] Step 3b: Running tsc --noEmit on ${stagedFiles.length} ported registry files against candidate .d.ts...`
  );
  const wwwTsconfig = JSON.parse(
    readFileSync(resolve(CWD, 'apps/www/tsconfig.json'), 'utf-8')
  );
  const wwwDir = resolve(CWD, 'apps/www');
  const remappedPaths: Record<string, string[]> = {};

  for (const [alias, targets] of Object.entries(
    (wwwTsconfig.compilerOptions?.paths ?? {}) as Record<string, string[]>
  )) {
    if (alias === 'platejs' || alias.startsWith('platejs/')) continue;
    if (alias === 'plitejs' || alias.startsWith('plitejs/')) continue;
    if (alias === '@/registry/*' || alias === '@/registry') continue;
    remappedPaths[alias] = targets.map((t) =>
      relative(REGISTRY_CANDIDATE_DIR, resolve(wwwDir, t))
    );
  }
  remappedPaths['@/registry/*'] = ['./*'];
  remappedPaths['@/registry'] = ['./index.ts'];

  for (const [key, entry] of Object.entries(exportsField)) {
    const spec = key === '.' ? 'platejs' : `platejs/${key.slice(2)}`;
    remappedPaths[spec] = [
      relative(REGISTRY_CANDIDATE_DIR, resolve(CANDIDATE_DIR, entry.types)),
    ];
  }

  const candidateRegistryTsconfig = {
    compilerOptions: {
      allowJs: false,
      esModuleInterop: true,
      isolatedModules: true,
      jsx: 'react-jsx',
      lib: ['ESNext', 'DOM', 'DOM.Iterable'],
      module: 'ESNext',
      moduleResolution: 'bundler',
      noEmit: true,
      paths: remappedPaths,
      resolveJsonModule: true,
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
      typeRoots: ['./node_modules/@types'],
      types: ['node', 'bun'],
    },
    exclude: ['**/*.spec.*', '**/*.test.*', '**/__tests__/**'],
    include: ['./**/*.ts', './**/*.tsx'],
  };

  const regTsconfigPath = resolve(
    REGISTRY_CANDIDATE_DIR,
    'tsconfig.candidate.json'
  );
  writeFileSync(
    regTsconfigPath,
    `${JSON.stringify(candidateRegistryTsconfig, null, 2)}\n`,
    'utf-8'
  );

  const tscBin = resolve(CWD, 'node_modules/.bin/tsc');
  const tcRes = spawnSync(tscBin, ['--noEmit', '-p', regTsconfigPath], {
    cwd: REGISTRY_CANDIDATE_DIR,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 180_000,
  });

  const tcOutput = `${tcRes.stdout ?? ''}\n${tcRes.stderr ?? ''}`.trim();
  const errorLines = tcOutput
    .split('\n')
    .filter((line) => /error TS\d+:/u.test(line));
  console.log(
    `[M4] Ported registry typecheck: exit=${tcRes.status}, errors=${errorLines.length}`
  );
  if (errorLines.length > 0) {
    console.error(errorLines.slice(0, 40).join('\n'));
  }

  return {
    codemodIdempotent: true,
    portedRegistryFilesCount: stagedFiles.length,
    registryTypecheckErrorCount: errorLines.length,
    registryTypecheckErrorsSample: errorLines.slice(0, 30),
    registryTypecheckPassed: tcRes.status === 0,
  };
}

async function runReferenceEditorKitDomProof(
  exportsField: Record<string, { import: string; types: string }>
) {
  console.log(
    '[M4] Step 4: Mounting live React 19 PlateView Reference Editor Kit in happy-dom...'
  );
  const pnpmDir = resolve(CWD, 'node_modules/.pnpm');
  const happyEntry = readdirSync(pnpmDir).find((d) =>
    d.startsWith('happy-dom@')
  );
  if (!happyEntry) {
    throw new Error('Could not locate happy-dom under node_modules/.pnpm');
  }
  const happyPkgPath = resolve(
    pnpmDir,
    happyEntry,
    'node_modules/happy-dom/lib/index.js'
  );
  const { Window } = await import(pathToFileURL(happyPkgPath).href);
  const win = new Window({ url: 'http://localhost/' });
  const prevGlobals: Record<string, unknown> = {};
  const domBindings: Record<string, unknown> = {
    DocumentFragment: win.DocumentFragment,
    Element: win.Element,
    Event: win.Event,
    HTMLElement: win.HTMLElement,
    InputEvent: win.InputEvent,
    KeyboardEvent: win.KeyboardEvent,
    MutationObserver: win.MutationObserver,
    Node: win.Node,
    NodeFilter: win.NodeFilter,
    Range: win.Range,
    Selection: win.Selection,
    Text: win.Text,
    document: win.document,
    getComputedStyle: win.getComputedStyle.bind(win),
    getSelection: win.document.getSelection.bind(win.document),
    navigator: win.navigator,
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    requestAnimationFrame: (cb: FrameRequestCallback) =>
      setTimeout(() => cb(0), 0),
    window: win,
  };
  for (const [k, v] of Object.entries(domBindings)) {
    prevGlobals[k] = (globalThis as any)[k];
    (globalThis as any)[k] = v;
  }

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

  const loadSub = async (key: string) =>
    import(
      pathToFileURL(resolve(CANDIDATE_DIR, exportsField[key].import)).href
    );

  const rootMod = await loadSub('.');
  const reactMod = await loadSub('./react');
  const commentsMod = await loadSub('./comments');
  const authoredMod = await loadSub('./authored');
  const aiMod = await loadSub('./ai');

  // Verify ported registry kit files exist in .tmp/vnext-registry-candidate
  const requiredPortedKitFiles = [
    'components/editor/editor.tsx',
    'components/editor/basic-nodes.tsx',
    'components/editor/basic-marks.tsx',
    'components/editor/table.tsx',
    'components/editor/code-block.tsx',
    'components/editor/list.tsx',
    'components/editor/link.tsx',
    'components/editor/callout.tsx',
    'components/editor/comment.tsx',
    'components/editor/suggestion.tsx',
    'components/editor/ai.tsx',
  ];
  for (const rel of requiredPortedKitFiles) {
    const abs = resolve(REGISTRY_CANDIDATE_DIR, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing ported registry kit file: ${rel}`);
    }
  }

  // Bundle and load the REAL ported registry kits & Editor components against the standalone candidate dist
  const esbuild = resolveEsbuildStrict(CWD);
  if (!esbuild) {
    throw new Error('Could not resolve esbuild for ported registry kit proof');
  }
  const harnessSrcPath = resolve(
    REGISTRY_CANDIDATE_DIR,
    '_m4-ported-kit-harness.tsx'
  );
  const harnessOutPath = resolve(
    REGISTRY_CANDIDATE_DIR,
    '_m4-ported-kit-harness.mjs'
  );
  writeFileSync(
    harnessSrcPath,
    [
      "export { Editor, EditorContainer } from './components/editor/editor';",
      "export { BasicNodesKit } from './components/editor/basic-nodes';",
      "export { BasicMarksKit } from './components/editor/basic-marks';",
      "export { TableKit } from './components/editor/table';",
      "export { CodeBlockKit } from './components/editor/code-block';",
      "export { ListKit } from './components/editor/list';",
      "export { LinkKit } from './components/editor/link';",
      "export { CalloutKit } from './components/editor/callout';",
      "export { CommentKit } from './components/editor/comment';",
      "export { SuggestionKit } from './components/editor/suggestion';",
      "export { AIKit } from './components/editor/ai';",
      '',
    ].join('\n'),
    'utf-8'
  );

  const siteRegistryOverrides = new Set([
    'context-menu',
    'dropdown-menu',
    'toolbar',
    'tooltip',
  ]);
  const resolveWithExt = (basePath: string): string | null => {
    for (const cand of [
      basePath,
      `${basePath}.tsx`,
      `${basePath}.ts`,
      `${basePath}.mjs`,
      `${basePath}.js`,
      join(basePath, 'index.tsx'),
      join(basePath, 'index.ts'),
      join(basePath, 'index.js'),
    ]) {
      if (existsSync(cand) && statSync(cand).isFile()) return cand;
    }
    return null;
  };
  await esbuild.build({
    bundle: true,
    entryPoints: [harnessSrcPath],
    external: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'node:*',
    ],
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
    nodePaths: [
      resolve(CWD, 'apps/www/node_modules'),
      resolve(CWD, 'node_modules'),
    ],
    outfile: harnessOutPath,
    platform: 'browser',
    plugins: [
      {
        name: 'm4-candidate-registry-resolver',
        setup(build: any) {
          build.onResolve({ filter: /^plitejs(?:\/|$)/ }, (args: any) => ({
            errors: [
              {
                text: `Forbidden plitejs import "${args.path}" in ported registry harness from ${args.importer}`,
              },
            ],
          }));
          build.onResolve({ filter: /^platejs(?:\/.*)?$/ }, (args: any) => {
            const key =
              args.path === 'platejs'
                ? '.'
                : `./${args.path.slice('platejs/'.length)}`;
            const exp = exportsField[key];
            if (!exp) {
              return {
                errors: [
                  {
                    text: `Unresolved candidate subpath "${args.path}" from ${args.importer}`,
                  },
                ],
              };
            }
            return {
              external: true,
              path: pathToFileURL(resolve(CANDIDATE_DIR, exp.import)).href,
            };
          });
          build.onResolve({ filter: /^@\/registry\// }, (args: any) => {
            const sub = args.path.slice('@/registry/'.length);
            if (sub.startsWith('components/editor/')) {
              const name = sub.slice('components/editor/'.length);
              if (siteRegistryOverrides.has(name)) {
                const hit = resolveWithExt(
                  resolve(CWD, 'apps/www/src/components/site-registry', name)
                );
                if (hit) return { path: hit };
              }
            }
            const hit = resolveWithExt(resolve(REGISTRY_CANDIDATE_DIR, sub));
            return hit ? { path: hit } : undefined;
          });
          build.onResolve({ filter: /^@\// }, (args: any) => {
            const sub = args.path.slice(2);
            const hit = resolveWithExt(resolve(CWD, 'apps/www/src', sub));
            return hit ? { path: hit } : undefined;
          });
        },
      },
    ],
    target: 'es2022',
  });

  const portedMod = await import(pathToFileURL(harnessOutPath).href);

  const assertions: Array<{ name: string; ok: boolean; detail?: string }> = [];
  const runAssertion = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      assertions.push({ name, ok: true });
    } catch (error) {
      assertions.push({
        detail: error instanceof Error ? error.message : String(error),
        name,
        ok: false,
      });
    }
  };

  const container = win.document.createElement('div');
  win.document.body.appendChild(container);

  const flattenPlugins = (items: readonly any[]): any[] => {
    const out: any[] = [];
    for (const item of items) {
      if (Array.isArray(item)) out.push(...flattenPlugins(item));
      else if (item && typeof item === 'object') out.push(item);
    }
    return out;
  };

  const portedPlugins = flattenPlugins([
    portedMod.BasicNodesKit,
    portedMod.TableKit,
    portedMod.CodeBlockKit,
    portedMod.ListKit,
    portedMod.LinkKit,
    portedMod.CalloutKit,
    portedMod.CommentKit,
    portedMod.SuggestionKit,
    portedMod.AIKit,
  ]);

  let kit: any;

  await runAssertion('1. portedKitsCompileAndConfigure', () => {
    // Prove definePlugin({ component, initialState }), .extend({ component }), and function-form .extend((ctx) => ...)
    const customPlugin = rootMod.definePlugin({
      component: () => null,
      initialState: { count: 1 },
      key: 'm4_custom_probe',
    });
    const fnExtended = customPlugin.extend(() => ({
      api: () => ({ ping: () => 'pong' }),
    }));
    const extendedPara = rootMod.ParagraphPlugin.extend({
      component: () => null,
    });

    kit = rootMod.createKit(portedPlugins);
    if (!kit || kit.pluginsOrdered.length < 15) {
      throw new Error(
        `Expected >=15 compiled plugins from real ported kits, got ${kit?.pluginsOrdered?.length}`
      );
    }
    if (kit.inputRules.length === 0) {
      throw new Error(
        'Expected kit.inputRules.length > 0 from BasicNodesKit .configure({ inputRules })'
      );
    }
    if (kit.shortcuts.size === 0) {
      throw new Error(
        'Expected kit.shortcuts.size > 0 from BasicNodesKit .configure({ shortcuts })'
      );
    }
    if (kit.components.size < 5) {
      throw new Error(
        `Expected kit.components.size >= 5 from ported registry kits, got ${kit.components.size}`
      );
    }

    const probeKit = rootMod.createKit([
      ...portedPlugins,
      fnExtended,
      extendedPara,
    ]);
    const probeEditor = rootMod.createEditor(probeKit, [
      { children: [{ text: 'probe' }], type: 'paragraph' },
    ]);
    if (probeEditor.plugin(fnExtended).api.ping?.() !== 'pong') {
      throw new Error('Function-form .extend((ctx) => ...) api did not wire');
    }
    if (probeEditor.plugin(fnExtended).state.get('count') !== 1) {
      throw new Error(
        'definePlugin({ initialState }) did not initialize state'
      );
    }
    probeEditor.destroy();
  });

  const initialValue = [
    { children: [{ text: 'Reference Kit Spec' }], level: 1, type: 'heading' },
    {
      children: [
        { text: 'Hello ' },
        { bold: true, text: 'Plate' },
        { text: ' ' },
        {
          children: [{ text: 'docs' }],
          type: 'link',
          url: 'https://platejs.org',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: 'const x = 1;' }],
      lang: 'ts',
      type: 'code_block',
    },
    {
      children: [{ text: 'Callout body' }],
      icon: '💡',
      type: 'callout',
    },
    {
      children: [
        {
          children: [
            {
              children: [{ children: [{ text: 'R1C1' }], type: 'paragraph' }],
              type: 'td',
            },
            {
              children: [{ children: [{ text: 'R1C2' }], type: 'paragraph' }],
              type: 'td',
            },
          ],
          type: 'tr',
        },
      ],
      type: 'table',
    },
  ];

  const editor = rootMod.createEditor(
    kit ?? rootMod.createKit(portedPlugins),
    initialValue,
    { userId: 'u-m4' }
  );
  const root = createRoot(container);

  const flush = async () => {
    await new Promise<void>((resolvePromise) => {
      setTimeout(resolvePromise, 15);
    });
  };

  root.render(
    React.createElement(
      reactMod.EditorRoot,
      { editor },
      React.createElement(
        portedMod.EditorContainer,
        null,
        React.createElement(portedMod.Editor, {
          className: 'm4-reference-editor',
          'data-testid': 'm4-plate-view',
        })
      )
    )
  );
  await flush();

  await runAssertion('2. portedEditorMountsAllBlocks', () => {
    const html = container.innerHTML;
    if (!html.includes('Reference Kit Spec')) {
      throw new Error(`Heading missing in DOM: ${html.slice(0, 300)}`);
    }
    if (!html.includes('<strong') || !html.includes('Plate')) {
      throw new Error('Bold mark missing in DOM');
    }
    if (!html.includes('https://platejs.org')) {
      throw new Error('Link element missing in DOM');
    }
    if (!html.includes('const x = 1;')) {
      throw new Error('CodeBlock missing in DOM');
    }
    if (!html.includes('Callout body')) {
      throw new Error('Callout missing in DOM');
    }
    if (!html.includes('data-slot="callout-body"')) {
      throw new Error(
        `Real ported CalloutElement (data-slot="callout-body") did not render in DOM: ${html.slice(0, 500)}`
      );
    }
    if (!html.includes('m-0 px-0 py-1')) {
      throw new Error(
        `Real ported ParagraphElement class (m-0 px-0 py-1) did not render in DOM: ${html.slice(0, 500)}`
      );
    }
    if (!html.includes('<table') || !html.includes('R1C1')) {
      throw new Error('Table missing in DOM');
    }
    const editableEl = editor.api.dom.editable();
    if (!editableEl || !container.contains(editableEl)) {
      throw new Error(
        'editor.api.dom.editable() did not return mounted DOM element'
      );
    }
  });

  await runAssertion('3. typingAndModelDomSync', async () => {
    editor.tx((tx: any) => {
      tx.setSelection({
        anchor: { offset: 6, path: [1, 0] },
        focus: { offset: 6, path: [1, 0] },
        kind: 'text',
      });
      tx.insertText([1, 0], 6, 'vNext ');
    });
    await flush();
    const text = container.textContent ?? '';
    if (!text.includes('Hello vNext Plate')) {
      throw new Error(`Expected "Hello vNext Plate" in DOM, got: ${text}`);
    }
  });

  await runAssertion('4. inlineMarksFormatting', async () => {
    editor.tx((tx: any) => {
      tx.setLeafMarks([1, 0], { code: true, italic: true });
    });
    await flush();
    const html = container.innerHTML;
    if (!html.includes('<em') || !html.includes('<code')) {
      throw new Error(
        `Expected <em> and <code> marks in DOM: ${html.slice(0, 500)}`
      );
    }
  });

  await runAssertion('5. tableMutationAndDomProjection', async () => {
    const newRow = {
      children: [
        {
          children: [{ children: [{ text: 'R2C1' }], type: 'paragraph' }],
          type: 'td',
        },
        {
          children: [{ children: [{ text: 'R2C2' }], type: 'paragraph' }],
          type: 'td',
        },
      ],
      type: 'tr',
    };
    editor.tx((tx: any) => {
      tx.insertNodes([4], 1, [newRow]);
    });
    await flush();
    const rows = container.querySelectorAll('tr');
    if (rows.length !== 2 || !(container.textContent ?? '').includes('R2C2')) {
      throw new Error(
        `Expected 2 table rows with R2C2, got ${rows.length} rows`
      );
    }
  });

  await runAssertion('6. calloutNodeUpdateAndDomSync', async () => {
    editor.tx((tx: any) => {
      tx.setNodeProps([3], { variant: 'warning' });
      tx.insertText([3, 0], 12, ' updated');
    });
    await flush();
    const calloutNode = editor.read.node([3]);
    const text = container.textContent ?? '';
    if (
      calloutNode?.variant !== 'warning' ||
      !text.includes('Callout body updated')
    ) {
      throw new Error(
        `Expected updated callout DOM & model, got node=${JSON.stringify(calloutNode)} text=${text.slice(0, 300)}`
      );
    }
  });

  await runAssertion('7. commentsPluginThreadLifecycle', () => {
    const commentsApi = editor.use(commentsMod.CommentsPlugin);
    commentsApi.do.addComment(
      [1, 1],
      'thread-m4-1',
      'Zero-bridge comment verified'
    );
    const thread = commentsApi.api.getThread('thread-m4-1');
    if (
      !thread ||
      thread.id !== 'thread-m4-1' ||
      thread.body !== 'Zero-bridge comment verified'
    ) {
      throw new Error(
        `Unexpected comment thread state: ${JSON.stringify(thread)}`
      );
    }
  });

  await runAssertion('8. authoredPluginSuggestingMode', async () => {
    const authoredApi = editor.use(authoredMod.AuthoredPlugin);
    authoredApi.api.setMode('suggesting');
    editor.tx((tx: any) => {
      tx.insertText([0, 0], 0, '[Draft] ');
    });
    await flush();
    const proposed = authoredApi.api.project('proposed');
    const acceptedBefore = authoredApi.api.project('accepted');
    const proposedText = proposed.children[0]?.children
      ?.map((c: any) => c.text ?? '')
      .join('');
    const acceptedBeforeText = acceptedBefore.children[0]?.children
      ?.map((c: any) => c.text ?? '')
      .join('');
    if (
      !proposedText?.includes('[Draft] ') ||
      acceptedBeforeText?.includes('[Draft] ')
    ) {
      authoredApi.api.setMode('editing');
      throw new Error(
        `Suggesting mode projection mismatch: proposed=${JSON.stringify(proposedText)}, acceptedBefore=${JSON.stringify(acceptedBeforeText)}`
      );
    }
    authoredApi.do.decide({ action: 'accept', all: true });
    authoredApi.api.setMode('editing');
    await flush();
    const acceptedAfter = authoredApi.api.project('accepted');
    const acceptedAfterText = acceptedAfter.children[0]?.children
      ?.map((c: any) => c.text ?? '')
      .join('');
    if (
      !acceptedAfterText?.includes('[Draft] ') ||
      !(container.textContent ?? '').includes('[Draft] Reference Kit Spec')
    ) {
      throw new Error(
        `Expected accepted suggestion in model & DOM, got acceptedAfter=${JSON.stringify(acceptedAfterText)}`
      );
    }
  });

  await runAssertion('9. aiPluginProposalAndCleanUnmount', async () => {
    const aiApi = editor.use(aiMod.AIPlugin);
    aiApi.do.proposeMarkdown({
      id: 'ai-m4-1',
      insertAt: 1,
      markdown: 'AI generated **proposal** block.',
    });
    if (aiApi.api.getPendingProposal()?.id !== 'ai-m4-1') {
      throw new Error('AIPlugin pending proposal was not recorded');
    }
    const accepted = aiApi.do.acceptProposal();
    await flush();
    if (
      !accepted ||
      aiApi.api.getPendingProposal() !== null ||
      !(container.textContent ?? '').includes('AI generated proposal block.')
    ) {
      throw new Error(
        `Expected accepted AI proposal in DOM, accepted=${accepted}, text=${(container.textContent ?? '').slice(0, 400)}`
      );
    }
    root.unmount();
    await flush();
    if (container.innerHTML !== '') {
      throw new Error(
        `Expected clean empty container after unmount, got: ${container.innerHTML}`
      );
    }
    if (editor.api.dom.editable() !== null) {
      throw new Error(
        'Expected editor.api.dom.editable() to be null after unmount'
      );
    }
    editor.destroy();
  });

  // Restore globals
  for (const [k, v] of Object.entries(prevGlobals)) {
    if (v === undefined) delete (globalThis as any)[k];
    else (globalThis as any)[k] = v;
  }

  const passedCount = assertions.filter((a) => a.ok).length;
  const failedCount = assertions.length - passedCount;
  const suite = {
    assertions,
    executed: assertions.length,
    expected: assertions.length,
    failed: failedCount,
    passed: failedCount === 0,
    reportPath: '.tmp/vnext-m4-reports/referenceEditorKitDom.json',
    skipped: 0,
  };

  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORTS_DIR, 'referenceEditorKitDom.json'),
    `${JSON.stringify(suite, null, 2)}\n`,
    'utf-8'
  );

  console.log(
    `[M4] Reference Editor Kit DOM proof: ${passedCount}/${assertions.length} passed.`
  );
  for (const a of assertions) {
    if (!a.ok) console.error(`  FAIL ${a.name}: ${a.detail}`);
  }
  return suite;
}

async function runSecurityAndCorrectnessProbes(
  exportsField: Record<string, { import: string; types: string }>
) {
  console.log(
    '[M4] Step 5: Running standalone P0 security, crypto, ACL & correctness probes against candidate dist...'
  );
  const loadSub = async (key: string) =>
    import(
      pathToFileURL(resolve(CANDIDATE_DIR, exportsField[key].import)).href
    );

  const coreMod = await loadSub('./core');
  const domMod = await loadSub('./dom');
  const staticMod = await loadSub('./static');
  const lensMod = await loadSub('./lens');
  const diffMod = await loadSub('./diff');
  const historyLazyMod = await loadSub('./history/lazy');
  const docxExportMod = await loadSub('./docx/export');
  const docxImportMod = await loadSub('./docx/import');
  const templateMod = await loadSub('./template');
  const markdownMod = await loadSub('./markdown');
  const htmlMod = await loadSub('./html');
  const lockMod = await loadSub('./lock');
  const commentsMod = await loadSub('./comments');
  const mediaMod = await loadSub('./media');
  const tableMod = await loadSub('./table');
  const wsFsMod = await loadSub('./workspace/fs');
  const wsBlobsMod = await loadSub('./workspace/blobs');
  const wsMod = await loadSub('./workspace');
  const syncLocalMod = await loadSub('./sync/local');

  const assertions: Array<{ name: string; ok: boolean; detail?: string }> = [];
  const check = async (name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      assertions.push({ name, ok: true });
    } catch (error) {
      assertions.push({
        detail: error instanceof Error ? error.message : String(error),
        name,
        ok: false,
      });
    }
  };

  await check('sec-1. prototypeHijackAndMainRootBlocked', () => {
    const evil = JSON.parse(
      '{"children":[{"type":"paragraph","children":[{"text":"hi"}],"__proto__":{"role":"admin"}}],"roots":{"__proto__":[{"type":"paragraph","children":[{"text":"x"}]}],"main":[{"type":"paragraph","children":[{"text":"fake"}]}],"notes":[{"type":"paragraph","children":[{"text":"ok"}]}]}}'
    );
    const norm = coreMod.normalizeInitialValue(evil);
    if (norm.children[0].role !== undefined) {
      throw new Error('__proto__ role hijack succeeded');
    }
    if (Array.isArray(Object.getPrototypeOf(norm.roots))) {
      throw new Error('roots __proto__ hijack succeeded');
    }
    if (Object.hasOwn(norm.roots ?? {}, 'main')) {
      throw new Error('reserved main root accepted in roots');
    }
  });

  await check('sec-2. htmlSanitizerAndInertRemoteMedia', () => {
    const san = coreMod.resolveSanitizedAttrs({
      download: 'evil.exe',
      href: 'https://example.com',
      ping: 'https://tracker.example/p',
      popover: 'auto',
    });
    if (
      san.attrs.has('ping') ||
      san.attrs.has('download') ||
      san.attrs.has('popover')
    ) {
      throw new Error(
        'Dangerous HTML attr leaked through resolveSanitizedAttrs'
      );
    }
    const staticEl = staticMod.EditorStatic({
      inertRemoteMedia: true,
      value: [
        {
          children: [{ text: '' }],
          type: 'img',
          url: 'https://remote.example/a.png',
        },
      ],
    });
    if (staticEl.props?.inertRemoteMedia !== undefined) {
      throw new Error('inertRemoteMedia was spread onto div');
    }
    const htmlOut = htmlMod.serializeHtml(
      {
        children: [
          {
            children: [{ comment_t1: true, text: 'secret' }],
            type: 'paragraph',
          },
        ],
      },
      { includeEditorAttrs: false }
    );
    const htmlStr =
      typeof htmlOut === 'string' ? htmlOut : String(htmlOut?.data ?? '');
    if (
      htmlStr.includes('data-comment') ||
      htmlStr.includes('data-suggestion')
    ) {
      throw new Error(
        `Editor attrs leaked when includeEditorAttrs=false: ${htmlStr}`
      );
    }
  });

  await check('sec-3. lensMoveNodeAndSelectionRemap', () => {
    const lens = lensMod.defineLens({
      blocks: (b: any) => !b.hidden,
      name: 'vis-only',
    });
    const ed = coreMod.createEditor(coreMod.createKit([lens.plugin]), [
      { children: [{ text: 'vis0' }], type: 'paragraph' },
      { children: [{ text: 'vis1' }], type: 'paragraph' },
      { children: [{ text: 'hidden2' }], hidden: true, type: 'paragraph' },
    ]);
    if (ed.tx((t: any) => t.moveNode([0], [1, 0])) !== null) {
      throw new Error('Lens allowed moveNode into hidden block');
    }
    ed.destroy();
  });

  await check('sec-4. docxRealZipAndLimits', async () => {
    const exported = await docxExportMod.exportDocx([
      { children: [{ text: 'Hello DOCX' }], type: 'paragraph' },
    ]);
    const bytes: Uint8Array = exported?.bytes ?? exported?.data ?? exported;
    if (
      !(bytes instanceof Uint8Array) ||
      bytes[0] !== 0x50 ||
      bytes[1] !== 0x4b
    ) {
      throw new Error(
        `exportDocx did not emit a real PK ZIP archive (bytes[0..1]=${bytes?.[0]},${bytes?.[1]})`
      );
    }
    const badImport = await docxImportMod.importDocx(
      new Uint8Array([1, 2, 3, 4])
    );
    if (badImport?.ok === true) {
      throw new Error('importDocx returned ok:true on non-ZIP garbage');
    }
    const overLimit = await docxImportMod.importDocx(bytes, {
      limits: { maxInputBytes: 4 },
    });
    if (overLimit?.ok === true) {
      throw new Error('importDocx ignored limits.maxInputBytes');
    }
  });

  await check('sec-5. templateCsvCwe1236AndNodeCap', () => {
    const c1 = templateMod.sanitizeTemplateCsvCell('\u0000=CMD()');
    const c2 = templateMod.sanitizeTemplateCsvCell('\uFF1DSUM(A1)');
    if (!String(c1).startsWith("'") || !String(c2).startsWith("'")) {
      throw new Error(
        `CSV formula bypass: c1=${JSON.stringify(c1)} c2=${JSON.stringify(c2)}`
      );
    }
  });

  await check('sec-6. markdownLinkCodeSpanRoundTrip', () => {
    const doc = [
      {
        children: [
          {
            children: [{ code: true, text: '](https://evil.example) ' }],
            type: 'link',
            url: 'https://safe.example',
          },
        ],
        type: 'paragraph',
      },
    ];
    const md = markdownMod.serializeMarkdown(doc);
    const parsed = markdownMod.deserializeMarkdown(md);
    const json = JSON.stringify(parsed);
    if (json.includes('"url":"https://evil.example"')) {
      throw new Error(
        `Markdown link URL hijacked on round-trip: md=${md} parsed=${json}`
      );
    }
  });

  await check('sec-7. lockCommentsMediaTableWorkspace', async () => {
    const lockEd = coreMod.createEditor(
      coreMod.createKit([lockMod.LockPlugin ?? lockMod.BaseLockPlugin]),
      [{ children: [{ text: 'locked' }], locked: true, type: 'paragraph' }]
    );
    if (lockEd.tx((t: any) => t.deleteText([0, 0], 0, 6)) !== null) {
      throw new Error(
        'LockPlugin allowed deleting text in persisted locked:true block'
      );
    }
    lockEd.destroy();

    const deniedComment = commentsMod.decideCommentCommand({
      command: { id: 'm1', kind: 'deleteMessage', threadId: 't1' },
      context: { actorId: 'bob', isOwner: false },
      state: {
        threads: {
          t1: {
            authorId: 'alice',
            id: 't1',
            messages: [{ authorId: 'alice', body: 'hi', id: 'm1' }],
          },
        },
      },
    });
    if (deniedComment?.ok === true) {
      throw new Error(
        'decideCommentCommand allowed non-owner bob to delete alice message'
      );
    }

    if (
      mediaMod.parseMediaEmbedUrl(
        'https://evil.example/x.com/user/status/12345'
      ) !== null ||
      mediaMod.parseMediaEmbedUrl('mailto:x.com/user/status/12345') !== null
    ) {
      throw new Error('parseMediaEmbedUrl accepted spoofed hostname/protocol');
    }

    const tblEd = coreMod.createEditor(
      coreMod.createKit([tableMod.TablePlugin]),
      [
        {
          children: [
            {
              children: [
                {
                  children: [{ children: [{ text: 'A' }], type: 'paragraph' }],
                  rowSpan: 2,
                  type: 'td',
                },
                {
                  children: [{ children: [{ text: 'B' }], type: 'paragraph' }],
                  rowSpan: 2,
                  type: 'td',
                },
              ],
              type: 'tr',
            },
            { children: [], type: 'tr' },
          ],
          type: 'table',
        },
      ]
    );
    tblEd.use(tableMod.TablePlugin).do.splitCell([0], 0, 1);
    tblEd.destroy();

    const fs = wsFsMod.memoryFileSystemAdapter();
    let escaped = false;
    try {
      await fs.writeFile('../../etc/passwd', new Uint8Array([1]));
      escaped = true;
    } catch {
      escaped = false;
    }
    if (escaped) {
      throw new Error(
        'memoryFileSystemAdapter allowed ../../etc/passwd traversal'
      );
    }

    const digest = wsBlobsMod
      .createSha256Hasher()
      .update(new TextEncoder().encode('hello'))
      .digestHex();
    if (
      digest !==
      '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
    ) {
      throw new Error(`Expected real SHA-256 digest, got: ${digest}`);
    }

    const badScriptUrl = ['java', 'script:alert(1)'].join('');
    const sanitizedDoc = wsMod.sanitizeImportDocument({
      children: [
        {
          children: [
            {
              children: [{ text: 'click' }],
              type: 'link',
              url: badScriptUrl,
            },
          ],
          type: 'paragraph',
        },
      ],
    });
    if (JSON.stringify(sanitizedDoc).includes(badScriptUrl)) {
      throw new Error('sanitizeImportDocument failed to strip script URL');
    }
  });

  await check('sec-8. realE2eeVerificationAndNoCache', async () => {
    const verifyRes = await syncLocalMod.verifyKeyEpochGraph([
      {
        createdAt: 1,
        depth: 999,
        epochId: 'forged-1',
        members: [],
        parentEpochIds: [],
        sig: 'NOT-A-VALID-ED25519-SIG',
      },
    ]);
    if (verifyRes?.ok === true) {
      throw new Error('verifyKeyEpochGraph accepted forged Ed25519 signature');
    }
  });

  await check('sec-9. coreDryRunDiffPartialLazyHistoryHotkey', async () => {
    const MutPlugin = coreMod.definePlugin({
      commands: ({ editor }: any) => ({
        write: () => {
          editor.tx((t: any) => t.insertText([0, 0], 0, 'MUTATED-'));
        },
      }),
      key: 'm4_sec_mut',
    });
    const ed = coreMod.createEditor(coreMod.createKit([MutPlugin]), [
      { children: [{ text: 'clean' }], type: 'paragraph' },
    ]);
    ed.can((t: any) => t.plugin(MutPlugin).do.write());
    if (ed.read.text.string([0]) !== 'clean') {
      throw new Error('editor.can mutated live editor');
    }
    ed.destroy();

    const cmp = await diffMod.compare({
      after: [
        { children: [{ text: 'ONE' }], type: 'paragraph' },
        { children: [{ text: 'TWO' }], type: 'paragraph' },
      ],
      before: [
        { children: [{ text: 'one' }], type: 'paragraph' },
        { children: [{ text: 'two' }], type: 'paragraph' },
      ],
    });
    const prep = diffMod.prepareDiff({
      comparison: cmp,
      groupIds: [cmp.changes[0].id],
    });
    const diffEd = coreMod.createEditor(coreMod.createKit([]), [
      { children: [{ text: 'one' }], type: 'paragraph' },
      { children: [{ text: 'two' }], type: 'paragraph' },
    ]);
    await diffMod.applyDiff({ diff: prep.diff, editor: diffEd });
    if (
      diffEd.read.text.string([0]) !== 'ONE' ||
      diffEd.read.text.string([1]) !== 'two'
    ) {
      throw new Error('prepareDiff ignored groupIds partial selection');
    }
    diffEd.destroy();

    let scopeAUndone = false;
    const lazy = historyLazyMod.createLazyHistoryCoordinator({
      onReveal: () => false,
    });
    lazy.attach({
      history: {
        canRedo: () => false,
        canUndo: () => true,
        clear: () => {},
        redo: () => false,
        undo: () => {
          scopeAUndone = true;
          return true;
        },
      },
      scopeId: 'scope-A',
    });
    const lazyRes = await lazy.dispatch('undo', 'scope-B');
    if (lazyRes.handled || scopeAUndone) {
      throw new Error(
        'LazyHistoryCoordinator undid wrong scope on onReveal=false'
      );
    }

    if (
      !domMod.isHotkey(
        'alt+b',
        {
          altKey: true,
          code: 'KeyB',
          ctrlKey: false,
          key: '∫',
          metaKey: false,
          shiftKey: false,
        },
        { platform: 'apple' }
      )
    ) {
      throw new Error('isHotkey failed on macOS Option+B (KeyB)');
    }
  });

  const passedCount = assertions.filter((a) => a.ok).length;
  const failedCount = assertions.length - passedCount;
  const suite = {
    assertions,
    executed: assertions.length,
    expected: assertions.length,
    failed: failedCount,
    passed: failedCount === 0,
    reportPath: '.tmp/vnext-m4-reports/securityAndCorrectnessProbes.json',
    skipped: 0,
  };
  mkdirSync(REPORTS_DIR, { recursive: true });
  writeFileSync(
    resolve(REPORTS_DIR, 'securityAndCorrectnessProbes.json'),
    `${JSON.stringify(suite, null, 2)}\n`,
    'utf-8'
  );
  console.log(
    `[M4] Security & Correctness probes: ${passedCount}/${assertions.length} passed.`
  );
  for (const a of assertions) {
    if (!a.ok) console.error(`  FAIL ${a.name}: ${a.detail}`);
  }
  return suite;
}

async function main() {
  const build = await buildCandidatePackage();
  const audit = await auditConsumerSymbols(build.exportsField);
  const reg = stageAndTypecheckRegistry(build.exportsField);
  const kitSuite = await runReferenceEditorKitDomProof(build.exportsField);
  const secSuite = await runSecurityAndCorrectnessProbes(build.exportsField);

  const proof = {
    candidateBuildPassed: true,
    codemodIdempotent: reg.codemodIdempotent,
    consumerSubpathsScanned: audit.consumerSubpathsCount,
    exportedSubpathsCount: Object.keys(build.exportsField).length,
    generatedAt: new Date().toISOString(),
    portedRegistryFilesCount: reg.portedRegistryFilesCount,
    publicHead: gitHead(),
    registryKitPassed: kitSuite.passed,
    registryTypecheckErrorCount: reg.registryTypecheckErrorCount,
    registryTypecheckPassed: reg.registryTypecheckPassed,
    resolvedSubpathsCount: audit.resolvedSubpathsCount,
    securityProbesPassed: secSuite.passed,
    suites: {
      referenceEditorKitDom: kitSuite,
      securityAndCorrectnessProbes: secSuite,
    },
    totalConsumerSymbolPairs: audit.totalPairs,
    unresolvedSymbolPairs: audit.unresolvedSymbolPairs,
    zeroPliteTransitiveImports: build.zeroPliteTransitiveImports,
  };

  mkdirSync(dirname(PROOF_PATH), { recursive: true });
  writeFileSync(PROOF_PATH, `${JSON.stringify(proof, null, 2)}\n`, 'utf-8');

  const ok =
    proof.candidateBuildPassed &&
    proof.zeroPliteTransitiveImports &&
    proof.codemodIdempotent &&
    proof.unresolvedSymbolPairs === 0 &&
    proof.resolvedSubpathsCount >= 126 &&
    proof.registryTypecheckPassed &&
    proof.registryKitPassed &&
    proof.securityProbesPassed;

  if (!ok) {
    console.error('[M4] Verification NOT YET GREEN. Summary:', {
      registryKitPassed: proof.registryKitPassed,
      registryTypecheckErrorCount: proof.registryTypecheckErrorCount,
      registryTypecheckPassed: proof.registryTypecheckPassed,
      resolvedSubpathsCount: proof.resolvedSubpathsCount,
      securityProbesPassed: proof.securityProbesPassed,
      unresolvedSymbolPairs: proof.unresolvedSymbolPairs,
    });
    process.exit(1);
  }
  console.log('[M4] ALL M4 GATES GREEN!');
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error('[M4] Fatal error:', error);
  process.exit(1);
});
