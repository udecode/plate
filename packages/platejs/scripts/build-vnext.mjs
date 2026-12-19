#!/usr/bin/env node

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
import { fileURLToPath } from 'node:url';

import { resolveEsbuildStrict } from '../../../tooling/scripts/vnext-esbuild.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLATE_PKG_DIR = resolve(__dirname, '..');
const REPO_ROOT = resolve(PLATE_PKG_DIR, '../..');
const PLATE_SRC_DIR = resolve(PLATE_PKG_DIR, 'src');
const PLATE_DIST_DIR = resolve(PLATE_PKG_DIR, 'dist');
const STAGE_DIR = resolve(REPO_ROOT, '.tmp/platejs-vnext-build-stage');
const STAGE_SRC_DIR = resolve(STAGE_DIR, 'src');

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

export const PURE_SRC_DIRS = [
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
];

export const SUBPATH_SOURCE_MAP = {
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
  './telemetry': 'vnext/subpaths/telemetry/index.ts',
  './template': 'vnext/template/index.ts',
  './testing': 'vnext/subpaths/testing/index.ts',
  './testing/sim': 'vnext/subpaths/testing/sim/index.ts',
  './timeline': 'vnext/timeline/index.ts',
  './toc': 'vnext/features/toc/index.ts',
  './toc/react': 'vnext/subpaths/toc/react/index.ts',
  './upload': 'vnext/features/upload/index.ts',
  './upload/react': 'vnext/subpaths/upload/react/index.ts',
  './worker': 'vnext/subpaths/worker/index.ts',
  './workspace': 'workspace/entry.ts',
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
  './workspace/react': 'workspace/react/entry.ts',
  './workspace/search': 'vnext/workspace/search/index.ts',
  './workspace/server': 'vnext/workspace/server/index.ts',
  './workspace/skeleton': 'vnext/workspace/skeleton/index.ts',
  './workspace/supertags': 'workspace/supertags/index.ts',
  './workspace/synced-block': 'workspace/synced-block/index.ts',
  './workspace/transclusion': 'vnext/workspace/transclusion/index.ts',
};

export function subpathEntryName(exportKey) {
  if (exportKey === '.') return 'index';
  if (exportKey === './react/virtualized') return 'react/virtualized';
  return `${exportKey.slice(2)}/index`;
}

function copyFilteredDir(srcDir, dstDir) {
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

async function buildLiveVnext() {
  rmSync(STAGE_DIR, { force: true, recursive: true });
  mkdirSync(STAGE_SRC_DIR, { recursive: true });

  copyFilteredDir(
    resolve(PLATE_SRC_DIR, 'vnext'),
    resolve(STAGE_SRC_DIR, 'vnext')
  );
  for (const rel of PURE_SRC_DIRS) {
    copyFilteredDir(resolve(PLATE_SRC_DIR, rel), resolve(STAGE_SRC_DIR, rel));
  }

  // Symlink non-plitejs runtime dependencies needed for tsc declaration emission
  const stageNodeModules = resolve(STAGE_DIR, 'node_modules');
  mkdirSync(stageNodeModules, { recursive: true });
  for (const depName of [
    '@codemirror',
    'fractional-indexing',
    'nanoid',
    'parse5',
    'perfect-freehand',
  ]) {
    const srcDep = resolve(PLATE_PKG_DIR, 'node_modules', depName);
    const dstDep = resolve(stageNodeModules, depName);
    if (existsSync(srcDep) && !existsSync(dstDep)) {
      symlinkSync(srcDep, dstDep, 'dir');
    }
  }

  // Pure zero-plitejs workspace & workspace/react modules
  const PURE_WORKSPACE_FILES = [
    'default-template.ts',
    'document-export.ts',
    'document-menu.ts',
    'document-mutations.ts',
    'document-saver.ts',
    'document-session.ts',
    'document-store.ts',
    'home-hub.ts',
    'import-sanitize.ts',
    'inbox.ts',
    'local-store.ts',
    'panel-layout.ts',
    'preview-guard.ts',
    'save-queue.ts',
    'session-mode.ts',
    'sidebar-tree.ts',
    'state-merge.ts',
    'template-gallery.ts',
    'transclusion-host.ts',
    'version-history.ts',
  ];
  const PURE_WORKSPACE_REACT_FILES = [
    'default-template.ts',
    'document-export.ts',
    'document-session.tsx',
    'editor-bridge.tsx',
    'home-hub.ts',
    'inbox.ts',
    'panel-layout.ts',
    'preview-guard.ts',
    'sidebar-tree.ts',
    'storage-sync.ts',
    'template-gallery.ts',
    'transclusion-host.ts',
  ];
  mkdirSync(resolve(STAGE_SRC_DIR, 'workspace/react'), { recursive: true });
  for (const f of PURE_WORKSPACE_FILES) {
    cpSync(
      resolve(PLATE_SRC_DIR, 'workspace', f),
      resolve(STAGE_SRC_DIR, 'workspace', f)
    );
  }
  for (const f of PURE_WORKSPACE_REACT_FILES) {
    cpSync(
      resolve(PLATE_SRC_DIR, 'workspace/react', f),
      resolve(STAGE_SRC_DIR, 'workspace/react', f)
    );
  }

  mkdirSync(resolve(STAGE_SRC_DIR, 'internal/utils'), { recursive: true });
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'internal/utils/cloneValue.ts'),
    "export { cloneValue } from '../../vnext/core';\n",
    'utf-8'
  );
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'facade.ts'),
    [
      "import type { EditorDocumentRecords } from './vnext/core';",
      'export const readAttachedDocumentRecords = (',
      '  document: Readonly<{ records?: EditorDocumentRecords }>',
      '): EditorDocumentRecords | undefined => {',
      "  const descriptor = Object.getOwnPropertyDescriptor(document, 'records');",
      '  if (descriptor !== undefined) {',
      "    if (Object.hasOwn(descriptor, 'value') && descriptor.value !== undefined) {",
      '      return descriptor.value as EditorDocumentRecords;',
      '    }',
      '    if (descriptor.get !== undefined) return undefined;',
      '  }',
      '  return document.records;',
      '};',
      'export const deriveDocumentValue = <',
      '  V extends Readonly<{ children: readonly unknown[]; records?: EditorDocumentRecords }>,',
      '>(document: V, fields: Partial<V>): V => {',
      '  const next: Record<string, unknown> = {};',
      '  for (const [key, value] of Object.entries(document)) next[key] = value;',
      "  if (!Object.hasOwn(fields, 'records')) {",
      '    const records = readAttachedDocumentRecords(document);',
      '    if (records !== undefined) next.records = records;',
      '  }',
      '  for (const [key, value] of Object.entries(fields)) {',
      '    if (value === undefined) delete next[key];',
      '    else next[key] = value;',
      '  }',
      '  return next as V;',
      '};',
      '',
    ].join('\n'),
    'utf-8'
  );
  mkdirSync(resolve(STAGE_SRC_DIR, 'react/utils'), { recursive: true });
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'react/core.ts'),
    "export * from '../vnext/subpaths/react';\n",
    'utf-8'
  );
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'react/utils/shortcuts.ts'),
    [
      'const OPEN_OVERLAY_SELECTOR = [',
      '  \'[role="dialog"][data-state="open"]\',',
      '  \'[role="alertdialog"][data-state="open"]\',',
      '  \'[data-slot="dialog-content"]\',',
      '  \'[role="menu"][data-state="open"]\',',
      '  \'[role="menu"][data-enter]\',',
      "].join(', ');",
      'const OVERLAY_ANCESTOR_SELECTOR = [',
      '  \'[role="dialog"]\',',
      '  \'[role="alertdialog"]\',',
      '  \'[role="menu"]\',',
      '  \'[role="listbox"]\',',
      "  '[data-radix-popper-content-wrapper]',",
      "].join(', ');",
      'const asTarget = (t: unknown): { closest?: (s: string) => unknown; getAttribute?: (k: string) => string | null; ownerDocument?: { querySelector?: (s: string) => unknown } | null } | null =>',
      "  t && typeof t === 'object' && 'closest' in t ? (t as any) : null;",
      'export const isTypingTarget = (target: unknown): boolean => {',
      '  const el = asTarget(target);',
      '  if (!el?.closest) return false;',
      "  if (el.closest('input, textarea, select')) return true;",
      "  const editable = el.closest('[contenteditable]') as { getAttribute?: (k: string) => string | null } | null;",
      "  return editable?.getAttribute?.('contenteditable') === 'true';",
      '};',
      'export const hasOpenBlockingOverlay = (target: unknown, rootDocument?: { querySelector?: (s: string) => unknown } | null): boolean => {',
      '  const el = asTarget(target);',
      '  if (el?.closest?.(OVERLAY_ANCESTOR_SELECTOR)) return true;',
      "  const q = rootDocument ?? el?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);",
      '  return Boolean(q?.querySelector?.(OPEN_OVERLAY_SELECTOR));',
      '};',
      '',
    ].join('\n'),
    'utf-8'
  );
  mkdirSync(resolve(STAGE_SRC_DIR, 'workspace/transclusion'), {
    recursive: true,
  });
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'workspace/transclusion/index.ts'),
    "export * from '../../vnext/workspace/transclusion';\n",
    'utf-8'
  );
  const collectExportedSymbols = (source) => {
    const types = new Set();
    const values = new Set();
    for (const m of source.matchAll(
      /^export\s+(?:declare\s+)?(type|interface)\s+([A-Za-z_$][\w$]*)/gm
    )) {
      types.add(m[2]);
    }
    for (const m of source.matchAll(
      /^export\s+(?:declare\s+)?(?:async\s+)?(?:function|const|let|var|class|enum)\s+([A-Za-z_$][\w$]*)/gm
    )) {
      values.add(m[1]);
    }
    return { types, values };
  };
  const vnextWorkspaceClientSrc = readFileSync(
    resolve(STAGE_SRC_DIR, 'vnext/workspace/client.ts'),
    'utf-8'
  );
  const vnextWorkspaceSymbols = collectExportedSymbols(vnextWorkspaceClientSrc);
  const vnextWorkspaceAll = new Set([
    ...vnextWorkspaceSymbols.types,
    ...vnextWorkspaceSymbols.values,
  ]);
  const workspaceDisambiguations = [];
  for (const f of PURE_WORKSPACE_FILES) {
    const fileSrc = readFileSync(
      resolve(STAGE_SRC_DIR, 'workspace', f),
      'utf-8'
    );
    const mod = `./${f.replace(/\.ts$/u, '')}`;
    const syms = collectExportedSymbols(fileSrc);
    const dupValues = [...syms.values].filter((n) => vnextWorkspaceAll.has(n));
    const dupTypes = [...syms.types].filter(
      (n) => vnextWorkspaceAll.has(n) && !syms.values.has(n)
    );
    if (dupValues.length > 0) {
      workspaceDisambiguations.push(
        `export { ${dupValues.join(', ')} } from '${mod}';`
      );
    }
    if (dupTypes.length > 0) {
      workspaceDisambiguations.push(
        `export type { ${dupTypes.join(', ')} } from '${mod}';`
      );
    }
  }
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'workspace/entry.ts'),
    [
      "export * from '../vnext/workspace';",
      ...PURE_WORKSPACE_FILES.map(
        (f) => `export * from './${f.replace(/\.ts$/u, '')}';`
      ),
      ...workspaceDisambiguations,
      '',
    ].join('\n'),
    'utf-8'
  );
  const vnextWorkspaceReactSrc = readFileSync(
    resolve(STAGE_SRC_DIR, 'vnext/subpaths/workspace/react/index.ts'),
    'utf-8'
  );
  const vnextWorkspaceReactSyms = collectExportedSymbols(
    vnextWorkspaceReactSrc
  );
  const vnextWorkspaceReactAll = new Set([
    ...vnextWorkspaceReactSyms.types,
    ...vnextWorkspaceReactSyms.values,
  ]);
  const workspaceReactDisambiguations = [];
  for (const f of PURE_WORKSPACE_REACT_FILES.filter(
    (x) => x !== 'storage-sync.ts'
  )) {
    const fileSrc = readFileSync(
      resolve(STAGE_SRC_DIR, 'workspace/react', f),
      'utf-8'
    );
    const mod = `./${f.replace(/\.tsx?$/u, '')}`;
    const syms = collectExportedSymbols(fileSrc);
    const dupValues = [...syms.values].filter((n) =>
      vnextWorkspaceReactAll.has(n)
    );
    const dupTypes = [...syms.types].filter(
      (n) => vnextWorkspaceReactAll.has(n) && !syms.values.has(n)
    );
    if (dupValues.length > 0) {
      workspaceReactDisambiguations.push(
        `export { ${dupValues.join(', ')} } from '${mod}';`
      );
    }
    if (dupTypes.length > 0) {
      workspaceReactDisambiguations.push(
        `export type { ${dupTypes.join(', ')} } from '${mod}';`
      );
    }
  }
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'workspace/react/entry.ts'),
    [
      "export * from '../../vnext/subpaths/workspace/react';",
      ...PURE_WORKSPACE_REACT_FILES.filter((f) => f !== 'storage-sync.ts').map(
        (f) => `export * from './${f.replace(/\.tsx?$/u, '')}';`
      ),
      ...workspaceReactDisambiguations,
      '',
    ].join('\n'),
    'utf-8'
  );

  // Pure-domain internal adapters to vNext
  mkdirSync(resolve(STAGE_SRC_DIR, 'calc'), { recursive: true });
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'calc/index.ts'),
    "export * from '../vnext/calc';\n",
    'utf-8'
  );

  mkdirSync(resolve(STAGE_SRC_DIR, 'core'), { recursive: true });
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'core/index.ts'),
    "export * from '../vnext/subpaths/root';\n",
    'utf-8'
  );

  writeFileSync(
    resolve(STAGE_SRC_DIR, 'features/database/lib/BaseDatabasePlugin.ts'),
    "export * from '../../../vnext/features/database';\n",
    'utf-8'
  );
  writeFileSync(
    resolve(STAGE_SRC_DIR, 'features/database/index.ts'),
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

  writeFileSync(
    resolve(STAGE_SRC_DIR, 'page-chrome/pagination-bridge.internal.ts'),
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

  const entryPoints = {};
  for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
    const abs = resolve(STAGE_SRC_DIR, rel);
    if (!existsSync(abs)) {
      throw new Error(`Missing source file for ${key}: ${abs}`);
    }
    entryPoints[subpathEntryName(key)] = abs;
  }

  const esbuild = resolveEsbuildStrict(REPO_ROOT);
  if (!esbuild) {
    throw new Error('Could not resolve esbuild for platejs vNext build');
  }

  const livePkg = JSON.parse(
    readFileSync(resolve(PLATE_PKG_DIR, 'package.json'), 'utf-8')
  );
  const externalPkgs = new Set([
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    ...Object.keys(livePkg.dependencies ?? {}).filter((k) => k !== 'plitejs'),
    ...Object.keys(livePkg.peerDependencies ?? {}).filter(
      (k) => k !== 'plitejs'
    ),
    ...Object.keys(livePkg.optionalDependencies ?? {}),
  ]);

  rmSync(PLATE_DIST_DIR, { force: true, recursive: true });
  mkdirSync(PLATE_DIST_DIR, { recursive: true });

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
    outdir: PLATE_DIST_DIR,
    platform: 'neutral',
    plugins: [
      {
        name: 'forbid-plitejs',
        setup(build) {
          build.onResolve({ filter: /^plitejs(?:\/|$)/ }, (args) => ({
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

  // Emit real .d.ts files into dist/types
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
      outDir: resolve(PLATE_DIST_DIR, 'types'),
      rootDir: './src',
      skipLibCheck: true,
      strict: true,
      target: 'ES2022',
      types: ['node'],
    },
    include: ['./src/**/*'],
  };
  const dtsConfigPath = resolve(STAGE_DIR, 'tsconfig.dts.json');
  writeFileSync(dtsConfigPath, `${JSON.stringify(dtsTsconfig, null, 2)}\n`);

  const tscBin = resolve(REPO_ROOT, 'node_modules/.bin/tsc');
  const dtsRes = spawnSync(tscBin, ['-p', dtsConfigPath], {
    cwd: STAGE_DIR,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 180_000,
  });
  if (dtsRes.status !== 0) {
    throw new Error(
      `platejs vNext .d.ts build failed (exit ${dtsRes.status}):\n${(dtsRes.stdout + dtsRes.stderr).slice(0, 4000)}`
    );
  }

  // Emit subpath entry .d.ts re-exports matching package.json exports
  for (const [key, rel] of Object.entries(SUBPATH_SOURCE_MAP)) {
    const entryName = subpathEntryName(key);
    const entryDtsPath = resolve(PLATE_DIST_DIR, `${entryName}.d.ts`);
    const targetDtsAbs = resolve(
      PLATE_DIST_DIR,
      'types',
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

  // Fix declaration specifiers to runtime .js extensions
  const fixRes = spawnSync(
    process.execPath,
    [
      resolve(REPO_ROOT, 'tooling/scripts/fix-declaration-specifiers.mjs'),
      PLATE_DIST_DIR,
    ],
    { cwd: PLATE_PKG_DIR, encoding: 'utf-8' }
  );
  if (fixRes.status !== 0) {
    throw new Error(
      `fix-declaration-specifiers failed:\n${fixRes.stdout}\n${fixRes.stderr}`
    );
  }

  // Check zero plitejs imports in built dist
  const rgPlite = spawnSync(
    'rg',
    [
      '-l',
      '--no-ignore',
      'from [\'"]plitejs(/|[\'"])|require\\([\'"]plitejs(/|[\'"])',
      PLATE_DIST_DIR,
    ],
    { cwd: REPO_ROOT, encoding: 'utf-8' }
  );
  if (rgPlite.status === 0 && rgPlite.stdout.trim()) {
    throw new Error(
      `packages/platejs/dist leaked plitejs imports:\n${rgPlite.stdout.trim()}`
    );
  }

  // Verify zero React leakage on headless server/edge subpaths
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
    './telemetry',
    './worker',
  ];
  for (const subpathKey of REACT_FREE_SUBPATHS) {
    const visited = new Set();
    const walk = (filePath) => {
      const abs = resolve(filePath);
      if (visited.has(abs) || !existsSync(abs)) return;
      visited.add(abs);
      const code = readFileSync(abs, 'utf-8');
      if (
        /from\s+['"]react(?:\/|['"-])|require\(['"]react(?:\/|['"-])/u.test(
          code
        )
      ) {
        throw new Error(
          `Built ${subpathKey} transitively imports React in ${relative(PLATE_DIST_DIR, abs)}`
        );
      }
      for (const m of code.matchAll(
        /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gu
      )) {
        walk(resolve(dirname(abs), m[1]));
      }
    };
    walk(resolve(PLATE_DIST_DIR, `${subpathEntryName(subpathKey)}.js`));
  }

  rmSync(STAGE_DIR, { force: true, recursive: true });
  console.log(
    `[platejs] Built unified vNext dist: ${Object.keys(SUBPATH_SOURCE_MAP).length} subpaths, 0 plitejs imports, ${REACT_FREE_SUBPATHS.length} headless subpaths 0-React verified.`
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await buildLiveVnext();
}
