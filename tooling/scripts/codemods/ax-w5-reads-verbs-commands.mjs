#!/usr/bin/env node
/**
 * Deterministic, TypeScript type-aware ts-morph AST codemod for Plate AX-First Wave W5:
 * Migrates legacy `editor.read.*`, `editor.api.*`, `editor.update.<domain>.<verb>`,
 * `editor.plugin(P).{api,read,update}.*`, `tx.<domain>.<verb>`, `tx.insertText`/`tx.deleteText`,
 * raw `tx` node ops, and `tx.command(...)` / `editor.update.command(...)` callsites to pure AX
 * queries, direct verbs, `tx.run(Command)`, and tree-shakeable feature helpers while strictly
 * preserving the Opus Section 1.2 / 2.5 receiver split.
 *
 * Receiver classification uses the real ts-morph TypeChecker over workspace `tsconfig.json`
 * files whenever available, falling back to receiver-agnostic AST analysis only for untyped
 * JS/MJS/JSX/MDX files or synthetic snippets without tsconfig types.
 *
 * Usage:
 *   node tooling/scripts/codemods/ax-w5-reads-verbs-commands.mjs --check [--root=<dir>] [paths...]
 *   node tooling/scripts/codemods/ax-w5-reads-verbs-commands.mjs --write [--root=<dir>] [paths...]
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  lookupPluginSurface,
  PLUGIN_SURFACE_MAP,
  SUBPATH_TO_INTERNAL,
} from './ax-w5-plugin-map.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

function loadTsMorph(cwd = REPO_ROOT) {
  const candidates = [
    join(cwd, 'package.json'),
    join(cwd, 'apps/www/package.json'),
    join(REPO_ROOT, 'apps/www/package.json'),
    import.meta.url,
  ];
  for (const candidate of candidates) {
    try {
      const req = createRequire(candidate);
      return req('ts-morph');
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    'Unable to resolve ts-morph. Ensure workspace dependencies are installed.'
  );
}

const tsMorph = loadTsMorph();
const { Node, Project, QuoteKind, ScriptKind, ts } = tsMorph;

export const SCAN_DIRS = [
  'packages',
  'apps',
  'private-apps',
  'business',
  'api',
  'plate-verify',
  'benchmarks',
  'tooling',
  'content/docs',
];

export const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.next-plite-browser-prod',
  '.tmp',
  '.turbo',
  '.git',
  '.git-private',
  'coverage',
  'build',
  'out',
  '.source',
  '.source-dev',
  'generated',
  '__registry__',
  'test-results',
  'playwright-report',
]);

/**
 * Exact allowlist matching `verify-milestone.mjs` (NO wrapper modules!).
 */
export const ALLOWED_FILES = new Set([
  'packages/platejs/src/core/editor-read.ts',
  'packages/platejs/src/core/kernel-read.ts',
  'packages/platejs/src/core/node-index.ts',
  'packages/platejs/src/core/editor-api.ts',
  'packages/platejs/src/core/editor-update.ts',
  'packages/platejs/src/core/editor-commands.ts',
  'packages/platejs/src/core/editor.ts',
  'packages/platejs/src/core/editor-create.ts',
  'packages/platejs/src/core/editor-plugins.ts',
  'packages/platejs/src/core/types.ts',
  'packages/platejs/src/core/scope-projection.ts',
  'packages/platejs/src/core/input-surfaces.ts',
  'packages/platejs/src/core/surfaces.ts',
  'packages/platejs/src/core/override.ts',
  'packages/platejs/src/core/input-rule-builders.ts',
  'packages/platejs/src/core/plugin-points.ts',
  'packages/platejs/src/subpaths/root/view.ts',
  'packages/platejs/src/subpaths/authored/react/view.ts',
  'packages/platejs/test/ax-w3-tokens-queries.spec.ts',
  'packages/platejs/test/ax-w2-scope-verbs.spec.ts',
  // W6/W7 custom-plugin-API contract, spy, runtime-introspect & negative type-test specs
  // (retired when definePlugin/tx.plugin/editor.api/editor.read bags are removed in W6/W7)
  'apps/www/src/__tests__/package-integration/core-runtime/usePlateEditor-runtime.spec.tsx',
  'packages/platejs/scripts/combobox-invariants.ts',
  'packages/platejs/src/features/ai/syncServerAgent.spec.ts',
  'packages/platejs/src/features/board/lib/BaseBoardPlugin.spec.ts',
  'packages/platejs/src/features/board/lib/BaseBoardPlugin.stroke.spec.ts',
  'packages/platejs/src/features/comments/BaseCommentsPlugin.work.spec.ts',
  'packages/platejs/src/features/find/lib/BaseFindPlugin.oracle-and-work.spec.ts',
  'packages/platejs/src/features/upload/lib/BaseUploadPlugin.typed.spec.ts',
  'packages/platejs/src/lib/editor/withPlite.schema-plugins.spec.ts',
  'packages/platejs/src/lib/plugin/block-insertion.spec.ts',
  'packages/platejs/src/lib/plugin/definePlugin.spec.ts',
  'packages/platejs/src/lib/plugins/html/HtmlPlugin.spec.ts',
  'packages/platejs/src/lib/utils/pluginStageMerge.spec.ts',
  'packages/platejs/src/react/editor/TPlateEditor.spec.ts',
  'packages/platejs/src/react/editor/TPlateEditorCore.spec.ts',
  'packages/platejs/src/react/plugin/definePlugin.spec.ts',
  'packages/platejs/src/react/stores/plate/useEditorPlugin.spec.tsx',
  'packages/platejs/src/subpaths/board/react/boardExport.spec.tsx',
  'packages/platejs/src/subpaths/board/react/BoardSurface.tools.spec.tsx',
  'packages/platejs/type-tests/combobox-input-contracts.ts',
  'packages/platejs/type-tests/editor-alias-core-contracts.ts',
  'plate-verify/src/suites/editor/runtime-introspect.ts',
  'packages/cli/test/codemod.test.ts',
  'packages/cli/test/run-migration.test.ts',
  'tooling/oxlint/rules/plite-model.test.mjs',
  'tooling/oxlint/rules/react-hooks.test.mjs',
  'tooling/oxlint/rules/runtime-isolation.test.mjs',
  'tooling/scripts/codemods/ax-w5-reads-verbs-commands.mjs',
  'tooling/scripts/codemods/ax-w5-reads-verbs-commands.test.mjs',
  'tooling/scripts/codemods/ax-w5-plugin-map.mjs',
]);

/**
 * Exact residual ceilings for W7 bag-bridge / interceptor internals (retired in W7).
 * Any additional legacy call anywhere in these files immediately fails `--check`.
 */
const W7_BRIDGE_BUDGET = new Map([
  ['packages/platejs/src/authored/capability/tx-context.ts', 5],
  ['packages/platejs/src/core/clipboard.ts', 3],
  ['packages/platejs/src/core/commands.ts', 1],
  ['packages/platejs/src/core/queries/editor.ts', 3],
  ['packages/platejs/src/core/reader.ts', 2],
  ['packages/platejs/src/core/scope.ts', 4],
  ['packages/platejs/src/core/shortcut-compiler.ts', 2],
  ['packages/platejs/src/core/transfer-formats.ts', 1],
  ['packages/platejs/src/core/tx-internal.ts', 1],
  ['packages/platejs/src/docx/export/lib/compileStoryRuntime.ts', 1],
  ['packages/platejs/src/features/details/index.ts', 2],
  ['packages/platejs/src/html/html-clipboard.ts', 1],
  ['packages/platejs/src/static/read-editor.ts', 13],
  ['packages/platejs/src/subpaths/store/react/hooks.ts', 2],
]);

export const RAW_OP_ALLOWED_RE =
  /^packages\/platejs\/src\/(?:core\/(?:verbs|queries|tx|commit-pipeline|editor|scope|input-surfaces|repair|plugins-rich|schema)|authored\/|history\/|sync\/)/;

// Core AX verb implementations and core tx/tree dispatchers (NEVER feature wrapper modules).
const CORE_VERB_IMPL_RE =
  /^packages\/platejs\/src\/core\/(?:verbs\/|tx\.ts$|tree\.ts$)/;

function resolveTsLibDir(root) {
  const candidates = [
    join(root, 'node_modules/typescript/lib'),
    join(REPO_ROOT, 'node_modules/typescript/lib'),
  ];
  for (const cand of candidates) {
    if (existsSync(join(cand, 'lib.es5.d.ts'))) return cand;
  }
  for (const base of [root, REPO_ROOT]) {
    const pnpmDir = join(base, 'node_modules/.pnpm');
    if (!existsSync(pnpmDir)) continue;
    try {
      for (const entry of readdirSync(pnpmDir)) {
        if (entry.startsWith('typescript@5.')) {
          const cand = join(pnpmDir, entry, 'node_modules/typescript/lib');
          if (existsSync(join(cand, 'lib.es5.d.ts'))) return cand;
        }
      }
      for (const entry of readdirSync(pnpmDir)) {
        if (entry.startsWith('typescript@')) {
          const cand = join(pnpmDir, entry, 'node_modules/typescript/lib');
          if (existsSync(join(cand, 'lib.es5.d.ts'))) return cand;
        }
      }
    } catch {
      // ignore unreadable pnpm store
    }
  }
  return null;
}

const FACADE_EXPORT_RE =
  /\bexport\s+(?:function|const)\s+getEditor[A-Z]\w*Api\b/;

// --- Origin buckets for core/built-in target symbols ---

export const HELPER_ORIGINS = Object.freeze({
  // core/queries/roots
  blockAt: 'core/queries/roots',
  blockCount: 'core/queries/roots',
  childrenGet: 'core/queries/roots',
  nodeGet: 'core/queries/roots',
  nodeKey: 'core/queries/roots',
  nodesPath: 'core/queries/roots',
  rootGet: 'core/queries/roots',
  rootsGet: 'core/queries/roots',
  valueGet: 'core/queries/roots',

  // core/queries/nodes
  nodesAbove: 'core/queries/nodes',
  nodesBlock: 'core/queries/nodes',
  nodesBlocks: 'core/queries/nodes',
  nodesById: 'core/queries/nodes',
  nodesByType: 'core/queries/nodes',
  nodesChildren: 'core/queries/nodes',
  nodesEntries: 'core/queries/nodes',
  nodesFind: 'core/queries/nodes',
  nodesFirst: 'core/queries/nodes',
  nodesGet: 'core/queries/nodes',
  nodesIsContent: 'core/queries/nodes',
  nodesIsEmpty: 'core/queries/nodes',
  nodesIsInline: 'core/queries/nodes',
  nodesIsVoid: 'core/queries/nodes',
  nodesLast: 'core/queries/nodes',
  nodesLeaf: 'core/queries/nodes',
  nodesParent: 'core/queries/nodes',
  nodesSome: 'core/queries/nodes',
  nodesToArray: 'core/queries/nodes',

  // core/queries/points
  pointsAfter: 'core/queries/points',
  pointsBefore: 'core/queries/points',
  pointsEnd: 'core/queries/points',
  pointsStart: 'core/queries/points',

  // core/queries/ranges
  rangesGet: 'core/queries/ranges',

  // core/queries/schema
  fieldGet: 'core/queries/schema',
  metaGet: 'core/queries/schema',
  recordEntries: 'core/queries/schema',
  recordGet: 'core/queries/schema',
  recordList: 'core/queries/schema',
  recordsGet: 'core/queries/schema',
  schemaCanInsert: 'core/queries/schema',
  schemaCanPlace: 'core/queries/schema',
  schemaElement: 'core/queries/schema',
  schemaGet: 'core/queries/schema',
  schemaIdentity: 'core/queries/schema',
  schemaIsInline: 'core/queries/schema',
  schemaIsVoid: 'core/queries/schema',

  // core/queries/selection
  marksGet: 'core/queries/selection',
  selectionContains: 'core/queries/selection',
  selectionGet: 'core/queries/selection',
  selectionGridCells: 'core/queries/selection',
  selectionIntersects: 'core/queries/selection',
  selectionIsAcrossBlocks: 'core/queries/selection',
  selectionIsAtBlockEnd: 'core/queries/selection',
  selectionIsAtBlockStart: 'core/queries/selection',
  selectionIsCollapsed: 'core/queries/selection',
  selectionIsExpanded: 'core/queries/selection',
  selectionIsValid: 'core/queries/selection',
  selectionNodeEntries: 'core/queries/selection',
  selectionNodeMode: 'core/queries/selection',
  selectionRange: 'core/queries/selection',
  selectionRanges: 'core/queries/selection',

  // core/queries/slice
  fragmentGet: 'core/queries/slice',
  sliceExport: 'core/queries/slice',
  sliceFitContent: 'core/queries/slice',

  // core/queries/text
  textString: 'core/queries/text',

  // core/queries/editor
  canRedo: 'core/queries/editor',
  canUndo: 'core/queries/editor',
  canUpdate: 'core/queries/editor',
  chunksGet: 'core/queries/editor',
  historyClear: 'core/queries/editor',
  historyPending: 'core/queries/editor',
  historyRecord: 'core/queries/editor',
  historyRegister: 'core/queries/editor',
  historyRevert: 'core/queries/editor',
  historySnapshot: 'core/queries/editor',
  indexGet: 'core/queries/editor',
  isEditorFocused: 'core/queries/editor',
  isEditorViewing: 'core/queries/editor',
  lastCommitGet: 'core/queries/editor',
  persistedGet: 'core/queries/editor',
  redo: 'core/queries/editor',
  runtimeSnapshot: 'core/queries/editor',
  settleInput: 'core/queries/editor',
  subscribeTypedText: 'core/queries/editor',
  transferCheck: 'core/queries/editor',
  transferCopy: 'core/queries/editor',
  transferCut: 'core/queries/editor',
  transferMove: 'core/queries/editor',
  transferNodes: 'core/queries/editor',
  undo: 'core/queries/editor',
  uniqueHolder: 'core/queries/editor',

  // core/api-dom
  blurEditor: 'core/api-dom',
  cutClipboard: 'core/api-dom',
  deselectEditor: 'core/api-dom',
  findEventRange: 'core/api-dom',
  focusEditor: 'core/api-dom',
  getEditableElement: 'core/api-dom',
  getEditorRootElement: 'core/api-dom',
  indicateEditorDrag: 'core/api-dom',
  insertClipboardData: 'core/api-dom',
  isEditorComposing: 'core/api-dom',
  readClipboardSlice: 'core/api-dom',
  redrawEditorBlocks: 'core/api-dom',
  resolveDOMNode: 'core/api-dom',
  resolveDOMPoint: 'core/api-dom',
  resolveDOMRange: 'core/api-dom',
  resolveEditorDragTarget: 'core/api-dom',
  resolveEventRange: 'core/api-dom',
  resolveNode: 'core/api-dom',
  resolvePoint: 'core/api-dom',
  resolveRange: 'core/api-dom',
  resolveRangeRect: 'core/api-dom',
  resolveWindow: 'core/api-dom',
  revealEditorTarget: 'core/api-dom',
  scrollEditor: 'core/api-dom',
  scrollEditorIntoView: 'core/api-dom',
  selectEditorDOM: 'core/api-dom',
  startEditorDrag: 'core/api-dom',
  toDOMNode: 'core/api-dom',
  toDOMRange: 'core/api-dom',
  toEditorRange: 'core/api-dom',
  toNode: 'core/api-dom',
  toPath: 'core/api-dom',
  visibleRect: 'core/api-dom',
  writeClipboardSelection: 'core/api-dom',
  writeClipboardSlice: 'core/api-dom',

  // core/commands
  Delete: 'core/commands',
  DeleteSlice: 'core/commands',
  InitializeSelection: 'core/commands',
  InsertBreak: 'core/commands',
  InsertData: 'core/commands',
  InsertNodes: 'core/commands',
  InsertText: 'core/commands',
  MoveSelection: 'core/commands',
  RemoveNodes: 'core/commands',
  ReplaceSlice: 'core/commands',
  SetNodes: 'core/commands',
  ToggleMark: 'core/commands',

  // core/verbs/*
  blocksDuplicate: 'core/verbs/blocks',
  blocksInsert: 'core/verbs/blocks',
  blocksReset: 'core/verbs/blocks',
  blocksSet: 'core/verbs/blocks',
  breakExit: 'core/verbs/break',
  breakInsert: 'core/verbs/break',
  insertText: 'core/verbs/text',
  marksAdd: 'core/verbs/marks',
  marksRemove: 'core/verbs/marks',
  marksSet: 'core/verbs/marks',
  marksSetStored: 'core/verbs/marks',
  nodesInsert: 'core/verbs/insert',
  nodesMerge: 'core/verbs/remove',
  nodesMove: 'core/verbs/remove',
  nodesRemove: 'core/verbs/remove',
  nodesReplace: 'core/verbs/set',
  nodesReplaceChildren: 'core/verbs/set',
  nodesSet: 'core/verbs/set',
  nodesSplit: 'core/verbs/split',
  nodesUnset: 'core/verbs/set',
  nodesUnwrap: 'core/verbs/wrap',
  nodesWrap: 'core/verbs/wrap',
  rootsCreate: 'core/verbs/roots',
  rootsDelete: 'core/verbs/roots',
  rootsFork: 'core/verbs/roots',
  rootsReplace: 'core/verbs/roots',
  selectionCollapse: 'core/verbs/selection',
  selectionMove: 'core/verbs/selection',
  selectionSet: 'core/verbs/selection',
  selectionSetNodes: 'core/verbs/selection',
  sliceDelete: 'core/verbs/slice',
  sliceReplace: 'core/verbs/slice',
  textDelete: 'core/verbs/delete',
  textDeleteAt: 'core/verbs/text-at',
  textDeleteBackward: 'core/verbs/delete',
  textDeleteForward: 'core/verbs/delete',
  textInsert: 'core/verbs/text',
  textInsertAt: 'core/verbs/text-at',
  toggleMark: 'core/verbs/marks',
  valueRepair: 'core/verbs/value',
  valueReplace: 'core/verbs/value',

  // Feature subpaths
  htmlParse: 'html',
  htmlParseDocument: 'html',
  htmlParseSlice: 'html',
  htmlSerialize: 'html',

  markdownDecodeMdast: 'markdown',
  markdownDeserialize: 'markdown',
  markdownEncodeMdast: 'markdown',
  markdownParse: 'markdown',
  markdownParseInline: 'markdown',
  markdownParsePlaceholders: 'markdown',
  markdownParseSlice: 'markdown',
  markdownSerialize: 'markdown',
  markdownStream: 'markdown',

  localSyncCompact: 'sync',
  localSyncConflicts: 'sync',
  localSyncExport: 'sync',
  localSyncExportAuditChain: 'sync',
  localSyncFlush: 'sync',
  localSyncFrontiers: 'sync',
  localSyncImportBatch: 'sync',
  localSyncLaggingWriters: 'sync',
  localSyncMergeEpochs: 'sync',
  localSyncResolveConflicts: 'sync',
  localSyncRotateEpoch: 'sync',
  localSyncSubscribe: 'sync',
  localSyncUnreadable: 'sync',
  localSyncVerifyProvenance: 'sync',
  localSyncVersionVector: 'sync',
  localSyncWhenReady: 'sync',
  syncDecide: 'sync',
  syncDisconnect: 'sync',
  syncGetCommittedLog: 'sync',
  syncGetKeptItems: 'sync',
  syncGetPendingOutbound: 'sync',
  syncGetPersistedState: 'sync',
  syncKept: 'sync',
  syncRecover: 'sync',
  syncRemoteCursors: 'sync',
  syncSetOnline: 'sync',
  syncSetPresenceMeta: 'sync',
  syncStatus: 'sync',
  syncSubscribeEvent: 'sync',
  syncSubscribeKept: 'sync',
  syncSubscribeStatus: 'sync',
  syncWhenSynced: 'sync',

  authoredCanRewind: 'authored',
  authoredChange: 'authored',
  authoredChanges: 'authored',
  authoredDecide: 'authored',
  authoredDetails: 'authored',
  authoredGridLocked: 'authored',
  authoredGroups: 'authored',
  authoredProposeComparison: 'authored',
  authoredReviewOf: 'authored',
  authoredRewind: 'authored',
  authoredSetView: 'authored',
  authoredSubscribeRefusals: 'authored',
  authoredView: 'authored',
  authoredViewBlocks: 'authored',
});

// --- Mapping tables ---

/** `editor.read.<path>` -> pure query function (call form) */
export const READ_CALL_MAP = Object.freeze({
  'authored.canRewind': 'authoredCanRewind',
  'authored.change': 'authoredChange',
  'authored.changes': 'authoredChanges',
  'authored.details': 'authoredDetails',
  'authored.gridLocked': 'authoredGridLocked',
  'authored.groups': 'authoredGroups',
  'authored.reviewOf': 'authoredReviewOf',
  'authored.view': 'authoredView',
  'authored.viewBlocks': 'authoredViewBlocks',
  blockAt: 'blockAt',
  blockCount: 'blockCount',
  children: 'childrenGet',
  chunks: 'chunksGet',
  fragment: 'fragmentGet',
  getField: 'fieldGet',
  history: 'historySnapshot',
  'history.canRedo': 'canRedo',
  'history.canUndo': 'canUndo',
  'history.hasRedo': 'canRedo',
  'history.hasUndo': 'canUndo',
  'history.pending': 'historyPending',
  index: 'indexGet',
  key: 'nodeKey',
  lastCommit: 'lastCommitGet',
  marks: 'marksGet',
  meta: 'metaGet',
  node: 'nodeGet',
  nodes: 'nodesEntries',
  'nodes.above': 'nodesAbove',
  'nodes.block': 'nodesBlock',
  'nodes.blocks': 'nodesBlocks',
  'nodes.byId': 'nodesById',
  'nodes.byType': 'nodesByType',
  'nodes.children': 'nodesChildren',
  'nodes.entries': 'nodesEntries',
  'nodes.find': 'nodesFind',
  'nodes.first': 'nodesFirst',
  'nodes.fragment': 'fragmentGet',
  'nodes.get': 'nodesGet',
  'nodes.isContent': 'nodesIsContent',
  'nodes.isEmpty': 'nodesIsEmpty',
  'nodes.isInline': 'nodesIsInline',
  'nodes.isVoid': 'nodesIsVoid',
  'nodes.last': 'nodesLast',
  'nodes.leaf': 'nodesLeaf',
  'nodes.levels': 'nodesEntries',
  'nodes.parent': 'nodesParent',
  'nodes.path': 'nodesPath',
  'nodes.some': 'nodesSome',
  'nodes.string': 'textString',
  'nodes.toArray': 'nodesToArray',
  persisted: 'persistedGet',
  'points.after': 'pointsAfter',
  'points.before': 'pointsBefore',
  'points.end': 'pointsEnd',
  'points.start': 'pointsStart',
  'ranges.get': 'rangesGet',
  record: 'recordGet',
  records: 'recordsGet',
  'records.entries': 'recordEntries',
  'records.get': 'recordGet',
  'records.list': 'recordList',
  root: 'rootGet',
  roots: 'rootsGet',
  'runtime.snapshot': 'runtimeSnapshot',
  'schema.canPlace': 'schemaCanPlace',
  selection: 'selectionGet',
  'selection.contains': 'selectionContains',
  'selection.grid': 'selectionGridCells',
  'selection.intersects': 'selectionIntersects',
  'selection.isAcrossBlocks': 'selectionIsAcrossBlocks',
  'selection.isAtBlockEnd': 'selectionIsAtBlockEnd',
  'selection.isAtBlockStart': 'selectionIsAtBlockStart',
  'selection.isCollapsed': 'selectionIsCollapsed',
  'selection.isExpanded': 'selectionIsExpanded',
  'selection.isValid': 'selectionIsValid',
  'selection.nodeMode': 'selectionNodeMode',
  'selection.nodes': 'selectionNodeEntries',
  'selection.range': 'selectionRange',
  'selection.ranges': 'selectionRanges',
  'selection.value': 'selectionGet',
  'slice.export': 'sliceExport',
  'slice.fitContent': 'sliceFitContent',
  'text.string': 'textString',
  transaction: 'canUpdate',
  'transfer.check': 'transferCheck',
  'transfer.nodes': 'transferNodes',
  'unique.holder': 'uniqueHolder',
  value: 'valueGet',
  'view.isFocused': 'isEditorFocused',
  'view.isViewing': 'isEditorViewing',
});

/** 0-arg `editor.read.<path>()` -> `<receiver>.state.<prop>` */
export const READ_STATE_PROP_MAP = Object.freeze({
  docVersion: 'docVersion',
  readOnly: 'readOnly',
  revision: 'version',
  selectionVersion: 'selectionVersion',
  version: 'version',
  'view.isReadOnly': 'readOnly',
  'view.root': 'root',
});

/** `editor.api.<path>(...args)` -> direct feature function */
export const API_CALL_MAP = Object.freeze({
  'authored.decide': 'authoredDecide',
  'authored.proposeComparison': 'authoredProposeComparison',
  'authored.rewind': 'authoredRewind',
  'authored.setView': 'authoredSetView',
  'authored.subscribeRefusals': 'authoredSubscribeRefusals',
  'dom.blur': 'blurEditor',
  'dom.clipboard.cut': 'cutClipboard',
  'dom.clipboard.insertData': 'insertClipboardData',
  'dom.clipboard.readSlice': 'readClipboardSlice',
  'dom.clipboard.writeSelection': 'writeClipboardSelection',
  'dom.clipboard.writeSlice': 'writeClipboardSlice',
  'dom.deselect': 'deselectEditor',
  'dom.drag.indicate': 'indicateEditorDrag',
  'dom.drag.resolveTarget': 'resolveEditorDragTarget',
  'dom.drag.start': 'startEditorDrag',
  'dom.editable': 'getEditableElement',
  'dom.findEventRange': 'findEventRange',
  'dom.focus': 'focusEditor',
  'dom.isComposing': 'isEditorComposing',
  'dom.isFocused': 'isEditorFocused',
  'dom.redrawBlocks': 'redrawEditorBlocks',
  'dom.resolveDOMNode': 'resolveDOMNode',
  'dom.resolveDOMPoint': 'resolveDOMPoint',
  'dom.resolveDOMRange': 'resolveDOMRange',
  'dom.resolveEventRange': 'resolveEventRange',
  'dom.resolveNode': 'resolveNode',
  'dom.resolvePoint': 'resolvePoint',
  'dom.resolveRange': 'resolveRange',
  'dom.resolveRangeRect': 'resolveRangeRect',
  'dom.resolveWindow': 'resolveWindow',
  'dom.reveal': 'revealEditorTarget',
  'dom.root': 'getEditorRootElement',
  'dom.scroll': 'scrollEditor',
  'dom.scrollIntoView': 'scrollEditorIntoView',
  'dom.select': 'selectEditorDOM',
  'dom.toDOMNode': 'toDOMNode',
  'dom.toDOMRange': 'toDOMRange',
  'dom.toEditorRange': 'toEditorRange',
  'dom.toNode': 'toNode',
  'dom.toPath': 'toPath',
  'dom.visibleRect': 'visibleRect',
  'history.canRedo': 'canRedo',
  'history.canUndo': 'canUndo',
  'history.clear': 'historyClear',
  'history.hasRedo': 'canRedo',
  'history.hasUndo': 'canUndo',
  'history.pending': 'historyPending',
  'history.record': 'historyRecord',
  'history.redo': 'redo',
  'history.register': 'historyRegister',
  'history.revert': 'historyRevert',
  'history.undo': 'undo',
  'html.parse': 'htmlParse',
  'html.parseDocument': 'htmlParseDocument',
  'html.parseSlice': 'htmlParseSlice',
  'html.serialize': 'htmlSerialize',
  'localSync.compact': 'localSyncCompact',
  'localSync.conflicts': 'localSyncConflicts',
  'localSync.export': 'localSyncExport',
  'localSync.exportAuditChain': 'localSyncExportAuditChain',
  'localSync.flush': 'localSyncFlush',
  'localSync.frontiers': 'localSyncFrontiers',
  'localSync.importBatch': 'localSyncImportBatch',
  'localSync.laggingWriters': 'localSyncLaggingWriters',
  'localSync.mergeEpochs': 'localSyncMergeEpochs',
  'localSync.resolveConflicts': 'localSyncResolveConflicts',
  'localSync.rotateEpoch': 'localSyncRotateEpoch',
  'localSync.subscribe': 'localSyncSubscribe',
  'localSync.unreadable': 'localSyncUnreadable',
  'localSync.verifyProvenance': 'localSyncVerifyProvenance',
  'localSync.versionVector': 'localSyncVersionVector',
  'localSync.whenReady': 'localSyncWhenReady',
  'markdown.decodeMdast': 'markdownDecodeMdast',
  'markdown.deserialize': 'markdownDeserialize',
  'markdown.encodeMdast': 'markdownEncodeMdast',
  'markdown.parse': 'markdownParse',
  'markdown.parseInline': 'markdownParseInline',
  'markdown.parsePlaceholders': 'markdownParsePlaceholders',
  'markdown.parseSlice': 'markdownParseSlice',
  'markdown.serialize': 'markdownSerialize',
  'markdown.stream': 'markdownStream',
  'react.settleInput': 'settleInput',
  'react.subscribeTypedText': 'subscribeTypedText',
  'sync.decide': 'syncDecide',
  'sync.disconnect': 'syncDisconnect',
  'sync.getCommittedLog': 'syncGetCommittedLog',
  'sync.getKeptItems': 'syncGetKeptItems',
  'sync.getPendingOutbound': 'syncGetPendingOutbound',
  'sync.getPersistedState': 'syncGetPersistedState',
  'sync.kept': 'syncKept',
  'sync.recover': 'syncRecover',
  'sync.remoteCursors': 'syncRemoteCursors',
  'sync.setOnline': 'syncSetOnline',
  'sync.setPresenceMeta': 'syncSetPresenceMeta',
  'sync.status': 'syncStatus',
  'sync.subscribeEvent': 'syncSubscribeEvent',
  'sync.subscribeKept': 'syncSubscribeKept',
  'sync.subscribeStatus': 'syncSubscribeStatus',
  'sync.whenSynced': 'syncWhenSynced',
  'transfer.check': 'transferCheck',
  'transfer.copy': 'transferCopy',
  'transfer.cut': 'transferCut',
  'transfer.insertData': 'insertClipboardData',
  'transfer.move': 'transferMove',
  'transfer.paste': 'insertClipboardData',
});

/** `tx.<domain>.<method>(...args)` -> direct verb/query (NO overrides!) */
export const TX_DOMAIN_MAP = Object.freeze({
  'blocks.duplicate': 'blocksDuplicate',
  'blocks.insert': 'blocksInsert',
  'blocks.reset': 'blocksReset',
  'blocks.set': 'blocksSet',
  'break.exit': 'breakExit',
  'break.insert': 'breakInsert',
  'marks.add': 'marksAdd',
  'marks.remove': 'marksRemove',
  'marks.set': 'marksSet',
  'marks.setStored': 'marksSetStored',
  'marks.toggle': 'toggleMark',
  'nodes.above': 'nodesAbove',
  'nodes.block': 'nodesBlock',
  'nodes.blocks': 'nodesBlocks',
  'nodes.byId': 'nodesById',
  'nodes.children': 'nodesChildren',
  'nodes.entries': 'nodesEntries',
  'nodes.find': 'nodesFind',
  'nodes.get': 'nodesGet',
  'nodes.insert': 'nodesInsert',
  'nodes.isContent': 'nodesIsContent',
  'nodes.merge': 'nodesMerge',
  'nodes.move': 'nodesMove',
  'nodes.remove': 'nodesRemove',
  'nodes.replace': 'nodesReplace',
  'nodes.replaceChildren': 'nodesReplaceChildren',
  'nodes.set': 'nodesSet',
  'nodes.some': 'nodesSome',
  'nodes.split': 'nodesSplit',
  'nodes.toArray': 'nodesToArray',
  'nodes.unset': 'nodesUnset',
  'nodes.unwrap': 'nodesUnwrap',
  'nodes.wrap': 'nodesWrap',
  'points.after': 'pointsAfter',
  'points.before': 'pointsBefore',
  'points.end': 'pointsEnd',
  'points.start': 'pointsStart',
  'ranges.get': 'rangesGet',
  'roots.create': 'rootsCreate',
  'roots.delete': 'rootsDelete',
  'roots.fork': 'rootsFork',
  'roots.replace': 'rootsReplace',
  'selection.collapse': 'selectionCollapse',
  'selection.move': 'selectionMove',
  'selection.nodeMode': 'selectionNodeMode',
  'selection.select': 'selectionSet',
  'selection.set': 'selectionSet',
  'selection.setNodes': 'selectionSetNodes',
  'slice.delete': 'sliceDelete',
  'slice.get': 'sliceExport',
  'slice.replace': 'sliceReplace',
  'text.delete': 'textDelete',
  'text.deleteBackward': 'textDeleteBackward',
  'text.deleteForward': 'textDeleteForward',
  'text.insert': 'textInsert',
  'text.string': 'textString',
  'unique.holder': 'uniqueHolder',
  'value.get': 'valueGet',
  'value.repair': 'valueRepair',
  'value.replace': 'valueReplace',
});

/** Non-overridable `editor.update.<domain>.<verb>` -> `editor.update((tx) => <verb>(tx, ...))` */
export const UPDATE_VERB_MAP = Object.freeze({
  'blocks.duplicate': { fn: 'blocksDuplicate', returnVal: true },
  'blocks.insert': { fn: 'blocksInsert', returnVal: true },
  'blocks.reset': { fn: 'blocksReset', returnVal: true },
  'blocks.set': { fn: 'blocksSet', returnVal: true },
  'break.exit': { fn: 'breakExit', returnVal: false },
  'marks.add': { fn: 'marksAdd', returnVal: false },
  'marks.remove': { fn: 'marksRemove', returnVal: false },
  'marks.set': { fn: 'marksSet', returnVal: false },
  'marks.setStored': { fn: 'marksSetStored', returnVal: false },
  'nodes.merge': { fn: 'nodesMerge', returnVal: false },
  'nodes.move': { fn: 'nodesMove', returnVal: false },
  'nodes.replace': { fn: 'nodesReplace', returnVal: false },
  'nodes.replaceChildren': { fn: 'nodesReplaceChildren', returnVal: false },
  'nodes.split': { fn: 'nodesSplit', returnVal: false },
  'nodes.unset': { fn: 'nodesUnset', returnVal: false },
  'nodes.unwrap': { fn: 'nodesUnwrap', returnVal: false },
  'nodes.wrap': { fn: 'nodesWrap', returnVal: false },
  'roots.create': { fn: 'rootsCreate', returnVal: false },
  'roots.delete': { fn: 'rootsDelete', returnVal: false },
  'roots.fork': { fn: 'rootsFork', returnVal: false },
  'roots.replace': { fn: 'rootsReplace', returnVal: false },
  'selection.collapse': { fn: 'selectionCollapse', returnVal: false },
  'selection.set': { fn: 'selectionSet', returnVal: false },
  'selection.setNodes': { fn: 'selectionSetNodes', returnVal: false },
  'value.repair': { fn: 'valueRepair', returnVal: false },
  'value.replace': { fn: 'valueReplace', returnVal: false },
});

/**
 * Overridable `editor.update.<domain>.<verb>` -> `editor.update((tx) => { tx.run(Command, ...); })`
 * Preserves the full plugin `around(...)` override chain (including `nodes.insert`, `nodes.set`, `nodes.remove`).
 */
export const OVERRIDABLE_UPDATE_MAP = Object.freeze({
  'break.insert': 'InsertBreak',
  'marks.toggle': 'ToggleMark',
  'nodes.insert': 'InsertNodes',
  'nodes.remove': 'RemoveNodes',
  'nodes.set': 'SetNodes',
  'selection.move': 'MoveSelection',
  'slice.delete': 'DeleteSlice',
  'slice.replace': 'ReplaceSlice',
  'text.delete': 'Delete',
  'text.deleteBackward': 'DeleteBackward',
  'text.deleteForward': 'DeleteForward',
  'text.insert': 'InsertText',
});

/** Built-in command literal or `editorCommands.*` / `domCommands.*` -> Command token */
export const COMMAND_TOKEN_MAP = Object.freeze({
  delete: 'Delete',
  deleteSlice: 'DeleteSlice',
  initializeSelection: 'InitializeSelection',
  insertBreak: 'InsertBreak',
  insertData: 'InsertData',
  insertNodes: 'InsertNodes',
  insertText: 'InsertText',
  moveSelection: 'MoveSelection',
  removeNodes: 'RemoveNodes',
  replaceSlice: 'ReplaceSlice',
  setNodes: 'SetNodes',
  toggleMark: 'ToggleMark',
});

// W5 boundary exclusion: `tx.history.*` (transaction history batch/skip/isolate/restore tags)
// and `tx.value()` (0-arg raw transaction value accessor) stay on Transaction in W5 and are
// intentionally excluded from the AX-W5 verb/query codemod surface.
const TX_BAG_DOMAINS = new Set([
  'blocks',
  'break',
  'diff',
  'marks',
  'nodes',
  'points',
  'ranges',
  'roots',
  'selection',
  'slice',
  'text',
]);

const UPDATE_BAG_DOMAINS = new Set([
  'authored',
  'blocks',
  'break',
  'diff',
  'link',
  'marks',
  'nodes',
  'roots',
  'selection',
  'slice',
  'table',
  'text',
  'value',
]);

const UPDATE_VERB_NAMES = new Set([
  ...Object.keys(UPDATE_VERB_MAP).map((k) => k.split('.')[1]),
  ...Object.keys(OVERRIDABLE_UPDATE_MAP).map((k) => k.split('.')[1]),
  'command',
]);

const API_READ_BAG_DOMAINS = new Set([
  'authored',
  'blocks',
  'break',
  'diff',
  'dom',
  'history',
  'html',
  'link',
  'localSync',
  'markdown',
  'marks',
  'nodes',
  'points',
  'ranges',
  'roots',
  'selection',
  'slice',
  'sync',
  'table',
  'text',
]);

const RAW_TX_OPS = new Set([
  'insertNodes',
  'moveNode',
  'removeNodes',
  'setNodeProps',
  'splitNode',
]);

const READ_BAG_ROOT_PROPS = new Set([
  ...API_READ_BAG_DOMAINS,
  ...Object.keys(READ_CALL_MAP).map((k) => k.split('.')[0]),
  ...Object.keys(READ_STATE_PROP_MAP).map((k) => k.split('.')[0]),
  'schema',
  'transfer',
  'view',
]);

/** Receiver-agnostic prefilter (NEVER gates on variable name!). */
const QUICK_FILTER_RE =
  /\.(?:read|api|update|command|plugin|insertText|deleteText|insertNodes|removeNodes|moveNode|splitNode|setNodeProps|nodes|points|ranges|text|blocks|marks|break|slice|selection|roots|diff|view|schema)\b|\[\s*['"](?:read|api|update|nodes|points|ranges|text|blocks|marks|break|slice|selection|roots|diff|command)['"]\s*\]|\{\s*[^}\n]*\b(?:read|api|update|nodes|points|ranges|text|blocks|marks|break|slice|selection|roots|diff|command|schema)\b|\bgetEditor[A-Z]\w*Api\b/;

const NON_PLATE_RECEIVERS = new Set([
  'console',
  'crypto',
  'db',
  'document',
  'fetch',
  'floating',
  'knowledgeGraph',
  'fs',
  'http',
  'https',
  'indexedDB',
  'localStorage',
  'location',
  'navigator',
  'page',
  'process',
  'req',
  'request',
  'res',
  'response',
  'sessionStorage',
  'sql',
  'sqlite',
  'storage',
  'stream',
  'window',
]);

const EDITOR_TYPE_NAMES = new Set([
  'CoreEditor',
  'Editor',
  'EditorController',
  'EditorView',
  'MountedEditor',
  'PlateEditor',
  'TPlateEditor',
]);

const TX_TYPE_NAMES = new Set([
  'CanTransaction',
  'EditorCanTransaction',
  'EditorUpdateTransaction',
  'PluginTransaction',
  'Transaction',
  'TxDraft',
]);

const READ_BAG_TYPE_NAMES = new Set(['CommandReadState', 'EditorRead']);

function toPosix(p) {
  return p.replaceAll('\\', '/');
}

function scriptKindForPath(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.tsx') return ScriptKind.TSX;
  if (ext === '.jsx') return ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ScriptKind.JS;
  return ScriptKind.TS;
}

function relativeModuleSpecifier(fromRelFile, toRelTarget) {
  const fromDir = posix.dirname(toPosix(fromRelFile));
  let rel = posix.relative(fromDir, toPosix(toRelTarget));
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

function isTestFile(relFilePath) {
  return /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(relFilePath);
}

/**
 * Resolves the canonical tree-shakeable import module specifier for a helper
 * (either a core/built-in helper in `HELPER_ORIGINS` or a feature `{ subpath, internalPath }`),
 * preserving zero circular imports inside `packages/platejs/src/core/` and
 * zero `core/verbs/* -> core/queries/*` violations.
 */
export function resolveImportModuleForHelper(
  helperName,
  relFilePath,
  existingImportModules,
  explicitTarget = null
) {
  const normFile = toPosix(relFilePath || '');
  const inPlateSrc = normFile.startsWith('packages/platejs/src/');
  const isSpec = isTestFile(normFile);
  const hasPlateRoot = existingImportModules.has('platejs');
  const hasPlateCore = existingImportModules.has('platejs/core');

  if (explicitTarget) {
    const { internalPath, subpath } = explicitTarget;
    if (!inPlateSrc || (isSpec && (hasPlateRoot || hasPlateCore))) {
      return subpath;
    }
    const targetInternal = internalPath ?? SUBPATH_TO_INTERNAL[subpath];
    if (targetInternal) {
      return relativeModuleSpecifier(normFile, targetInternal);
    }
    if (subpath === 'platejs' || subpath === 'platejs/core') {
      return relativeModuleSpecifier(normFile, 'packages/platejs/src/core');
    }
    return subpath;
  }

  const origin = HELPER_ORIGINS[helperName];
  if (!origin) return 'platejs';

  // External packages/apps/private-apps/tests/docs OR spec files already importing 'platejs'
  if (!inPlateSrc || (isSpec && (hasPlateRoot || hasPlateCore))) {
    if (origin === 'html') {
      return existingImportModules.has('platejs/html')
        ? 'platejs/html'
        : 'platejs';
    }
    if (origin === 'markdown') return 'platejs/markdown';
    if (origin === 'sync') return 'platejs/sync';
    if (origin === 'authored') return 'platejs/authored';
    if (hasPlateCore && !hasPlateRoot) return 'platejs/core';
    return 'platejs';
  }

  // Inside packages/platejs/src/core/: import the exact leaf module (NEVER ./index or ..).
  if (normFile.startsWith('packages/platejs/src/core/')) {
    if (origin.startsWith('core/')) {
      return relativeModuleSpecifier(
        normFile,
        `packages/platejs/src/${origin}`
      );
    }
    return relativeModuleSpecifier(normFile, `packages/platejs/src/${origin}`);
  }

  // Inside packages/platejs/src/<other>/: import leaf API modules directly to avoid pulling feature barrels.
  if (origin === 'html') {
    return relativeModuleSpecifier(
      normFile,
      'packages/platejs/src/html/editor-html'
    );
  }
  if (origin === 'markdown') {
    return relativeModuleSpecifier(
      normFile,
      'packages/platejs/src/markdown/lib/editor-markdown'
    );
  }
  if (origin === 'sync') {
    return relativeModuleSpecifier(normFile, 'packages/platejs/src/sync/api');
  }
  if (origin === 'authored') {
    return relativeModuleSpecifier(
      normFile,
      'packages/platejs/src/authored/api'
    );
  }

  // Inside packages/platejs/src/dom/ or subpaths/ or features/ -> relative path to core
  return relativeModuleSpecifier(normFile, 'packages/platejs/src/core');
}

function createMorphProject() {
  return new Project({
    compilerOptions: {
      allowJs: true,
      jsx: 1,
      target: 99,
    },
    manipulationSettings: {
      quoteKind: QuoteKind.Single,
    },
    useInMemoryFileSystem: true,
  });
}

/**
 * Lazily caches real `ts-morph` `Project` instances keyed by nearest workspace `tsconfig.json`
 * so TypeScript's TypeChecker resolves receiver types across `packages/`, `apps/`, `private-apps/`, etc.
 */
class WorkspaceProjectPool {
  constructor(root) {
    this.root = resolve(root);
    this.byTsConfig = new Map();
    this.tsConfigCache = new Map();
    this.fallbackProject = createMorphProject();
  }

  findNearestTsConfig(absFilePath) {
    const ext = extname(absFilePath).toLowerCase();
    if (!['.ts', '.tsx', '.mts', '.cts'].includes(ext)) return null;
    let dir = dirname(absFilePath);
    const visited = [];
    while (true) {
      if (this.tsConfigCache.has(dir)) {
        const hit = this.tsConfigCache.get(dir);
        for (const v of visited) this.tsConfigCache.set(v, hit);
        return hit;
      }
      visited.push(dir);
      const candidate = join(dir, 'tsconfig.json');
      if (existsSync(candidate)) {
        for (const v of visited) this.tsConfigCache.set(v, candidate);
        return candidate;
      }
      if (dir === this.root || dir === dirname(dir)) break;
      dir = dirname(dir);
    }
    for (const v of visited) this.tsConfigCache.set(v, null);
    return null;
  }

  getProjectForFile(absFilePath) {
    const tsConfigFilePath = this.findNearestTsConfig(absFilePath);
    if (!tsConfigFilePath) return null;
    if (this.byTsConfig.has(tsConfigFilePath)) {
      return this.byTsConfig.get(tsConfigFilePath);
    }
    try {
      const proj = new Project({
        manipulationSettings: { quoteKind: QuoteKind.Single },
        skipAddingFilesFromTsConfig: true,
        skipFileDependencyResolution: false,
        tsConfigFilePath,
      });
      this.byTsConfig.set(tsConfigFilePath, proj);
      return proj;
    } catch {
      this.byTsConfig.set(tsConfigFilePath, null);
      return null;
    }
  }
}

function collectBindingNames(nameNode, out) {
  if (!nameNode) return;
  if (Node.isIdentifier(nameNode)) {
    out.add(nameNode.getText());
    return;
  }
  if (
    Node.isObjectBindingPattern(nameNode) ||
    Node.isArrayBindingPattern(nameNode)
  ) {
    for (const el of nameNode.getElements()) {
      if (Node.isBindingElement(el)) {
        collectBindingNames(el.getNameNode(), out);
      }
    }
  }
}

function collectDeclaredNames(sourceFile) {
  const names = new Set();
  for (const imp of sourceFile.getImportDeclarations()) {
    const def = imp.getDefaultImport();
    if (def) names.add(def.getText());
    const ns = imp.getNamespaceImport();
    if (ns) names.add(ns.getText());
    for (const named of imp.getNamedImports()) {
      names.add(named.getAliasNode()?.getText() ?? named.getName());
    }
  }
  for (const stmt of sourceFile.getStatements()) {
    if (Node.isVariableStatement(stmt)) {
      for (const decl of stmt.getDeclarations()) {
        collectBindingNames(decl.getNameNode(), names);
      }
    } else if (
      Node.isFunctionDeclaration(stmt) ||
      Node.isClassDeclaration(stmt) ||
      Node.isEnumDeclaration(stmt) ||
      Node.isInterfaceDeclaration(stmt) ||
      Node.isTypeAliasDeclaration(stmt)
    ) {
      const n = stmt.getName();
      if (n) names.add(n);
    }
  }
  return names;
}

function collectAllNestedDeclaredNames(sourceFile) {
  const names = new Set();
  sourceFile.forEachDescendant((node) => {
    if (Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node)) {
      collectBindingNames(node.getNameNode(), names);
    } else if (
      (Node.isFunctionDeclaration(node) ||
        Node.isFunctionExpression(node) ||
        Node.isClassDeclaration(node)) &&
      node.getName()
    ) {
      names.add(node.getName());
    }
  });
  return names;
}

function pickLocalAlias(helperName, occupied) {
  const base = `plate${helperName[0].toUpperCase()}${helperName.slice(1)}`;
  if (!occupied.has(base)) return base;
  let i = 2;
  while (occupied.has(`${base}${i}`)) i += 1;
  return `${base}${i}`;
}

function pickTxParamName(node) {
  const shadowed = new Set();
  let cur = node;
  while (cur && !Node.isSourceFile(cur)) {
    if (
      Node.isFunctionDeclaration(cur) ||
      Node.isFunctionExpression(cur) ||
      Node.isArrowFunction(cur) ||
      Node.isMethodDeclaration(cur)
    ) {
      for (const p of cur.getParameters()) {
        collectBindingNames(p.getNameNode(), shadowed);
      }
    }
    if (Node.isBlock(cur)) {
      for (const s of cur.getStatements()) {
        if (Node.isVariableStatement(s)) {
          for (const d of s.getDeclarations()) {
            collectBindingNames(d.getNameNode(), shadowed);
          }
        }
      }
    }
    cur = cur.getParent();
  }
  if (!shadowed.has('tx')) return 'tx';
  if (!shadowed.has('t')) return 't';
  let i = 2;
  while (shadowed.has(`tx${i}`)) i += 1;
  return `tx${i}`;
}

function unwrapExpr(expr) {
  let base = expr;
  while (
    base &&
    (Node.isParenthesizedExpression(base) ||
      Node.isAsExpression(base) ||
      Node.isNonNullExpression(base) ||
      (typeof Node.isSatisfiesExpression === 'function' &&
        Node.isSatisfiesExpression(base)))
  ) {
    base = base.getExpression();
  }
  return base;
}

/**
 * Classifies a TypeScript `Type` into one of:
 *   `'editor' | 'tx' | 'root-tx' | 'read-bag' | 'plugin-portal' | 'non-plate' | 'unknown'`
 */
function classifyTsType(rawType, depth = 0) {
  if (!rawType || depth > 4) return 'unknown';

  const type = rawType.getNonNullableType
    ? rawType.getNonNullableType()
    : rawType;

  if (type.isAny() || type.isUnknown() || type.isNever()) {
    return 'unknown';
  }

  if (type.isUnion()) {
    let sawUnknown = false;
    for (const part of type.getUnionTypes()) {
      if (part.isNull() || part.isUndefined()) continue;
      const k = classifyTsType(part, depth + 1);
      if (
        k === 'editor' ||
        k === 'tx' ||
        k === 'root-tx' ||
        k === 'read-bag' ||
        k === 'plugin-portal'
      ) {
        return k;
      }
      if (k === 'unknown') sawUnknown = true;
    }
    return sawUnknown ? 'unknown' : 'non-plate';
  }

  const has = (prop) => Boolean(type.getProperty(prop));

  if (
    has('tags') &&
    (has('nodes') || has('selection') || has('plugin') || has('setSelection'))
  ) {
    return 'tx';
  }

  if (has('insertText') && has('setSelection') && has('getValue')) {
    if (has('run') || has('nodes') || has('text') || has('pushStep')) {
      return 'tx';
    }
    return 'root-tx';
  }

  if (has('~state')) {
    if (has('insertText') && has('setSelection')) {
      return 'tx';
    }
    if (has('tx') || has('update') || has('kit')) {
      return 'editor';
    }
    if (has('nodes') && has('selection') && has('text')) {
      return 'read-bag';
    }
  }

  if (type.isIntersection()) {
    for (const part of type.getIntersectionTypes()) {
      const k = classifyTsType(part, depth + 1);
      if (
        k === 'editor' ||
        k === 'tx' ||
        k === 'root-tx' ||
        k === 'read-bag' ||
        k === 'plugin-portal'
      ) {
        return k;
      }
    }
  }

  const symName = type.getSymbol()?.getName() ?? '';
  const aliasName = type.getAliasSymbol()?.getName() ?? '';

  if (symName === 'RootTransaction' || aliasName === 'RootTransaction') {
    return 'root-tx';
  }
  if (EDITOR_TYPE_NAMES.has(symName) || EDITOR_TYPE_NAMES.has(aliasName)) {
    return 'editor';
  }
  if (
    (TX_TYPE_NAMES.has(symName) || TX_TYPE_NAMES.has(aliasName)) &&
    !has('startState') &&
    !has('docChanged')
  ) {
    return 'tx';
  }
  if (READ_BAG_TYPE_NAMES.has(symName) || READ_BAG_TYPE_NAMES.has(aliasName)) {
    return 'read-bag';
  }

  // Structural check over apparent properties (handles generic/extended/anonymous interfaces)

  if (
    has('read') &&
    (has('tx') ||
      has('kit') ||
      has('plugin') ||
      has('subscribeCommit') ||
      has('getPort') ||
      (has('update') && (has('state') || has('~state') || has('destroy'))))
  ) {
    return 'editor';
  }

  if (
    has('tags') &&
    (has('nodes') || has('selection') || has('plugin') || has('setSelection'))
  ) {
    return 'tx';
  }

  if (has('insertText') && has('setSelection') && has('getValue')) {
    if (has('run') || has('nodes') || has('text')) return 'tx';
    return 'root-tx';
  }

  if (has('run') && has('nodes') && has('text') && has('selection')) {
    return 'tx';
  }

  if (
    has('nodes') &&
    has('selection') &&
    has('text') &&
    has('points') &&
    !has('setSelection')
  ) {
    return 'read-bag';
  }

  if (
    has('installed') &&
    (has('store') || has('key') || has('options')) &&
    (has('api') || has('read') || has('update'))
  ) {
    return 'plugin-portal';
  }

  // Unresolved error types in ts-morph have empty properties and text 'any' or unresolved identifier
  if (
    type.isObject() &&
    type.getProperties().length === 0 &&
    type.getCallSignatures().length === 0 &&
    type.getConstructSignatures().length === 0 &&
    !symName &&
    !aliasName
  ) {
    return 'unknown';
  }

  return 'non-plate';
}

function isInsideRootTxCallback(ident) {
  if (!Node.isIdentifier(ident)) return false;
  const targetName = ident.getText();
  let cur = ident.getParent();
  while (cur && !Node.isSourceFile(cur)) {
    if (
      Node.isArrowFunction(cur) ||
      Node.isFunctionExpression(cur) ||
      Node.isFunctionDeclaration(cur)
    ) {
      const param = cur
        .getParameters()
        .find(
          (p) =>
            Node.isIdentifier(p.getNameNode()) && p.getName() === targetName
        );
      if (param) {
        const typeText = param.getTypeNode()?.getText() ?? '';
        if (/\bRootTransaction\b/.test(typeText)) return true;
        const parent = cur.getParent();
        if (parent && Node.isCallExpression(parent)) {
          const calleeText = parent.getExpression().getText();
          if (/\.root\([^)]*\)\.tx$|\brootScope\.tx$/.test(calleeText)) {
            return true;
          }
        }
        return false;
      }
    }
    cur = cur.getParent();
  }
  return false;
}

function isReadCallbackParam(ident) {
  if (!Node.isIdentifier(ident)) return false;
  const targetName = ident.getText();
  let cur = ident.getParent();
  while (cur && !Node.isSourceFile(cur)) {
    if (
      Node.isArrowFunction(cur) ||
      Node.isFunctionExpression(cur) ||
      Node.isFunctionDeclaration(cur)
    ) {
      const params = cur.getParameters();
      const idx = params.findIndex(
        (p) => Node.isIdentifier(p.getNameNode()) && p.getName() === targetName
      );
      if (idx !== -1) {
        const typeText = params[idx].getTypeNode()?.getText() ?? '';
        if (/\b(?:EditorRead|CommandReadState)\b/.test(typeText)) return true;
        const parent = cur.getParent();
        if (
          idx === 0 &&
          parent &&
          Node.isCallExpression(parent) &&
          Node.isPropertyAccessExpression(parent.getExpression()) &&
          parent.getExpression().getName() === 'read'
        ) {
          return true;
        }
        return false;
      }
    }
    cur = cur.getParent();
  }
  return false;
}

function unwrapRawTsExpr(expr) {
  let base = expr;
  while (
    base &&
    (ts.isParenthesizedExpression(base) ||
      ts.isAsExpression(base) ||
      ts.isNonNullExpression(base) ||
      (typeof ts.isSatisfiesExpression === 'function' &&
        ts.isSatisfiesExpression(base)))
  ) {
    base = base.expression;
  }
  return base;
}

function classifyRawTsType(rawType, depth = 0) {
  if (!rawType || depth > 4) return 'unknown';

  const flags = rawType.flags ?? 0;
  if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) {
    return 'unknown';
  }

  if (rawType.isUnion?.()) {
    let sawUnknown = false;
    for (const part of rawType.types) {
      if (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) continue;
      const k = classifyRawTsType(part, depth + 1);
      if (
        k === 'editor' ||
        k === 'tx' ||
        k === 'root-tx' ||
        k === 'read-bag' ||
        k === 'plugin-portal'
      ) {
        return k;
      }
      if (k === 'unknown') sawUnknown = true;
    }
    return sawUnknown ? 'unknown' : 'non-plate';
  }

  const has = (prop) => Boolean(rawType.getProperty?.(prop));

  if (
    has('tags') &&
    (has('nodes') || has('selection') || has('plugin') || has('setSelection'))
  ) {
    return 'tx';
  }

  if (has('insertText') && has('setSelection') && has('getValue')) {
    if (has('run') || has('nodes') || has('text') || has('pushStep')) {
      return 'tx';
    }
    return 'root-tx';
  }

  if (has('~state')) {
    if (has('insertText') && has('setSelection')) {
      return 'tx';
    }
    if (has('tx') || has('update') || has('kit')) {
      return 'editor';
    }
    if (has('nodes') && has('selection') && has('text')) {
      return 'read-bag';
    }
  }

  if (rawType.isIntersection?.()) {
    for (const part of rawType.types) {
      const k = classifyRawTsType(part, depth + 1);
      if (
        k === 'editor' ||
        k === 'tx' ||
        k === 'root-tx' ||
        k === 'read-bag' ||
        k === 'plugin-portal'
      ) {
        return k;
      }
    }
  }

  const symName = rawType.getSymbol?.()?.getName?.() ?? '';
  const aliasName = rawType.aliasSymbol?.getName?.() ?? '';

  if (symName === 'RootTransaction' || aliasName === 'RootTransaction') {
    return 'root-tx';
  }
  if (EDITOR_TYPE_NAMES.has(symName) || EDITOR_TYPE_NAMES.has(aliasName)) {
    return 'editor';
  }
  if (
    (TX_TYPE_NAMES.has(symName) || TX_TYPE_NAMES.has(aliasName)) &&
    !has('startState') &&
    !has('docChanged')
  ) {
    return 'tx';
  }
  if (READ_BAG_TYPE_NAMES.has(symName) || READ_BAG_TYPE_NAMES.has(aliasName)) {
    return 'read-bag';
  }

  if (
    has('read') &&
    (has('tx') ||
      has('kit') ||
      has('plugin') ||
      has('subscribeCommit') ||
      has('getPort') ||
      (has('update') && (has('state') || has('~state') || has('destroy'))))
  ) {
    return 'editor';
  }

  if (
    has('tags') &&
    (has('nodes') || has('selection') || has('plugin') || has('setSelection'))
  ) {
    return 'tx';
  }

  if (has('insertText') && has('setSelection') && has('getValue')) {
    if (has('run') || has('nodes') || has('text')) return 'tx';
    return 'root-tx';
  }

  if (has('run') && has('nodes') && has('text') && has('selection')) {
    return 'tx';
  }

  if (
    has('nodes') &&
    has('selection') &&
    has('text') &&
    has('points') &&
    !has('setSelection')
  ) {
    return 'read-bag';
  }

  if (
    has('installed') &&
    (has('store') || has('key') || has('options')) &&
    (has('api') || has('read') || has('update'))
  ) {
    return 'plugin-portal';
  }

  if (
    flags & ts.TypeFlags.Object &&
    (rawType.getProperties?.()?.length ?? 0) === 0 &&
    (rawType.getCallSignatures?.()?.length ?? 0) === 0 &&
    (rawType.getConstructSignatures?.()?.length ?? 0) === 0 &&
    !symName &&
    !aliasName
  ) {
    return 'unknown';
  }

  return 'non-plate';
}

function resolveSingleRawPluginType(t, base, tsChecker) {
  if (!t) return null;
  const keyProp = t.getProperty?.('key') ?? t.getProperty?.('name');
  if (keyProp) {
    const kt = tsChecker.getTypeOfSymbolAtLocation(keyProp, base);
    if (kt?.isUnion?.()) return null;
    if (kt?.isStringLiteral?.()) {
      const val = String(kt.value);
      if (Object.hasOwn(PLUGIN_SURFACE_MAP, val)) return val;
      if (val === 'local-sync') return 'LocalSyncPlugin';
      if (val === 'sync-react') return 'SyncPlugin';
    }
  }
  const tText = tsChecker.typeToString(t);
  const keyMatch =
    /(?:PluginHandle|ConfiguredPlugin|PlatePlugin|PluginDefinition)<\s*['"]([^'"]+)['"]\s*(?:,|>)/.exec(
      tText
    );
  if (keyMatch) {
    const k = keyMatch[1];
    if (Object.hasOwn(PLUGIN_SURFACE_MAP, k)) return k;
    if (k === 'local-sync' || k === 'localSync') return 'LocalSyncPlugin';
    if (k === 'sync-react') return 'SyncPlugin';
  }
  const apiProp = t.getProperty?.('api') ?? t.getProperty?.('__api');
  if (apiProp) {
    const at = tsChecker.getTypeOfSymbolAtLocation(apiProp, base);
    if (at?.getProperty?.('whenSynced')) return 'SyncPlugin';
    if (at?.getProperty?.('compact') && at?.getProperty?.('frontiers')) {
      return 'LocalSyncPlugin';
    }
    if (
      at?.getProperty?.('setView') &&
      at?.getProperty?.('subscribeRefusals')
    ) {
      return 'AuthoredPlugin';
    }
    if (at?.getProperty?.('getThreads') && at?.getProperty?.('createThread')) {
      return 'BaseCommentsPlugin';
    }
    if (
      at?.getProperty?.('triggerInsert') &&
      at?.getProperty?.('triggerEdit')
    ) {
      return 'LinkPlugin';
    }
    if (at?.getProperty?.('decodeUrl') && at?.getProperty?.('getAttributes')) {
      return 'BaseLinkPlugin';
    }
  }
  return null;
}

function resolveRawPluginKey(rawArg, tsSf, tsChecker) {
  const base = unwrapRawTsExpr(rawArg);
  if (!base) return null;
  if (ts.isIdentifier(base)) {
    const name = base.text;
    if (Object.hasOwn(PLUGIN_SURFACE_MAP, name)) return name;
  }
  if (ts.isObjectLiteralExpression(base)) {
    for (const p of base.properties) {
      if (
        ts.isPropertyAssignment(p) &&
        ts.isIdentifier(p.name) &&
        p.name.text === 'key' &&
        (ts.isStringLiteral(p.initializer) ||
          ts.isNoSubstitutionTemplateLiteral(p.initializer))
      ) {
        const val = p.initializer.text;
        if (Object.hasOwn(PLUGIN_SURFACE_MAP, val)) return val;
      }
    }
  }
  try {
    const t = tsChecker.getTypeAtLocation(base);
    if (t?.isUnion?.()) {
      const members = t.types.filter(
        (m) => !(m.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null))
      );
      if (members.length === 0) return null;
      const keys = new Set();
      for (const m of members) {
        const k = resolveSingleRawPluginType(m, base, tsChecker);
        if (!k) return null;
        keys.add(k);
        if (keys.size > 1) return null;
      }
      return keys.size === 1 ? keys.values().next().value : null;
    }
    return resolveSingleRawPluginType(t, base, tsChecker);
  } catch {
    // ignore type lookup errors
  }
  return null;
}

/**
 * Precomputes a read-only TypeChecker snapshot using the raw TypeScript compiler
 * API (zero ts-morph wrapper allocation, single ts.Program per tsconfig).
 */
export function buildRawTypeSnapshot(tsSf, tsChecker) {
  const bySpan = new Map();
  const byText = new Map();
  const pluginBySpan = new Map();
  const pluginByText = new Map();

  const recordReceiver = (expr) => {
    if (!expr) return;
    const base = unwrapRawTsExpr(expr);
    const start = base.getStart(tsSf);
    const end = base.getEnd();
    const span = `${start}:${end}`;
    if (bySpan.has(span)) return;
    let kind = 'unknown';
    try {
      kind = classifyRawTsType(tsChecker.getTypeAtLocation(base));
    } catch {
      kind = 'unknown';
    }
    bySpan.set(span, kind);
    if (kind !== 'unknown') {
      const txt = base.getText(tsSf);
      let set = byText.get(txt);
      if (!set) {
        set = new Set();
        byText.set(txt, set);
      }
      set.add(kind);
    }
  };

  const recordPluginArg = (arg) => {
    if (!arg) return;
    const base = unwrapRawTsExpr(arg);
    const span = `${base.getStart(tsSf)}:${base.getEnd()}`;
    if (pluginBySpan.has(span)) return;
    const key = resolveRawPluginKey(base, tsSf, tsChecker);
    pluginBySpan.set(span, key);
    const txt = base.getText(tsSf);
    let set = pluginByText.get(txt);
    if (!set) {
      set = new Set();
      pluginByText.set(txt, set);
    }
    set.add(key);
  };

  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      const prop = node.name.text;
      if (
        prop === 'read' ||
        prop === 'api' ||
        prop === 'update' ||
        prop === 'plugin' ||
        prop === 'command' ||
        prop === 'insertText' ||
        prop === 'deleteText' ||
        prop === 'value' ||
        prop === 'unique' ||
        RAW_TX_OPS.has(prop) ||
        TX_BAG_DOMAINS.has(prop) ||
        API_READ_BAG_DOMAINS.has(prop) ||
        READ_BAG_ROOT_PROPS.has(prop) ||
        Object.hasOwn(PLUGIN_SURFACE_MAP, prop)
      ) {
        recordReceiver(node.expression);
      }
    } else if (ts.isElementAccessExpression(node)) {
      recordReceiver(node.expression);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InKeyword
    ) {
      recordReceiver(node.right);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer
    ) {
      recordReceiver(node.initializer);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'plugin' &&
        node.arguments.length >= 1
      ) {
        recordReceiver(callee.expression);
        recordPluginArg(node.arguments[0]);
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'update' &&
        node.arguments.length === 1
      ) {
        recordReceiver(callee.expression);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(tsSf);

  return {
    bySpan,
    byText,
    isTypeSnapshot: true,
    pluginBySpan,
    pluginByText,
  };
}

/**
 * Classifies `expr` using TypeChecker first, falling back to AST analysis ONLY when
 * the TypeScript type is `any`/`unknown`/unresolved (untyped JS/MJS/MDX/synthetic snippet).
 */
function classifyReceiver(expr, checker) {
  if (!expr) return 'non-plate';
  const base = unwrapExpr(expr);

  // Explicit `x.plugin(...)` call is ALWAYS a plugin portal, never an editor!
  if (
    Node.isCallExpression(base) &&
    Node.isPropertyAccessExpression(base.getExpression()) &&
    base.getExpression().getName() === 'plugin'
  ) {
    return 'plugin-portal';
  }

  if (checker) {
    if (checker.isTypeSnapshot) {
      const span = `${base.getStart()}:${base.getEnd()}`;
      const exact = checker.bySpan.get(span);
      if (exact && exact !== 'unknown') return exact;
      const set = checker.byText.get(base.getText());
      if (set && set.size === 1) {
        return set.values().next().value;
      }
    } else {
      try {
        const tsType = checker.getTypeAtLocation(base);
        const kind = classifyTsType(tsType);
        if (kind !== 'unknown') return kind;
      } catch {
        // fall through to untyped fallback
      }
    }
  }

  if (Node.isCallExpression(base)) {
    const callee = base.getExpression();
    if (Node.isIdentifier(callee) && callee.getText() === 'useFloating') {
      return 'non-plate';
    }
  }
  // Fallback for untyped JS/MJS/JSX/MDX or unresolved `any`
  if (Node.isIdentifier(base)) {
    const name = base.getText();
    if (NON_PLATE_RECEIVERS.has(name)) return 'non-plate';
    if (isInsideRootTxCallback(base)) return 'root-tx';
    if (isReadCallbackParam(base)) return 'read-bag';
    return 'untyped';
  }
  if (Node.isPropertyAccessExpression(base)) {
    const prop = base.getName();
    if (
      NON_PLATE_RECEIVERS.has(prop) ||
      prop === 'store' ||
      prop === 'state' ||
      prop === 'options' ||
      prop === 'plugin' ||
      prop === 'api' ||
      prop === 'read'
    ) {
      return 'non-plate';
    }
    return 'untyped';
  }
  return 'untyped';
}

function isEditorEligible(kind) {
  return kind === 'editor' || kind === 'untyped';
}

function isTxEligible(kind) {
  return kind === 'tx' || kind === 'untyped';
}

/**
 * Resolves the canonical plugin name/key for an expression `pluginArg` passed to `editor.plugin(pluginArg)`
 * via direct identifier lookup, `{ key: '...' }` literal, or TypeChecker return/symbol inspection.
 */
function resolvePluginKeyFromArg(pluginArg, checker) {
  if (!pluginArg) return null;
  const base = unwrapExpr(pluginArg);

  if (Node.isIdentifier(base)) {
    const name = base.getText();
    if (Object.hasOwn(PLUGIN_SURFACE_MAP, name)) return name;
  }

  if (Node.isObjectLiteralExpression(base)) {
    const keyProp = base.getProperty('key');
    if (keyProp && Node.isPropertyAssignment(keyProp)) {
      const init = keyProp.getInitializer();
      if (
        init &&
        (Node.isStringLiteral(init) ||
          Node.isNoSubstitutionTemplateLiteral(init))
      ) {
        const val = init.getLiteralValue();
        if (Object.hasOwn(PLUGIN_SURFACE_MAP, val)) return val;
      }
    }
  }

  // TypeChecker resolution for variables like `const syncA = createSyncPlugin(...)`, `const authoring = AuthoredPlugin`
  if (checker) {
    if (checker.isTypeSnapshot) {
      const span = `${base.getStart()}:${base.getEnd()}`;
      if (checker.pluginBySpan.has(span)) {
        return checker.pluginBySpan.get(span) ?? null;
      }
      const set = checker.pluginByText.get(base.getText());
      if (set && set.size === 1) {
        return set.values().next().value ?? null;
      }
      return null;
    }
    try {
      const resolveSingleType = (singleType) => {
        const keyProp =
          singleType.getProperty('key') ?? singleType.getProperty('name');
        if (keyProp) {
          const keyDecl = keyProp.getValueDeclaration() ?? base;
          const kt = checker.getTypeOfSymbolAtLocation(keyProp, keyDecl);
          if (kt.isUnion()) return null;
          if (kt.isStringLiteral()) {
            const val = String(kt.getLiteralValue());
            if (Object.hasOwn(PLUGIN_SURFACE_MAP, val)) return val;
            if (val === 'local-sync') return 'LocalSyncPlugin';
            if (val === 'sync-react') return 'SyncPlugin';
          }
        }
        const tText = singleType.getText();
        const keyMatch =
          /(?:PluginHandle|ConfiguredPlugin|PlatePlugin|PluginDefinition)<\s*['"]([^'"]+)['"]\s*(?:,|>)/.exec(
            tText
          );
        if (keyMatch) {
          const k = keyMatch[1];
          if (Object.hasOwn(PLUGIN_SURFACE_MAP, k)) return k;
          if (k === 'local-sync' || k === 'localSync') return 'LocalSyncPlugin';
          if (k === 'sync-react') return 'SyncPlugin';
        }
        return null;
      };
      const t = checker.getTypeAtLocation(base);
      if (t.isUnion()) {
        const members = t
          .getUnionTypes()
          .filter((m) => !m.isUndefined() && !m.isNull());
        if (members.length === 0) return null;
        const keys = new Set();
        for (const m of members) {
          const k = resolveSingleType(m);
          if (!k) return null;
          keys.add(k);
          if (keys.size > 1) return null;
        }
        return keys.size === 1 ? keys.values().next().value : null;
      }
      return resolveSingleType(t);
    } catch {
      // ignore type lookup errors
    }
  }

  return null;
}

const BROWSER_EVAL_METHODS = new Set([
  'evaluate',
  'evaluateHandle',
  'evaluateAll',
  'waitForFunction',
  'addInitScript',
  '$eval',
  '$$eval',
]);

function isBrowserEvalCallee(callee) {
  const base = unwrapExpr(callee);
  if (Node.isPropertyAccessExpression(base)) {
    return BROWSER_EVAL_METHODS.has(base.getName());
  }
  if (Node.isElementAccessExpression(base)) {
    const arg = unwrapExpr(base.getArgumentExpression());
    if (
      arg &&
      (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg))
    ) {
      return BROWSER_EVAL_METHODS.has(arg.getLiteralValue());
    }
  }
  return false;
}

const BROWSER_EVAL_TEXT_RE = /evaluate|waitForFunction|addInitScript|\$eval/;
const EMPTY_EVAL_NAMES = new Set();
const evalFileInfoCache = new WeakMap();

function getEvalFileInfo(sourceFile) {
  const fullText = sourceFile.getFullText();
  const cached = evalFileInfoCache.get(sourceFile);
  if (cached && cached.fullText === fullText) return cached;
  if (!BROWSER_EVAL_TEXT_RE.test(fullText)) {
    const empty = { fullText, hasEval: false, names: EMPTY_EVAL_NAMES };
    evalFileInfoCache.set(sourceFile, empty);
    return empty;
  }
  const names = new Set();
  let hasEval = false;
  sourceFile.forEachDescendant((n) => {
    if (!Node.isCallExpression(n)) return;
    if (!isBrowserEvalCallee(n.getExpression())) return;
    hasEval = true;
    for (const arg of n.getArguments()) {
      const inner = unwrapExpr(arg);
      if (Node.isIdentifier(inner)) {
        names.add(inner.getText());
      }
    }
  });
  const info = { fullText, hasEval, names };
  evalFileInfoCache.set(sourceFile, info);
  return info;
}

function unwrapUpwardWrappers(node) {
  let cur = node;
  let parent = cur.getParent();
  while (
    parent &&
    (Node.isParenthesizedExpression(parent) ||
      Node.isAsExpression(parent) ||
      Node.isTypeAssertion(parent) ||
      Node.isNonNullExpression(parent) ||
      (typeof Node.isSatisfiesExpression === 'function' &&
        Node.isSatisfiesExpression(parent)))
  ) {
    cur = parent;
    parent = cur.getParent();
  }
  return { outer: cur, parent };
}

function isInsideSerializedBrowserEval(node) {
  const info = getEvalFileInfo(node.getSourceFile());
  if (!info.hasEval) return false;
  const evalNames = info.names;
  let cur = node;
  while (cur) {
    if (Node.isArrowFunction(cur) || Node.isFunctionExpression(cur)) {
      const { outer, parent } = unwrapUpwardWrappers(cur);
      if (
        parent &&
        Node.isCallExpression(parent) &&
        parent.getArguments().includes(outer) &&
        isBrowserEvalCallee(parent.getExpression())
      ) {
        return true;
      }
      if (
        parent &&
        Node.isVariableDeclaration(parent) &&
        parent.getInitializer() === outer &&
        Node.isIdentifier(parent.getNameNode()) &&
        evalNames.has(parent.getNameNode().getText())
      ) {
        return true;
      }
      if (
        parent &&
        Node.isBinaryExpression(parent) &&
        parent.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
        parent.getRight() === outer &&
        Node.isIdentifier(parent.getLeft()) &&
        evalNames.has(parent.getLeft().getText())
      ) {
        return true;
      }
    } else if (Node.isFunctionDeclaration(cur)) {
      const fnName = cur.getName();
      if (fnName && evalNames.has(fnName)) {
        return true;
      }
    }
    cur = cur.getParent();
  }
  return false;
}

/**
 * Unwinds a chain of property accesses (including optional chaining `?.`)
 * starting from `node` and returning `{ root, props, hasOptional }`.
 */
function unwindPropertyChain(node) {
  const props = [];
  let cur = node;
  let hasOptional = false;
  while (Node.isPropertyAccessExpression(cur)) {
    if (cur.hasQuestionDotToken()) hasOptional = true;
    props.unshift({
      name: cur.getName(),
      node: cur,
      optional: cur.hasQuestionDotToken(),
    });
    cur = cur.getExpression();
  }
  const bagIdx = props.findIndex(
    (p, idx) =>
      idx > 0 && (p.name === 'read' || p.name === 'api' || p.name === 'update')
  );
  if (bagIdx > 0) {
    const rootExpr = props[bagIdx - 1].node;
    const slicedProps = props.slice(bagIdx);
    return {
      hasOptional: slicedProps.some((p) => p.optional),
      props: slicedProps,
      root: rootExpr,
    };
  }
  return { hasOptional, props, root: cur };
}

function mergeObjectPayload(optsNode, entries, optsFirst = true) {
  const extraParts = entries.map(([k, v]) => (k === v ? k : `${k}: ${v}`));
  if (!optsNode) {
    return `{ ${extraParts.join(', ')} }`;
  }
  if (Node.isObjectLiteralExpression(optsNode)) {
    const existingProps = optsNode.getProperties().map((p) => p.getText());
    const extraKeys = new Set(entries.map(([k]) => k));
    const filteredExisting = optsFirst
      ? existingProps.filter((txt) => {
          const m = /^([a-zA-Z_$][\w$]*)\s*(?::|$)/.exec(txt.trim());
          return !m || !extraKeys.has(m[1]);
        })
      : existingProps;
    const all = optsFirst
      ? [...filteredExisting, ...extraParts]
      : [...extraParts, ...filteredExisting];
    return `{ ${all.join(', ')} }`;
  }
  const optsText = optsNode.getText();
  const safeSpread =
    Node.isIdentifier(optsNode) ||
    Node.isPropertyAccessExpression(optsNode) ||
    Node.isCallExpression(optsNode) ||
    Node.isParenthesizedExpression(optsNode)
      ? optsText
      : `(${optsText})`;
  return optsFirst
    ? `{ ...${safeSpread}, ${extraParts.join(', ')} }`
    : `{ ${extraParts.join(', ')}, ...${safeSpread} }`;
}

function extractCommandName(argNode) {
  if (!argNode) return null;
  if (
    Node.isStringLiteral(argNode) ||
    Node.isNoSubstitutionTemplateLiteral(argNode)
  ) {
    return argNode.getLiteralValue();
  }
  if (Node.isPropertyAccessExpression(argNode)) {
    const expr = argNode.getExpression();
    if (Node.isIdentifier(expr)) {
      const obj = expr.getText();
      if (obj === 'editorCommands' || obj === 'domCommands') {
        return argNode.getName();
      }
    }
  }
  return null;
}

function buildAtPathExpr(parentPathNode, indexNode) {
  const idxText = indexNode.getText();
  if (Node.isArrayLiteralExpression(parentPathNode)) {
    const elems = parentPathNode.getElements().map((e) => e.getText());
    return `[${[...elems, idxText].join(', ')}]`;
  }
  return `[...${parentPathNode.getText()}, ${idxText}]`;
}

function buildOverridableCommandCall(kind, txParam, args, ensureHelper) {
  const argTexts = args.map((a) => a.getText());
  switch (kind) {
    case 'InsertText': {
      const tok = ensureHelper('InsertText');
      if (args.length === 0) return `${txParam}.run(${tok}, { text: '' })`;
      if (args.length >= 3 || Node.isArrayLiteralExpression(args[0])) {
        const pathArg = argTexts[0];
        const offsetArg = argTexts[1] ?? '0';
        const textArg = argTexts[2] ?? "''";
        const rootArg = argTexts[3];
        const fields = [
          `at: { offset: ${offsetArg}, path: ${pathArg} }`,
          `text: ${textArg}`,
        ];
        if (rootArg) fields.push(`root: ${rootArg}`);
        return `${txParam}.run(${tok}, { ${fields.join(', ')} })`;
      }
      if (args.length === 1) {
        return `${txParam}.run(${tok}, { text: ${argTexts[0]} })`;
      }
      const payload = mergeObjectPayload(
        args[1],
        [['text', argTexts[0]]],
        true
      );
      return `${txParam}.run(${tok}, ${payload})`;
    }
    case 'InsertBreak': {
      const tok = ensureHelper('InsertBreak');
      return args.length === 0
        ? `${txParam}.run(${tok})`
        : `${txParam}.run(${tok}, ${argTexts[0]})`;
    }
    case 'InsertNodes': {
      const tok = ensureHelper('InsertNodes');
      if (args.length === 0) return `${txParam}.run(${tok}, { nodes: [] })`;
      if (args.length === 1) {
        return `${txParam}.run(${tok}, { nodes: ${argTexts[0]} })`;
      }
      return `${txParam}.run(${tok}, { nodes: ${argTexts[0]}, options: ${argTexts[1]} })`;
    }
    case 'SetNodes': {
      const tok = ensureHelper('SetNodes');
      if (args.length === 0) return `${txParam}.run(${tok}, { props: {} })`;
      if (args.length === 1) {
        return `${txParam}.run(${tok}, { props: ${argTexts[0]} })`;
      }
      return `${txParam}.run(${tok}, { options: ${argTexts[1]}, props: ${argTexts[0]} })`;
    }
    case 'RemoveNodes': {
      const tok = ensureHelper('RemoveNodes');
      return args.length === 0
        ? `${txParam}.run(${tok})`
        : `${txParam}.run(${tok}, { options: ${argTexts[0]} })`;
    }
    case 'Delete': {
      const tok = ensureHelper('Delete');
      if (args.length === 0) return `${txParam}.run(${tok})`;
      if (args.length >= 2 || Node.isArrayLiteralExpression(args[0])) {
        const fields = [`at: ${argTexts[0]}`];
        if (argTexts[1]) fields.push(`offset: ${argTexts[1]}`);
        if (argTexts[2]) fields.push(`length: ${argTexts[2]}`);
        if (argTexts[3]) fields.push(`root: ${argTexts[3]}`);
        return `${txParam}.run(${tok}, { ${fields.join(', ')} })`;
      }
      return `${txParam}.run(${tok}, ${argTexts[0]})`;
    }
    case 'DeleteBackward': {
      const tok = ensureHelper('Delete');
      const payload = mergeObjectPayload(
        args[0],
        [['direction', "'backward'"]],
        true
      );
      return `${txParam}.run(${tok}, ${payload})`;
    }
    case 'DeleteForward': {
      const tok = ensureHelper('Delete');
      const payload = mergeObjectPayload(
        args[0],
        [['direction', "'forward'"]],
        true
      );
      return `${txParam}.run(${tok}, ${payload})`;
    }
    case 'DeleteSlice': {
      const tok = ensureHelper('DeleteSlice');
      return args.length === 0
        ? `${txParam}.run(${tok})`
        : `${txParam}.run(${tok}, ${argTexts[0]})`;
    }
    case 'ReplaceSlice': {
      const tok = ensureHelper('ReplaceSlice');
      if (args.length === 0) {
        return `${txParam}.run(${tok}, { slice: undefined })`;
      }
      const payload = mergeObjectPayload(
        args[1],
        [['slice', argTexts[0]]],
        true
      );
      return `${txParam}.run(${tok}, ${payload})`;
    }
    case 'MoveSelection': {
      const tok = ensureHelper('MoveSelection');
      return args.length === 0
        ? `${txParam}.run(${tok})`
        : `${txParam}.run(${tok}, ${argTexts[0]})`;
    }
    case 'ToggleMark': {
      const tok = ensureHelper('ToggleMark');
      if (args.length <= 1) {
        return `${txParam}.run(${tok}, { key: ${argTexts[0] ?? "''"} })`;
      }
      return `${txParam}.run(${tok}, { key: ${argTexts[0]}, value: ${argTexts[1]} })`;
    }
    default: {
      return null;
    }
  }
}

/**
 * Type-aware, receiver-agnostic residue detector.
 * Fails closed on arbitrary variable names, destructured/computed bags,
 * unmigrated `.plugin(P).{api,read,update}`, non-literal `command(...)`,
 * raw `tx` ops outside `RAW_OP_ALLOWED_RE`, and banned `getEditor*Api` facades.
 */
function collectResiduals(sourceFile, relFilePath, checker, fileUsesPlate) {
  const residuals = [];
  const seen = new Set();
  const normFile = toPosix(relFilePath || '');
  const allowRawOps = RAW_OP_ALLOWED_RE.test(normFile);

  const push = (node, detail) => {
    const line = node.getStartLineNumber();
    const key = `${line}:${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    residuals.push({ detail, file: normFile, line });
  };

  // 0. Banned `export function/const getEditor*Api` facades in packages/platejs/src/
  if (normFile.startsWith('packages/platejs/src/')) {
    const text = sourceFile.getFullText();
    if (FACADE_EXPORT_RE.test(text)) {
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (FACADE_EXPORT_RE.test(lines[i])) {
          residuals.push({
            detail: `banned getEditor*Api facade export: ${lines[i].trim().slice(0, 80)}`,
            file: normFile,
            line: i + 1,
          });
        }
      }
    }
  }

  const looksLikeEditorIdent = (expr) => {
    const base = unwrapExpr(expr);
    return (
      Node.isIdentifier(base) &&
      /^(?:editor|ed|view|current|modelEditor|targetEditor|sourceEditor|submitEditor|storedEditor|rootEditor|parentEditor)$/.test(
        base.getText()
      )
    );
  };

  const portalVarNames = new Set();
  const updateAliasVarNames = new Set();
  const readAliasVarNames = new Set();
  const txDomainAliasVars = new Map();
  const hasPlatePluginCall = (e) => {
    const b = unwrapExpr(e);
    if (
      Node.isCallExpression(b) &&
      Node.isPropertyAccessExpression(b.getExpression()) &&
      b.getExpression().getName() === 'plugin'
    ) {
      const edKind = classifyReceiver(
        b.getExpression().getExpression(),
        checker
      );
      return edKind === 'editor' || (edKind === 'untyped' && fileUsesPlate);
    }
    if (Node.isConditionalExpression(b)) {
      return (
        hasPlatePluginCall(b.getWhenTrue()) ||
        hasPlatePluginCall(b.getWhenFalse())
      );
    }
    return false;
  };
  const recordBagAlias = (targetName, rhsExpr) => {
    const initBase = unwrapExpr(rhsExpr);
    if (Node.isPropertyAccessExpression(initBase)) {
      const initProp = initBase.getName();
      const baseKind = classifyReceiver(initBase.getExpression(), checker);
      if (
        initProp === 'update' &&
        (baseKind === 'editor' ||
          (baseKind === 'untyped' &&
            fileUsesPlate &&
            looksLikeEditorIdent(initBase.getExpression())))
      ) {
        updateAliasVarNames.add(targetName);
      } else if (
        initProp === 'read' &&
        (baseKind === 'editor' || (baseKind === 'untyped' && fileUsesPlate))
      ) {
        readAliasVarNames.add(targetName);
      } else if (
        TX_BAG_DOMAINS.has(initProp) &&
        (baseKind === 'tx' || (baseKind === 'untyped' && fileUsesPlate))
      ) {
        txDomainAliasVars.set(targetName, initProp);
      }
    }
    if (hasPlatePluginCall(rhsExpr)) {
      portalVarNames.add(targetName);
    }
  };
  sourceFile.forEachDescendant((n) => {
    if (
      Node.isBinaryExpression(n) &&
      n.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      Node.isIdentifier(n.getLeft())
    ) {
      const rhsBase = unwrapExpr(n.getRight());
      if (
        Node.isPropertyAccessExpression(rhsBase) &&
        rhsBase.getName() === 'update' &&
        (classifyReceiver(rhsBase.getExpression(), checker) === 'editor' ||
          (classifyReceiver(rhsBase.getExpression(), checker) === 'untyped' &&
            fileUsesPlate))
      ) {
        updateAliasVarNames.add(n.getLeft().getText());
      } else {
        recordBagAlias(n.getLeft().getText(), n.getRight());
      }
      return;
    }
    if (!Node.isVariableDeclaration(n)) return;
    const nameNode = n.getNameNode();
    const init = n.getInitializer();
    if (!init) return;
    const initBase = unwrapExpr(init);
    if (Node.isObjectBindingPattern(nameNode)) {
      const recKind = classifyReceiver(initBase, checker);
      if (
        recKind === 'editor' ||
        recKind === 'plugin-portal' ||
        (recKind === 'untyped' && fileUsesPlate)
      ) {
        for (const el of nameNode.getElements()) {
          const propNode = el.getPropertyNameNode();
          const propName = propNode
            ? Node.isStringLiteral(propNode)
              ? propNode.getLiteralValue()
              : propNode.getText()
            : el.getNameNode().getText();
          if (propName === 'update' && Node.isIdentifier(el.getNameNode())) {
            updateAliasVarNames.add(el.getNameNode().getText());
          } else if (
            propName === 'read' &&
            Node.isIdentifier(el.getNameNode())
          ) {
            readAliasVarNames.add(el.getNameNode().getText());
          }
        }
      }
      return;
    }
    if (!Node.isIdentifier(nameNode)) return;
    recordBagAlias(nameNode.getText(), init);
  });

  const getEffectiveParent = (n) => {
    let outer = n;
    let p = outer.getParent();
    while (
      p &&
      (Node.isNonNullExpression(p) || Node.isParenthesizedExpression(p))
    ) {
      outer = p;
      p = outer.getParent();
    }
    return { outer, parent: p };
  };

  const getEffectiveParentPastCasts = (n) => {
    let outer = n;
    let p = outer.getParent();
    while (
      p &&
      (Node.isNonNullExpression(p) ||
        Node.isParenthesizedExpression(p) ||
        Node.isAsExpression(p) ||
        (typeof Node.isSatisfiesExpression === 'function' &&
          Node.isSatisfiesExpression(p)))
    ) {
      outer = p;
      p = outer.getParent();
    }
    return { outer, parent: p };
  };

  const isPortalExpr = (expr) => {
    const base = unwrapExpr(expr);
    if (
      Node.isCallExpression(base) &&
      Node.isPropertyAccessExpression(base.getExpression()) &&
      base.getExpression().getName() === 'plugin'
    ) {
      const edExpr = base.getExpression().getExpression();
      const edKind = classifyReceiver(edExpr, checker);
      return edKind === 'editor' || (edKind === 'untyped' && fileUsesPlate);
    }
    if (Node.isIdentifier(base) && portalVarNames.has(base.getText())) {
      return true;
    }
    const kind = classifyReceiver(base, checker);
    if (kind === 'plugin-portal') return true;
    return false;
  };

  sourceFile.forEachDescendant((node) => {
    // 0b. `'<prop>' in state` on a read-bag inside `editor.read((state) => ...)`
    if (
      Node.isBinaryExpression(node) &&
      node.getOperatorToken().getKind() === ts.SyntaxKind.InKeyword
    ) {
      const right = node.getRight();
      if (classifyReceiver(right, checker) === 'read-bag') {
        push(
          node,
          `remaining read-bag \`in\` check: ${node.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
        );
      }
      return;
    }

    // 1. Property access chains matching legacy bags, plugin surfaces, commands, raw ops
    if (Node.isPropertyAccessExpression(node)) {
      const expr = node.getExpression();
      const prop = node.getName();
      const parent = node.getParent();

      // (a) `<portal>.{api,read,update}` (direct `.plugin(P)` OR portal held in a variable, including `.update({ history }).method()`)
      if (
        (prop === 'api' || prop === 'read' || prop === 'update') &&
        isPortalExpr(expr)
      ) {
        push(
          node,
          `remaining plugin surface access: ${node.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
        );
        return;
      }

      // (a2) `<tx>.plugin(P)`
      if (
        prop === 'plugin' &&
        Node.isCallExpression(parent) &&
        parent.getExpression() === node
      ) {
        const kind = classifyReceiver(expr, checker);
        if (
          kind === 'tx' ||
          (kind === 'untyped' &&
            fileUsesPlate &&
            Node.isIdentifier(expr) &&
            /^(?:tx|draft|writer)$/.test(expr.getText()))
        ) {
          push(
            parent,
            `remaining tx.plugin(...) usage: ${parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
        }
        return;
      }

      // (b) `<editor>.api` (ANY usage: property access, cast, destructure, variable alias, spread, non-null, computed access)
      if (prop === 'api') {
        const kind = classifyReceiver(expr, checker);
        const { outer, parent: effParent } = getEffectiveParent(node);
        const isPropAccess =
          Node.isPropertyAccessExpression(effParent) &&
          effParent.getExpression() === outer;
        const nextProp = isPropAccess ? effParent.getName() : null;
        const isKnownBagDomain =
          nextProp !== null &&
          (API_READ_BAG_DOMAINS.has(nextProp) ||
            Object.hasOwn(READ_CALL_MAP, nextProp) ||
            Object.hasOwn(READ_STATE_PROP_MAP, nextProp) ||
            nextProp === 'schema' ||
            nextProp === 'view' ||
            nextProp === 'transfer' ||
            nextProp === 'react');
        const isCastOrDestructureOrAlias =
          Node.isAsExpression(effParent) ||
          (typeof Node.isSatisfiesExpression === 'function' &&
            Node.isSatisfiesExpression(effParent)) ||
          Node.isElementAccessExpression(effParent) ||
          Node.isSpreadAssignment(effParent) ||
          Node.isSpreadElement(effParent) ||
          Node.isNonNullExpression(parent) ||
          (Node.isVariableDeclaration(effParent) &&
            effParent.getInitializer() === outer);
        if (
          kind === 'editor' ||
          (kind === 'untyped' &&
            fileUsesPlate &&
            (isKnownBagDomain ||
              (isCastOrDestructureOrAlias && looksLikeEditorIdent(expr))))
        ) {
          push(
            isPropAccess ? effParent : outer,
            `remaining ${expr.getText()}.api usage: ${(isPropAccess ? effParent : outer).getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
        }
        return;
      }

      // (b2) `<editor>.read` (ANY non-call usage: `.prop`, `const { schema } = editor.read`, `editor.read as ...`, `{ ...editor.read }`, `editor!.read!`, `editor.read[x]`, alias)
      if (prop === 'read') {
        const { outer, parent: effParent } = getEffectiveParent(node);
        if (
          Node.isCallExpression(effParent) &&
          effParent.getExpression() === outer
        ) {
          return;
        }
        const kind = classifyReceiver(expr, checker);
        const isPropAccess =
          Node.isPropertyAccessExpression(effParent) &&
          effParent.getExpression() === outer;
        const nextProp = isPropAccess ? effParent.getName() : null;
        const isKnownBagDomain =
          nextProp !== null &&
          (API_READ_BAG_DOMAINS.has(nextProp) ||
            Object.hasOwn(READ_CALL_MAP, nextProp) ||
            Object.hasOwn(READ_STATE_PROP_MAP, nextProp) ||
            nextProp === 'schema' ||
            nextProp === 'view' ||
            nextProp === 'transfer' ||
            nextProp === 'react');
        const isCastOrDestructureOrAlias =
          Node.isAsExpression(effParent) ||
          (typeof Node.isSatisfiesExpression === 'function' &&
            Node.isSatisfiesExpression(effParent)) ||
          Node.isElementAccessExpression(effParent) ||
          Node.isSpreadAssignment(effParent) ||
          Node.isSpreadElement(effParent) ||
          Node.isNonNullExpression(parent) ||
          (Node.isVariableDeclaration(effParent) &&
            effParent.getInitializer() === outer);
        const insideEval = isInsideSerializedBrowserEval(node);
        if (
          kind === 'editor' ||
          (kind === 'untyped' &&
            (fileUsesPlate || (insideEval && isKnownBagDomain)) &&
            (isKnownBagDomain ||
              (isCastOrDestructureOrAlias && looksLikeEditorIdent(expr))))
        ) {
          push(
            isPropAccess ? effParent : outer,
            `remaining ${expr.getText()}.read usage${insideEval ? ' inside browser evaluate closure' : ''}: ${(isPropAccess ? effParent : outer).getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
        }
        return;
      }

      // (c) `<editor>.update` bag uses: `<ed>.update.<domain>.*`, `<ed>.update.command(...)`, `<ed>.update as ...`, `const u = ed.update`, `{ ...ed.update }`, `ed!.update!`, `<ed>.update({ ... }).<domain>`
      if (prop === 'update') {
        const kind = classifyReceiver(expr, checker);
        const { outer, parent: effParent } = getEffectiveParent(node);
        const isBagCast =
          (Node.isAsExpression(effParent) ||
            (typeof Node.isSatisfiesExpression === 'function' &&
              Node.isSatisfiesExpression(effParent))) &&
          !Node.isFunctionTypeNode(effParent.getTypeNode());
        const { outer: castOuter, parent: castParent } =
          getEffectiveParentPastCasts(node);
        const isElemAccess =
          Node.isElementAccessExpression(effParent) &&
          effParent.getExpression() === outer;
        const isCastElemAccess =
          Node.isElementAccessExpression(castParent) &&
          castParent.getExpression() === castOuter;
        const elemAccessNode = isElemAccess
          ? effParent
          : isCastElemAccess
            ? castParent
            : null;
        const isElemAccessVerbFollow =
          elemAccessNode !== null &&
          Node.isPropertyAccessExpression(elemAccessNode.getParent()) &&
          elemAccessNode.getParent().getExpression() === elemAccessNode &&
          UPDATE_VERB_NAMES.has(elemAccessNode.getParent().getName());
        const isSpreadOrAliasOrNonNull =
          Node.isSpreadAssignment(effParent) ||
          Node.isSpreadElement(effParent) ||
          (Node.isVariableDeclaration(effParent) &&
            effParent.getInitializer() === outer) ||
          (Node.isBinaryExpression(effParent) &&
            effParent.getOperatorToken().getKind() ===
              ts.SyntaxKind.EqualsToken &&
            effParent.getRight() === outer) ||
          (Node.isNonNullExpression(parent) &&
            !(
              Node.isCallExpression(effParent) &&
              effParent.getExpression() === outer
            ));
        if (
          (isBagCast ||
            isElemAccess ||
            isCastElemAccess ||
            isSpreadOrAliasOrNonNull) &&
          (kind === 'editor' ||
            (kind === 'untyped' &&
              fileUsesPlate &&
              (isElemAccessVerbFollow || looksLikeEditorIdent(expr))))
        ) {
          const reportNode = elemAccessNode
            ? elemAccessNode
            : effParent && isBagCast
              ? effParent
              : outer;
          push(
            reportNode,
            `remaining ${expr.getText()}.update bag usage: ${reportNode.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
          return;
        }
        if (
          Node.isCallExpression(effParent) &&
          effParent.getExpression() === outer &&
          effParent.getArguments().length === 1
        ) {
          const gp = effParent.getParent();
          const isBagFollow =
            (Node.isPropertyAccessExpression(gp) &&
              gp.getExpression() === effParent &&
              (UPDATE_BAG_DOMAINS.has(gp.getName()) ||
                gp.getName() === 'command')) ||
            (Node.isElementAccessExpression(gp) &&
              gp.getExpression() === effParent);
          if (
            isBagFollow &&
            (kind === 'editor' ||
              (kind === 'untyped' &&
                fileUsesPlate &&
                looksLikeEditorIdent(expr)))
          ) {
            push(
              gp,
              `remaining ${expr.getText()}.update(meta).<bag> usage: ${gp.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
            );
            return;
          }
        }
        return;
      }

      if (
        (UPDATE_BAG_DOMAINS.has(prop) || prop === 'command') &&
        Node.isIdentifier(expr) &&
        updateAliasVarNames.has(expr.getText())
      ) {
        push(
          node,
          `remaining aliased update bag usage: ${node.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
        );
        return;
      }

      if (
        READ_BAG_ROOT_PROPS.has(prop) &&
        Node.isIdentifier(expr) &&
        readAliasVarNames.has(expr.getText())
      ) {
        push(
          node,
          `remaining aliased read bag usage: ${node.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
        );
        return;
      }

      if (
        Node.isIdentifier(expr) &&
        txDomainAliasVars.has(expr.getText()) &&
        Node.isCallExpression(parent) &&
        parent.getExpression() === node
      ) {
        const domain = txDomainAliasVars.get(expr.getText());
        const tail = `${domain}.${prop}`;
        if (
          Object.hasOwn(TX_DOMAIN_MAP, tail) ||
          Object.hasOwn(READ_CALL_MAP, tail)
        ) {
          push(
            parent,
            `remaining aliased tx.${tail} usage: ${parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
          return;
        }
      }

      if (
        (UPDATE_BAG_DOMAINS.has(prop) || prop === 'command') &&
        Node.isPropertyAccessExpression(expr) &&
        expr.getName() === 'update'
      ) {
        const root = expr.getExpression();
        const kind = classifyReceiver(root, checker);
        if (kind === 'editor' || (kind === 'untyped' && fileUsesPlate)) {
          if (prop === 'command') {
            if (
              Node.isCallExpression(parent) &&
              parent.getExpression() === node
            ) {
              push(
                parent,
                `remaining ${root.getText()}.update.command(...) usage (non-literal or unmigrated): ${parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
              );
            }
          } else if (
            (Node.isPropertyAccessExpression(parent) &&
              parent.getExpression() === node) ||
            (Node.isElementAccessExpression(parent) &&
              parent.getExpression() === node)
          ) {
            push(parent, `remaining ${root.getText()}.update.${prop} usage`);
          }
        }
        return;
      }

      // (d) `<tx>.<domain>` (property access, computed `tx.text[expr]`, destructure) AND `<read-bag>.<prop>` (e.g. `state.view.root()`)
      const kind = classifyReceiver(expr, checker);
      if (kind === 'read-bag' && READ_BAG_ROOT_PROPS.has(prop)) {
        if (
          prop === 'transaction' &&
          ((Node.isPropertyAccessExpression(parent) &&
            parent.getExpression() === node &&
            parent.getName() === 'extend') ||
            (Node.isCallExpression(parent) && parent.getExpression() === node))
        ) {
          return;
        }
        push(
          node,
          `remaining ${expr.getText()}.${prop} read-bag usage: ${node.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
        );
        return;
      }
      if (TX_BAG_DOMAINS.has(prop) || prop === 'value') {
        const isDirectCall =
          (prop === 'selection' || prop === 'value') &&
          Node.isCallExpression(parent) &&
          parent.getExpression() === node;
        if (!isDirectCall) {
          const isPropAccess =
            Node.isPropertyAccessExpression(parent) &&
            parent.getExpression() === node;
          const isElemAccess =
            Node.isElementAccessExpression(parent) &&
            parent.getExpression() === node;
          const isVarUse =
            Node.isVariableDeclaration(parent) &&
            parent.getInitializer() === node;
          if (kind === 'tx') {
            if (prop !== 'value' || isPropAccess || isElemAccess) {
              push(
                isPropAccess || isElemAccess ? parent : node,
                `remaining ${expr.getText()}.${prop} usage: ${(isPropAccess || isElemAccess ? parent : node).getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
              );
            }
          } else if (kind === 'untyped' && fileUsesPlate) {
            const isTxName =
              Node.isIdentifier(expr) &&
              /^(?:tx|draft|writer)$/.test(expr.getText());
            if (isPropAccess) {
              const tail = `${prop}.${parent.getName()}`;
              const isKnownMethod =
                Object.hasOwn(TX_DOMAIN_MAP, tail) ||
                Object.hasOwn(READ_CALL_MAP, tail);
              if (isKnownMethod) {
                push(parent, `remaining ${expr.getText()}.${tail} usage`);
              }
            } else if (
              (isElemAccess || isVarUse) &&
              isTxName &&
              prop !== 'value'
            ) {
              push(
                isElemAccess ? parent : node,
                `remaining ${expr.getText()}.${prop} usage: ${(isElemAccess ? parent : node).getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
              );
            }
          }
        }
        return;
      }

      // (e) `<tx>.command(...)`
      if (prop === 'command') {
        if (
          Node.isCallExpression(parent) &&
          parent.getExpression() === node &&
          (kind === 'tx' || (kind === 'untyped' && fileUsesPlate))
        ) {
          push(
            parent,
            `remaining ${expr.getText()}.command(...) usage (non-literal or unmigrated): ${parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
        }
        return;
      }

      // (f) Raw `tx` ops outside `RAW_OP_ALLOWED_RE`
      if (!allowRawOps && RAW_TX_OPS.has(prop)) {
        if (
          Node.isCallExpression(parent) &&
          parent.getExpression() === node &&
          (kind === 'tx' ||
            (kind === 'untyped' &&
              fileUsesPlate &&
              Node.isIdentifier(expr) &&
              (expr.getText() === 'tx' || expr.getText() === 'draft')))
        ) {
          push(
            parent,
            `remaining raw tx op ${expr.getText()}.${prop}(...) outside core/verbs`
          );
        }
        return;
      }
    }

    // 2. Computed bracket accesses: `x['read']`, `x['api']`, `x['update']`, `tx['nodes']`, `tx['command']`
    if (Node.isElementAccessExpression(node)) {
      const expr = node.getExpression();
      const arg = node.getArgumentExpression();
      if (!arg || !Node.isStringLiteral(arg)) return;
      const key = arg.getLiteralValue();
      const kind = classifyReceiver(expr, checker);
      if (
        (key === 'read' || key === 'api' || key === 'update') &&
        (kind === 'editor' || (kind === 'untyped' && fileUsesPlate))
      ) {
        push(node, `remaining computed ${expr.getText()}['${key}'] access`);
      } else if (
        (TX_BAG_DOMAINS.has(key) || key === 'command') &&
        (kind === 'tx' ||
          (kind === 'untyped' &&
            fileUsesPlate &&
            Node.isIdentifier(expr) &&
            (expr.getText() === 'tx' || expr.getText() === 'draft')))
      ) {
        push(node, `remaining computed ${expr.getText()}['${key}'] access`);
      }
      return;
    }

    // 3. Destructured bag bindings:
    //    - Variable destructuring: `const { read } = x;`, `const { api } = x;`, `const { nodes } = tx;`
    //    - Parameter destructuring: `({ read }: Editor) => ...`, `editor.update(({ nodes }) => ...)`
    if (Node.isObjectBindingPattern(node)) {
      const parent = node.getParent();
      if (!parent) return;
      if (Node.isVariableDeclaration(parent)) {
        const init = parent.getInitializer();
        if (!init) return;
        const kind = classifyReceiver(init, checker);
        for (const el of node.getElements()) {
          const propNode = el.getPropertyNameNode();
          const propName = propNode
            ? Node.isStringLiteral(propNode)
              ? propNode.getLiteralValue()
              : propNode.getText()
            : el.getNameNode().getText();
          if (
            (propName === 'read' ||
              propName === 'api' ||
              propName === 'update') &&
            (kind === 'editor' ||
              kind === 'plugin-portal' ||
              (kind === 'untyped' && fileUsesPlate))
          ) {
            push(
              el,
              `remaining destructured ${propName} binding from ${init.getText()}`
            );
          } else if (
            (TX_BAG_DOMAINS.has(propName) || propName === 'command') &&
            (kind === 'tx' ||
              (kind === 'untyped' &&
                fileUsesPlate &&
                Node.isIdentifier(init) &&
                (init.getText() === 'tx' || init.getText() === 'draft')))
          ) {
            push(
              el,
              `remaining destructured ${propName} binding from ${init.getText()}`
            );
          } else if (
            READ_BAG_ROOT_PROPS.has(propName) &&
            Node.isIdentifier(init) &&
            readAliasVarNames.has(init.getText())
          ) {
            push(
              el,
              `remaining destructured read-bag ${propName} binding from ${init.getText()}`
            );
          }
        }
        return;
      }
      if (Node.isParameterDeclaration(parent)) {
        const typeText = parent.getTypeNode()?.getText() ?? '';
        const fnNode = parent.getParent();
        let isTxCallback = false;
        let isReadCallback = false;
        if (
          fnNode &&
          (Node.isArrowFunction(fnNode) || Node.isFunctionExpression(fnNode)) &&
          fnNode.getParameters()[0] === parent
        ) {
          const callParent = fnNode.getParent();
          if (
            callParent &&
            Node.isCallExpression(callParent) &&
            Node.isPropertyAccessExpression(callParent.getExpression())
          ) {
            const calleeProp = callParent.getExpression().getName();
            const recKind = classifyReceiver(
              callParent.getExpression().getExpression(),
              checker
            );
            if (
              (calleeProp === 'update' || calleeProp === 'tx') &&
              (recKind === 'editor' || (recKind === 'untyped' && fileUsesPlate))
            ) {
              isTxCallback = true;
            } else if (
              calleeProp === 'read' &&
              (recKind === 'editor' || (recKind === 'untyped' && fileUsesPlate))
            ) {
              isReadCallback = true;
            }
          }
        }
        const trimmedType = typeText.trimStart();
        const isInlineObjectType =
          trimmedType.startsWith('{') || trimmedType.startsWith('Readonly<{');
        const isEditorParam =
          !isInlineObjectType &&
          /\b(?:Editor|PlateEditor|EditorView)\b/.test(typeText) &&
          !/\b(?:EditorProps|EditorConfig|EditorOptions|EditorState|EditorSelection|EditorElement|EditorRead)\b/.test(
            typeText
          );
        const isTxParam =
          isTxCallback ||
          (!isInlineObjectType && /\b(?:Transaction|Tx)\b/.test(typeText));
        for (const el of node.getElements()) {
          const propNode = el.getPropertyNameNode();
          const propName = propNode
            ? Node.isStringLiteral(propNode)
              ? propNode.getLiteralValue()
              : propNode.getText()
            : el.getNameNode().getText();
          if (
            isEditorParam &&
            (propName === 'read' || propName === 'api' || propName === 'update')
          ) {
            push(
              el,
              `remaining parameter-destructured ${propName} binding from ${typeText || 'Editor'}`
            );
          } else if (
            isTxParam &&
            (TX_BAG_DOMAINS.has(propName) || propName === 'command')
          ) {
            push(el, `remaining parameter-destructured tx.${propName} binding`);
          } else if (isReadCallback && READ_BAG_ROOT_PROPS.has(propName)) {
            push(
              el,
              `remaining parameter-destructured read.${propName} binding`
            );
          }
        }
      }
    }
  });

  const budget = W7_BRIDGE_BUDGET.get(normFile);
  if (budget !== undefined && residuals.length <= budget) {
    return [];
  }
  return residuals;
}

/**
 * Transform a single JS/TS/JSX/TSX source text using ts-morph.
 * Returns `{ changed, code, residuals, rewrites, warnings }`.
 */
export function transformSourceText(code, filePath = 'file.ts', options = {}) {
  const {
    allowAmbient = false,
    project: sharedProject,
    relFilePath = filePath,
    useTypeChecker = true,
  } = options;

  if (!QUICK_FILTER_RE.test(code)) {
    return { changed: false, code, residuals: [], rewrites: 0, warnings: [] };
  }

  const project = sharedProject ?? createMorphProject();
  const sourceFile = project.createSourceFile(filePath, code, {
    overwrite: true,
    scriptKind: scriptKindForPath(filePath),
  });

  try {
    const checker = useTypeChecker ? project.getTypeChecker() : null;
    return transformSourceFile(sourceFile, code, {
      allowAmbient,
      checker,
      relFilePath,
    });
  } finally {
    if (sharedProject) {
      project.removeSourceFile(sourceFile);
    }
  }
}

function transformSourceFile(sourceFile, code, options) {
  const { allowAmbient, checker, relFilePath } = options;
  const normFile = toPosix(relFilePath || '');
  const inCoreVerbs = normFile.startsWith('packages/platejs/src/core/verbs/');
  const allowRawOps = RAW_OP_ALLOWED_RE.test(normFile);

  // Inspect existing imports
  const existingImportModules = new Set();
  const existingValueImportsByModule = new Map();
  const existingValueImportsAll = new Map();
  let fileUsesPlate =
    allowAmbient ||
    normFile.startsWith('packages/platejs/') ||
    /\b(?:createEditor|definePlugin)\s*\(/.test(code) ||
    /\b(?:import|from)\s+['"]platejs(?:\/[^'"]*)?['"]/.test(code) ||
    /\.(?:read|api)\.(?:dom|history|sync|html|markdown|authored|nodes|points|ranges|text|blocks|marks|break|slice|selection|roots|diff|table|link|value|children|node|blockAt|blockCount)\b/.test(
      code
    ) ||
    /\.update\.(?:text|nodes|blocks|marks|break|slice|selection|roots|diff|authored|table|link|command)\b/.test(
      code
    ) ||
    /\.plugin\([^)\n]+\)\.(?:api|read|update)\b/.test(code);

  for (const imp of sourceFile.getImportDeclarations()) {
    const modSpec = imp.getModuleSpecifierValue();
    existingImportModules.add(modSpec);
    if (
      modSpec === 'platejs' ||
      modSpec.startsWith('platejs/') ||
      /(?:^|\/)(?:core|subpaths\/root|editor|plate)(?:\/|$)/.test(modSpec)
    ) {
      fileUsesPlate = true;
    }
    if (imp.isTypeOnly()) continue;
    for (const spec of imp.getNamedImports()) {
      if (spec.isTypeOnly()) continue;
      const importedName = spec.getName();
      const localName = spec.getAliasNode()?.getText() ?? importedName;
      let byMod = existingValueImportsByModule.get(modSpec);
      if (!byMod) {
        byMod = new Map();
        existingValueImportsByModule.set(modSpec, byMod);
      }
      byMod.set(importedName, localName);
      if (!existingValueImportsAll.has(importedName)) {
        existingValueImportsAll.set(importedName, {
          localName,
          moduleSpec: modSpec,
        });
      }
    }
  }

  const hasAnyImports = sourceFile.getImportDeclarations().length > 0;
  let allNestedDeclared = null;
  let occupiedNames = null;

  const ensureOccupiedNames = () => {
    if (occupiedNames) return;
    const topDeclared = collectDeclaredNames(sourceFile);
    allNestedDeclared = collectAllNestedDeclaredNames(sourceFile);
    occupiedNames = new Set([...topDeclared, ...allNestedDeclared]);
  };

  const neededImports = new Map();
  const resolvedLocalName = new Map();
  const warnings = [];

  function ensureHelper(helperName, explicitTarget = null) {
    const origin = explicitTarget ? '' : (HELPER_ORIGINS[helperName] ?? '');
    if (inCoreVerbs && origin.startsWith('core/queries/')) {
      return null;
    }
    if (allowAmbient && !hasAnyImports) {
      return helperName;
    }

    const targetMod = resolveImportModuleForHelper(
      helperName,
      normFile,
      existingImportModules,
      explicitTarget
    );
    const cacheKey = `${targetMod}::${helperName}`;
    if (resolvedLocalName.has(cacheKey)) {
      return resolvedLocalName.get(cacheKey);
    }

    ensureOccupiedNames();

    const existingInMod = existingValueImportsByModule
      .get(targetMod)
      ?.get(helperName);
    if (existingInMod && !allNestedDeclared.has(existingInMod)) {
      resolvedLocalName.set(cacheKey, existingInMod);
      return existingInMod;
    }

    const existingAny = existingValueImportsAll.get(helperName);
    if (
      existingAny &&
      !allNestedDeclared.has(existingAny.localName) &&
      (existingAny.moduleSpec === 'platejs' ||
        existingAny.moduleSpec.startsWith('platejs/') ||
        existingAny.moduleSpec.endsWith('/core') ||
        existingAny.moduleSpec.includes('/queries/') ||
        existingAny.moduleSpec.includes('/verbs/') ||
        existingAny.moduleSpec.endsWith('/commands') ||
        existingAny.moduleSpec.endsWith('/api-dom') ||
        existingAny.moduleSpec.includes('/features/'))
    ) {
      resolvedLocalName.set(cacheKey, existingAny.localName);
      return existingAny.localName;
    }

    let localName = helperName;
    if (occupiedNames.has(localName)) {
      localName = pickLocalAlias(helperName, occupiedNames);
    }
    occupiedNames.add(localName);
    resolvedLocalName.set(cacheKey, localName);

    let modMap = neededImports.get(targetMod);
    if (!modMap) {
      modMap = new Map();
      neededImports.set(targetMod, modMap);
    }
    modMap.set(helperName, localName);
    return localName;
  }

  const isSimpleOptionalRoot = (expr) =>
    Node.isIdentifier(expr) ||
    (Node.isPropertyAccessExpression(expr) &&
      !expr.hasQuestionDotToken() &&
      Node.isIdentifier(expr.getExpression()));

  const wrapIfOptionalRoot = (root, rootOptional, exprText) =>
    rootOptional ? `(${root.getText()} ? ${exprText} : undefined)` : exprText;

  const importsHeadlessAI = sourceFile.getImportDeclarations().some((decl) => {
    const spec = decl.getModuleSpecifierValue();
    if (spec !== 'platejs/ai' && !spec.includes('/features/ai')) return false;
    return decl
      .getNamedImports()
      .some(
        (ni) => (ni.getAliasNode()?.getText() ?? ni.getName()) === 'AIPlugin'
      );
  });

  const lookupPluginForFile = (pluginKey, surface, method) => {
    if (pluginKey === 'AIPlugin' && importsHeadlessAI) {
      return (
        lookupPluginSurface('AIPlugin:headless', surface, method) ??
        lookupPluginSurface('AIPlugin', surface, method)
      );
    }
    return lookupPluginSurface(pluginKey, surface, method);
  };

  let totalRewrites = 0;

  // Track local `const u = editor.update`, `u = editor.update`, and `const { update } = e` aliases so we never miswrite `u.selection.set(...)` as `selectionSet(u, ...)`.
  const updateAliasNames = new Set();
  sourceFile.forEachDescendant((n) => {
    if (
      Node.isBinaryExpression(n) &&
      n.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
      Node.isIdentifier(n.getLeft())
    ) {
      const rhs = unwrapExpr(n.getRight());
      if (
        Node.isPropertyAccessExpression(rhs) &&
        rhs.getName() === 'update' &&
        isEditorEligible(classifyReceiver(rhs.getExpression(), checker))
      ) {
        updateAliasNames.add(n.getLeft().getText());
      }
      return;
    }
    if (!Node.isVariableDeclaration(n)) return;
    const nm = n.getNameNode();
    const init = n.getInitializer();
    if (!init) return;
    const base = unwrapExpr(init);
    if (Node.isObjectBindingPattern(nm)) {
      if (isEditorEligible(classifyReceiver(base, checker))) {
        for (const el of nm.getElements()) {
          const propNode = el.getPropertyNameNode();
          const propName = propNode
            ? Node.isStringLiteral(propNode)
              ? propNode.getLiteralValue()
              : propNode.getText()
            : el.getNameNode().getText();
          if (propName === 'update' && Node.isIdentifier(el.getNameNode())) {
            updateAliasNames.add(el.getNameNode().getText());
          }
        }
      }
      return;
    }
    if (!Node.isIdentifier(nm)) return;
    if (
      Node.isPropertyAccessExpression(base) &&
      base.getName() === 'update' &&
      isEditorEligible(classifyReceiver(base.getExpression(), checker))
    ) {
      updateAliasNames.add(nm.getText());
    }
  });

  // Pass -1: Inline local plugin portal/surface bindings in the same block:
  //   - `const p = ed.plugin(P)` -> `p.{api,read,update}.<m>(...a)` => `fn(ed, ...a)`
  //   - `const s = ed.plugin(P).<surf>` -> `s.<m>(...a)` => `fn(ed, ...a)`
  //   - `const { api, read, update } = ed.plugin(P)` -> `api.<m>(...a)` => `fn(ed, ...a)`
  //   - `const { m1, m2 } = ed.plugin(P).<surf>` -> `m1(...a)` => `fn(ed, ...a)`
  {
    const parsePluginCallExpr = (expr) => {
      const base = unwrapExpr(expr);
      if (
        Node.isCallExpression(base) &&
        Node.isPropertyAccessExpression(base.getExpression()) &&
        base.getExpression().getName() === 'plugin' &&
        base.getArguments().length >= 1
      ) {
        const receiverExpr = base.getExpression().getExpression();
        if (!isSimpleOptionalRoot(receiverExpr)) return null;
        const recKind = classifyReceiver(receiverExpr, checker);
        if (!isEditorEligible(recKind) && !isTxEligible(recKind)) return null;
        const pluginKey = resolvePluginKeyFromArg(
          base.getArguments()[0],
          checker
        );
        if (!pluginKey) return null;
        const isTxReceiver =
          recKind === 'tx' ||
          (recKind === 'untyped' &&
            /^(?:tx|draft|writer)$/.test(receiverExpr.getText()));
        return {
          isTxReceiver,
          pluginKey,
          receiverText: receiverExpr.getText(),
        };
      }
      return null;
    };

    const findIdentifierRefsInScope = (scopeNode, name, declNode) => {
      const refs = [];
      scopeNode.forEachDescendant((n) => {
        if (!Node.isIdentifier(n) || n.getText() !== name) return;
        if (n === declNode) return;
        const p = n.getParent();
        if (!p) return;
        if (Node.isPropertyAccessExpression(p) && p.getNameNode() === n) return;
        if (Node.isPropertyAssignment(p) && p.getNameNode() === n) return;
        if (Node.isBindingElement(p) && p.getNameNode() === n) return;
        if (Node.isParameterDeclaration(p) && p.getNameNode() === n) return;
        if (Node.isVariableDeclaration(p) && p.getNameNode() === n) return;
        if (Node.isTypeNode(p) || Node.isTypeReference(p)) return;
        refs.push(n);
      });
      return refs;
    };

    const varStmts = sourceFile.getDescendantsOfKind(
      ts.SyntaxKind.VariableStatement
    );

    for (const stmt of varStmts) {
      if (stmt.wasForgotten()) continue;
      if (isInsideSerializedBrowserEval(stmt)) continue;
      const decls = stmt.getDeclarationList().getDeclarations();
      if (decls.length !== 1) continue;
      const decl = decls[0];
      const init = decl.getInitializer();
      if (!init) continue;
      const scope = stmt.getParent();
      if (!scope || (!Node.isBlock(scope) && !Node.isSourceFile(scope))) {
        continue;
      }

      const nameNode = decl.getNameNode();
      const initBase = unwrapExpr(init);

      if (Node.isIdentifier(nameNode)) {
        const varName = nameNode.getText();
        let portalInfo = parsePluginCallExpr(initBase);
        let fixedSurface = null;
        if (
          !portalInfo &&
          Node.isPropertyAccessExpression(initBase) &&
          (initBase.getName() === 'api' ||
            initBase.getName() === 'read' ||
            initBase.getName() === 'update')
        ) {
          portalInfo = parsePluginCallExpr(initBase.getExpression());
          fixedSurface = initBase.getName();
        }
        if (!portalInfo) continue;
        if (!fixedSurface && portalInfo.isTxReceiver) {
          fixedSurface = 'update';
        }

        const refs = findIdentifierRefsInScope(scope, varName, nameNode);
        if (refs.length === 0) continue;
        const isReassigned = refs.some((ref) => {
          const p1 = ref.getParent();
          return (
            p1 &&
            Node.isBinaryExpression(p1) &&
            p1.getOperatorToken().getKind() === ts.SyntaxKind.EqualsToken &&
            p1.getLeft() === ref
          );
        });
        if (isReassigned) continue;

        const planned = [];
        let allMatched = true;
        for (const ref of refs) {
          const p1 = ref.getParent();
          if (fixedSurface) {
            if (
              Node.isPropertyAccessExpression(p1) &&
              p1.getExpression() === ref &&
              Node.isCallExpression(p1.getParent()) &&
              p1.getParent().getExpression() === p1
            ) {
              const call = p1.getParent();
              const entry =
                lookupPluginForFile(
                  portalInfo.pluginKey,
                  fixedSurface,
                  p1.getName()
                ) ??
                (portalInfo.isTxReceiver
                  ? (lookupPluginForFile(
                      portalInfo.pluginKey,
                      'api',
                      p1.getName()
                    ) ??
                    lookupPluginForFile(
                      portalInfo.pluginKey,
                      'read',
                      p1.getName()
                    ))
                  : null);
              if (entry) {
                planned.push({ call, entry, metaArg: null });
                continue;
              }
            }
          } else if (
            Node.isPropertyAccessExpression(p1) &&
            p1.getExpression() === ref &&
            (p1.getName() === 'api' ||
              p1.getName() === 'read' ||
              p1.getName() === 'update')
          ) {
            const p2 = p1.getParent();
            if (
              Node.isPropertyAccessExpression(p2) &&
              p2.getExpression() === p1 &&
              Node.isCallExpression(p2.getParent()) &&
              p2.getParent().getExpression() === p2
            ) {
              const call = p2.getParent();
              const entry = lookupPluginForFile(
                portalInfo.pluginKey,
                p1.getName(),
                p2.getName()
              );
              if (entry) {
                planned.push({ call, entry, metaArg: null });
                continue;
              }
            } else if (
              p1.getName() === 'update' &&
              Node.isCallExpression(p2) &&
              p2.getExpression() === p1 &&
              p2.getArguments().length === 1 &&
              Node.isPropertyAccessExpression(p2.getParent()) &&
              p2.getParent().getExpression() === p2 &&
              Node.isCallExpression(p2.getParent().getParent()) &&
              p2.getParent().getParent().getExpression() === p2.getParent()
            ) {
              const propNode = p2.getParent();
              const call = propNode.getParent();
              const entry = lookupPluginForFile(
                portalInfo.pluginKey,
                'update',
                propNode.getName()
              );
              if (entry) {
                planned.push({
                  call,
                  entry,
                  metaArg: p2.getArguments()[0].getText(),
                });
                continue;
              }
            }
          }
          allMatched = false;
        }

        if (planned.length > 0) {
          planned.sort((a, b) => b.call.getStart() - a.call.getStart());
          for (const { call, entry, metaArg } of planned) {
            if (call.wasForgotten()) continue;
            const fn = ensureHelper(entry.fn, entry);
            if (!fn) {
              allMatched = false;
              continue;
            }
            if (metaArg) {
              const txParam = pickTxParamName(call);
              const innerArgs = [
                txParam,
                ...call.getArguments().map((a) => a.getText()),
              ].join(', ');
              call.replaceWithText(
                `${portalInfo.receiverText}.update(${metaArg}, (${txParam}) => ${fn}(${innerArgs}))`
              );
            } else {
              const callArgs = [
                portalInfo.receiverText,
                ...call.getArguments().map((a) => a.getText()),
              ].join(', ');
              call.replaceWithText(`${fn}(${callArgs})`);
            }
            totalRewrites += 1;
          }
          if (allMatched && !stmt.wasForgotten()) {
            stmt.remove();
          }
        }
        continue;
      }

      if (Node.isObjectBindingPattern(nameNode)) {
        // Handle `const { schema } = editor.read` -> `const schema = schemaGet(editor)`
        if (
          Node.isPropertyAccessExpression(initBase) &&
          initBase.getName() === 'read' &&
          isEditorEligible(classifyReceiver(initBase.getExpression(), checker))
        ) {
          const elements = nameNode.getElements();
          if (
            elements.length === 1 &&
            !elements[0].getDotDotDotToken() &&
            !elements[0].getInitializer() &&
            Node.isIdentifier(elements[0].getNameNode()) &&
            (elements[0].getPropertyNameNode()?.getText() ??
              elements[0].getNameNode().getText()) === 'schema'
          ) {
            const fn = ensureHelper('schemaGet');
            if (fn) {
              const localName = elements[0].getNameNode().getText();
              const edText = initBase.getExpression().getText();
              const declKind = stmt.getDeclarationList().getDeclarationKind();
              stmt.replaceWithText(
                `${declKind} ${localName} = ${fn}(${edText});`
              );
              totalRewrites += 1;
              continue;
            }
          }
        }
        let portalInfo = parsePluginCallExpr(initBase);
        let fixedSurface = null;
        if (
          !portalInfo &&
          Node.isPropertyAccessExpression(initBase) &&
          (initBase.getName() === 'api' ||
            initBase.getName() === 'read' ||
            initBase.getName() === 'update')
        ) {
          portalInfo = parsePluginCallExpr(initBase.getExpression());
          fixedSurface = initBase.getName();
        }
        if (!portalInfo) continue;

        const elements = nameNode.getElements();
        const planned = [];
        const removableEls = [];

        for (const el of elements) {
          if (el.getDotDotDotToken() || el.getInitializer()) continue;
          const localNode = el.getNameNode();
          if (!Node.isIdentifier(localNode)) continue;
          const localName = localNode.getText();
          const propName = el.getPropertyNameNode()?.getText() ?? localName;
          const refs = findIdentifierRefsInScope(scope, localName, localNode);
          if (refs.length === 0) continue;

          let elAllMatched = true;
          if (fixedSurface) {
            const entry = lookupPluginForFile(
              portalInfo.pluginKey,
              fixedSurface,
              propName
            );
            if (!entry) continue;
            for (const ref of refs) {
              const p1 = ref.getParent();
              if (Node.isCallExpression(p1) && p1.getExpression() === ref) {
                planned.push({ call: p1, entry });
              } else {
                elAllMatched = false;
              }
            }
          } else if (
            propName === 'api' ||
            propName === 'read' ||
            propName === 'update'
          ) {
            for (const ref of refs) {
              const p1 = ref.getParent();
              if (
                Node.isPropertyAccessExpression(p1) &&
                p1.getExpression() === ref &&
                Node.isCallExpression(p1.getParent()) &&
                p1.getParent().getExpression() === p1
              ) {
                const entry = lookupPluginForFile(
                  portalInfo.pluginKey,
                  propName,
                  p1.getName()
                );
                if (entry) {
                  planned.push({ call: p1.getParent(), entry });
                  continue;
                }
              }
              elAllMatched = false;
            }
          } else {
            continue;
          }

          if (elAllMatched) removableEls.push(el);
        }

        if (planned.length > 0) {
          planned.sort((a, b) => b.call.getStart() - a.call.getStart());
          let failedAny = false;
          for (const { call, entry } of planned) {
            if (call.wasForgotten()) continue;
            const fn = ensureHelper(entry.fn, entry);
            if (!fn) {
              failedAny = true;
              continue;
            }
            const callArgs = [
              portalInfo.receiverText,
              ...call.getArguments().map((a) => a.getText()),
            ].join(', ');
            call.replaceWithText(`${fn}(${callArgs})`);
            totalRewrites += 1;
          }
          if (!failedAny && removableEls.length === elements.length) {
            if (!stmt.wasForgotten()) stmt.remove();
          } else if (
            !failedAny &&
            removableEls.length > 0 &&
            !nameNode.wasForgotten()
          ) {
            const remSet = new Set(removableEls);
            const kept = elements
              .filter((e) => !remSet.has(e))
              .map((e) => e.getText());
            if (kept.length > 0) {
              nameNode.replaceWithText(`{ ${kept.join(', ')} }`);
            } else if (!stmt.wasForgotten()) {
              stmt.remove();
            }
          }
        }
      }
    }
  }

  for (let pass = 0; pass < 8; pass += 1) {
    const candidates = [];

    sourceFile.forEachDescendant((node) => {
      if (isInsideSerializedBrowserEval(node)) return;
      // --- 1. CallExpression rewrites ---
      if (Node.isCallExpression(node)) {
        const callee = node.getExpression();

        // (0a) `tx.<domain>[cond ? 'a' : 'b'](...args)` -> `(cond ? fnA : fnB)(tx, ...args)`
        if (Node.isElementAccessExpression(callee)) {
          const bagExpr = callee.getExpression();
          const idxExpr = unwrapExpr(callee.getArgumentExpression());
          if (
            Node.isPropertyAccessExpression(bagExpr) &&
            TX_BAG_DOMAINS.has(bagExpr.getName()) &&
            Node.isConditionalExpression(idxExpr) &&
            Node.isStringLiteral(idxExpr.getWhenTrue()) &&
            Node.isStringLiteral(idxExpr.getWhenFalse())
          ) {
            const txExpr = bagExpr.getExpression();
            const txKind = classifyReceiver(txExpr, checker);
            const domain = bagExpr.getName();
            const trueKey = `${domain}.${idxExpr.getWhenTrue().getLiteralValue()}`;
            const falseKey = `${domain}.${idxExpr.getWhenFalse().getLiteralValue()}`;
            const trueFn = TX_DOMAIN_MAP[trueKey];
            const falseFn = TX_DOMAIN_MAP[falseKey];
            if (isTxEligible(txKind) && trueFn && falseFn) {
              candidates.push({
                build: () => {
                  const f1 = ensureHelper(trueFn);
                  const f2 = ensureHelper(falseFn);
                  if (!f1 || !f2) return null;
                  const callArgs = [
                    txExpr.getText(),
                    ...node.getArguments().map((a) => a.getText()),
                  ].join(', ');
                  return `(${idxExpr.getCondition().getText()} ? ${f1} : ${f2})(${callArgs})`;
                },
                node,
              });
              return;
            }
          }
        }

        if (!Node.isPropertyAccessExpression(callee)) return;

        // (0b) `editor.read((state) => state.view.root())` -> `editor.state.root` (and similar 0-arg state props)
        if (
          callee.getName() === 'read' &&
          node.getArguments().length === 1 &&
          isEditorEligible(classifyReceiver(callee.getExpression(), checker))
        ) {
          const cb = node.getArguments()[0];
          if (
            Node.isArrowFunction(cb) &&
            cb.getParameters().length === 1 &&
            Node.isIdentifier(cb.getParameters()[0].getNameNode()) &&
            !Node.isBlock(cb.getBody())
          ) {
            const paramName = cb.getParameters()[0].getName();
            const body = unwrapExpr(cb.getBody());
            if (
              Node.isCallExpression(body) &&
              body.getArguments().length === 0 &&
              Node.isPropertyAccessExpression(body.getExpression())
            ) {
              const chain = unwindPropertyChain(body.getExpression());
              if (
                !chain.hasOptional &&
                Node.isIdentifier(chain.root) &&
                chain.root.getText() === paramName
              ) {
                const tail = chain.props.map((p) => p.name).join('.');
                const stateProp = READ_STATE_PROP_MAP[tail];
                if (stateProp) {
                  const edText = callee.getExpression().getText();
                  const opt = callee.hasQuestionDotToken() ? '?.' : '.';
                  candidates.push({
                    build: () => `${edText}${opt}state.${stateProp}`,
                    node,
                  });
                  return;
                }
              }
            }
          }
        }

        const isOptionalCall = node.hasQuestionDotToken();
        const { hasOptional, props, root } = unwindPropertyChain(callee);
        const propNames = props.map((p) => p.name);
        const args = node.getArguments();
        const typeArgs = node.getTypeArguments();
        const typeArgsText = typeArgs.length
          ? `<${typeArgs.map((t) => t.getText()).join(', ')}>`
          : '';

        // (0) `R.plugin(P).<api|read|update>.<method>(...args)` AND `tx.plugin(P).<method>(...args)`
        if (
          (propNames.length === 2 &&
            (propNames[0] === 'api' ||
              propNames[0] === 'read' ||
              propNames[0] === 'update')) ||
          propNames.length === 1
        ) {
          const baseRoot = unwrapExpr(root);
          if (
            Node.isCallExpression(baseRoot) &&
            Node.isPropertyAccessExpression(baseRoot.getExpression()) &&
            baseRoot.getExpression().getName() === 'plugin' &&
            baseRoot.getArguments().length >= 1
          ) {
            const receiverExpr = baseRoot.getExpression().getExpression();
            const recKind = classifyReceiver(receiverExpr, checker);
            const isDirectTxPlugin = propNames.length === 1;
            const eligible = isDirectTxPlugin
              ? isTxEligible(recKind)
              : isEditorEligible(recKind) || isTxEligible(recKind);
            if (!eligible) return;
            const pluginKey = resolvePluginKeyFromArg(
              baseRoot.getArguments()[0],
              checker
            );
            if (!pluginKey) return;
            const entry = isDirectTxPlugin
              ? (lookupPluginForFile(pluginKey, 'update', propNames[0]) ??
                lookupPluginForFile(pluginKey, 'api', propNames[0]) ??
                lookupPluginForFile(pluginKey, 'read', propNames[0]))
              : lookupPluginForFile(pluginKey, propNames[0], propNames[1]);
            if (!entry) return;
            const rootOptional =
              baseRoot.getExpression().hasQuestionDotToken() ||
              props[0].optional;
            if (rootOptional && !isSimpleOptionalRoot(receiverExpr)) return;
            candidates.push({
              build: () => {
                const fn = ensureHelper(entry.fn, entry);
                if (!fn) return null;
                const callArgs = [
                  receiverExpr.getText(),
                  ...args.map((a) => a.getText()),
                ].join(', ');
                return wrapIfOptionalRoot(
                  receiverExpr,
                  rootOptional,
                  `${fn}${typeArgsText}(${callArgs})`
                );
              },
              node,
            });
            return;
          }
        }

        // (A) `R.read.<...>(...args)`
        if (propNames[0] === 'read' && propNames.length >= 2) {
          const kind = classifyReceiver(root, checker);
          if (!isEditorEligible(kind)) return;
          const tail = propNames.slice(1).join('.');

          if (Object.hasOwn(READ_STATE_PROP_MAP, tail) && args.length === 0) {
            const stateProp = READ_STATE_PROP_MAP[tail];
            const rText = root.getText();
            const isOpt = hasOptional || isOptionalCall;
            candidates.push({
              build: () =>
                isOpt
                  ? `${rText}?.state.${stateProp}`
                  : `${rText}.state.${stateProp}`,
              node,
            });
            return;
          }

          if (Object.hasOwn(READ_CALL_MAP, tail)) {
            const rootOptional = props[0].optional;
            if (rootOptional && !isSimpleOptionalRoot(root)) return;
            const fnName = READ_CALL_MAP[tail];
            if (
              inCoreVerbs &&
              (HELPER_ORIGINS[fnName] ?? '').startsWith('core/queries/')
            ) {
              return;
            }
            candidates.push({
              build: () => {
                const fn = ensureHelper(fnName);
                if (!fn) return null;
                const callArgs = [
                  root.getText(),
                  ...args.map((a) => a.getText()),
                ].join(', ');
                return wrapIfOptionalRoot(
                  root,
                  rootOptional,
                  `${fn}${typeArgsText}(${callArgs})`
                );
              },
              node,
            });
            return;
          }

          // Plugin key read surface: `editor.read.<pluginKey>.<method>(...)`
          if (propNames.length === 3) {
            const entry = lookupPluginSurface(
              propNames[1],
              'read',
              propNames[2]
            );
            if (entry) {
              const rootOptional = props[0].optional;
              if (rootOptional && !isSimpleOptionalRoot(root)) return;
              candidates.push({
                build: () => {
                  const fn = ensureHelper(entry.fn, entry);
                  if (!fn) return null;
                  const callArgs = [
                    root.getText(),
                    ...args.map((a) => a.getText()),
                  ].join(', ');
                  return wrapIfOptionalRoot(
                    root,
                    rootOptional,
                    `${fn}${typeArgsText}(${callArgs})`
                  );
                },
                node,
              });
              return;
            }
          }
          return;
        }

        // (A2) `state.<...>(...args)` where `state` is strictly typed as `EditorRead` (`'read-bag'`)
        {
          const rKind = classifyReceiver(root, checker);
          if (rKind === 'read-bag' && !hasOptional && !isOptionalCall) {
            const tail = propNames.join('.');
            if (tail !== 'transaction' && Object.hasOwn(READ_CALL_MAP, tail)) {
              const fnName = READ_CALL_MAP[tail];
              if (
                !inCoreVerbs ||
                !(HELPER_ORIGINS[fnName] ?? '').startsWith('core/queries/')
              ) {
                candidates.push({
                  build: () => {
                    const fn = ensureHelper(fnName);
                    if (!fn) return null;
                    const callArgs = [
                      root.getText(),
                      ...args.map((a) => a.getText()),
                    ].join(', ');
                    return `${fn}${typeArgsText}(${callArgs})`;
                  },
                  node,
                });
                return;
              }
            }
          }
        }

        // (B) `R.api.<...>(...args)`
        if (propNames[0] === 'api' && propNames.length >= 2) {
          const kind = classifyReceiver(root, checker);
          if (!isEditorEligible(kind)) return;
          const tail = propNames.slice(1).join('.');
          const rootOptional = props[0].optional;

          if (tail === 'dom.isReadOnly' && args.length === 0) {
            candidates.push({
              build: () =>
                hasOptional || isOptionalCall
                  ? `${root.getText()}?.state.readOnly`
                  : `${root.getText()}.state.readOnly`,
              node,
            });
            return;
          }

          if (Object.hasOwn(API_CALL_MAP, tail)) {
            if (rootOptional && !isSimpleOptionalRoot(root)) return;
            const innerOptionalOnPlugin =
              !rootOptional &&
              props.slice(1).some((p) => p.optional) &&
              !tail.startsWith('dom.') &&
              !tail.startsWith('history.');
            if (innerOptionalOnPlugin) return;
            const fnName = API_CALL_MAP[tail];
            candidates.push({
              build: () => {
                const fn = ensureHelper(fnName);
                if (!fn) return null;
                const callArgs = [
                  root.getText(),
                  ...args.map((a) => a.getText()),
                ].join(', ');
                return wrapIfOptionalRoot(
                  root,
                  rootOptional,
                  `${fn}${typeArgsText}(${callArgs})`
                );
              },
              node,
            });
            return;
          }

          // Plugin key API surface: `editor.api.<pluginKey>.<method>(...)`
          if (propNames.length === 3) {
            const entry = lookupPluginSurface(
              propNames[1],
              'api',
              propNames[2]
            );
            if (entry) {
              if (rootOptional && !isSimpleOptionalRoot(root)) return;
              candidates.push({
                build: () => {
                  const fn = ensureHelper(entry.fn, entry);
                  if (!fn) return null;
                  const callArgs = [
                    root.getText(),
                    ...args.map((a) => a.getText()),
                  ].join(', ');
                  return wrapIfOptionalRoot(
                    root,
                    rootOptional,
                    `${fn}${typeArgsText}(${callArgs})`
                  );
                },
                node,
              });
              return;
            }
          }
          return;
        }

        // (C) `R.update.<domain>.<verb>(...args)` AND curried `R.update(meta).<domain>.<verb>(...args)`
        if (
          (propNames[0] === 'update' && propNames.length === 3) ||
          (propNames.length === 2 &&
            Node.isCallExpression(root) &&
            Node.isPropertyAccessExpression(root.getExpression()) &&
            root.getExpression().getName() === 'update' &&
            root.getArguments().length === 1)
        ) {
          const isCurried = propNames[0] !== 'update';
          const editorExpr = isCurried
            ? root.getExpression().getExpression()
            : root;
          const edKind = classifyReceiver(editorExpr, checker);
          if (!isEditorEligible(edKind)) return;
          const rootOptional = !isCurried && props[0].optional;
          if (rootOptional && !isSimpleOptionalRoot(editorExpr)) return;
          if (isCurried && (hasOptional || isOptionalCall)) return;

          const metaText = isCurried ? root.getArguments()[0].getText() : null;
          const domainName = isCurried ? propNames[0] : propNames[1];
          const methodName = isCurried ? propNames[1] : propNames[2];
          const tail = `${domainName}.${methodName}`;
          const needsReadOnlyGuard =
            !isCurried &&
            (domainName === 'selection' || domainName === 'break');
          const parentStmt = node.getParent();
          const guardAsStmt =
            needsReadOnlyGuard &&
            parentStmt &&
            Node.isExpressionStatement(parentStmt);
          const wrapUpdateCall = (updateCall) => {
            if (!needsReadOnlyGuard) return updateCall;
            const edText = editorExpr.getText();
            const cond = rootOptional
              ? `${edText} && !${edText}.state.readOnly`
              : `!${edText}.state.readOnly`;
            return guardAsStmt
              ? `if (${cond}) { ${updateCall}; }`
              : `(${cond} ? ${updateCall} : undefined)`;
          };

          // Overridable commands -> `editor.update([meta, ](tx) => { tx.run(Command, ...); })`
          if (Object.hasOwn(OVERRIDABLE_UPDATE_MAP, tail)) {
            const kind = OVERRIDABLE_UPDATE_MAP[tail];
            candidates.push({
              build: () => {
                const txParam = pickTxParamName(node);
                const inner = buildOverridableCommandCall(
                  kind,
                  txParam,
                  args,
                  ensureHelper
                );
                if (!inner) return null;
                const cb = `(${txParam}) => { ${inner}; }`;
                const updateCall = metaText
                  ? `${editorExpr.getText()}.update(${metaText}, ${cb})`
                  : `${editorExpr.getText()}${rootOptional && !needsReadOnlyGuard ? '?.' : '.'}update(${cb})`;
                return wrapUpdateCall(updateCall);
              },
              node: guardAsStmt ? parentStmt : node,
            });
            return;
          }

          // Non-overridable core verbs -> `editor.update([meta, ](tx) => verb(tx, ...))`
          if (Object.hasOwn(UPDATE_VERB_MAP, tail)) {
            const { fn: fnName, returnVal } = UPDATE_VERB_MAP[tail];
            candidates.push({
              build: () => {
                const fn = ensureHelper(fnName);
                if (!fn) return null;
                const txParam = pickTxParamName(node);
                const callArgs = [
                  txParam,
                  ...args.map((a) => a.getText()),
                ].join(', ');
                const cb = returnVal
                  ? `(${txParam}) => ${fn}(${callArgs})`
                  : `(${txParam}) => { ${fn}(${callArgs}); }`;
                const updateCall = metaText
                  ? `${editorExpr.getText()}.update(${metaText}, ${cb})`
                  : `${editorExpr.getText()}${rootOptional && !needsReadOnlyGuard ? '?.' : '.'}update(${cb})`;
                return wrapUpdateCall(updateCall);
              },
              node: guardAsStmt ? parentStmt : node,
            });
            return;
          }

          // Feature plugin update surface: `editor.update.<pluginKey>.<method>(...)`
          if (!isCurried) {
            const entry = lookupPluginSurface(domainName, 'update', methodName);
            if (entry) {
              candidates.push({
                build: () => {
                  const fn = ensureHelper(entry.fn, entry);
                  if (!fn) return null;
                  const callArgs = [
                    editorExpr.getText(),
                    ...args.map((a) => a.getText()),
                  ].join(', ');
                  return wrapIfOptionalRoot(
                    editorExpr,
                    rootOptional,
                    `${fn}${typeArgsText}(${callArgs})`
                  );
                },
                node,
              });
              return;
            }
          }
          return;
        }

        // (D) `R.update.command(literalOrKnownCmd, input?)`
        if (
          propNames.length === 2 &&
          propNames[0] === 'update' &&
          propNames[1] === 'command' &&
          !hasOptional &&
          !isOptionalCall &&
          isEditorEligible(classifyReceiver(root, checker))
        ) {
          const cmdName = extractCommandName(args[0]);
          if (cmdName && Object.hasOwn(COMMAND_TOKEN_MAP, cmdName)) {
            const tokName = COMMAND_TOKEN_MAP[cmdName];
            candidates.push({
              build: () => {
                const tok = ensureHelper(tokName);
                if (!tok) return null;
                const txParam = pickTxParamName(node);
                const inputArg = args[1];
                let inner;
                if (cmdName === 'insertText' && inputArg) {
                  if (
                    Node.isStringLiteral(inputArg) ||
                    Node.isNoSubstitutionTemplateLiteral(inputArg)
                  ) {
                    inner = `${txParam}.run(${tok}, { text: ${inputArg.getText()} })`;
                  } else {
                    inner = `${txParam}.run(${tok}, ${inputArg.getText()})`;
                  }
                } else if (inputArg) {
                  inner = `${txParam}.run(${tok}, ${inputArg.getText()})`;
                } else {
                  inner = `${txParam}.run(${tok})`;
                }
                return `${root.getText()}.update((${txParam}) => ${inner})`;
              },
              node,
            });
            return;
          }
          return;
        }

        // (E) `tx.<domain>.<verb>(...args)` -> direct verb/query (NO overrides!)
        if (propNames.length === 2 && !hasOptional && !isOptionalCall) {
          if (Node.isIdentifier(root) && updateAliasNames.has(root.getText())) {
            return;
          }
          const tail = propNames.join('.');
          const txKind = classifyReceiver(root, checker);
          if (txKind === 'tx' || (txKind === 'untyped' && fileUsesPlate)) {
            if (Object.hasOwn(TX_DOMAIN_MAP, tail)) {
              const fnName = TX_DOMAIN_MAP[tail];
              if (
                inCoreVerbs &&
                (HELPER_ORIGINS[fnName] ?? '').startsWith('core/queries/')
              ) {
                return;
              }
              candidates.push({
                build: () => {
                  const fn = ensureHelper(fnName);
                  if (!fn) return null;
                  const callArgs = [
                    root.getText(),
                    ...args.map((a) => a.getText()),
                  ].join(', ');
                  return `${fn}${typeArgsText}(${callArgs})`;
                },
                node,
              });
              return;
            }
            // Feature plugin surface on tx: `tx.<pluginKey>.<method>(...)`
            const entry =
              lookupPluginSurface(propNames[0], 'update', propNames[1]) ??
              lookupPluginSurface(propNames[0], 'read', propNames[1]);
            if (entry) {
              candidates.push({
                build: () => {
                  const fn = ensureHelper(entry.fn, entry);
                  if (!fn) return null;
                  const callArgs = [
                    root.getText(),
                    ...args.map((a) => a.getText()),
                  ].join(', ');
                  return `${fn}${typeArgsText}(${callArgs})`;
                },
                node,
              });
              return;
            }
          }
        }

        // (F) `tx.insertText(path, offset, s, root?)` & `tx.deleteText(path, offset, n, root?)`
        if (
          propNames.length === 1 &&
          (propNames[0] === 'insertText' || propNames[0] === 'deleteText') &&
          !hasOptional &&
          !isOptionalCall &&
          args.length >= 3
        ) {
          const txKind = classifyReceiver(root, checker);
          if (txKind === 'tx' || (txKind === 'untyped' && fileUsesPlate)) {
            const fnName =
              propNames[0] === 'insertText' ? 'textInsertAt' : 'textDeleteAt';
            candidates.push({
              build: () => {
                const fn = ensureHelper(fnName);
                if (!fn) return null;
                const pathArg = args[0].getText();
                const offsetArg = args[1].getText();
                const thirdArg = args[2].getText();
                const fourthArg = args[3]?.getText();
                const pt = `{ offset: ${offsetArg}, path: ${pathArg} }`;
                return fourthArg
                  ? `${fn}(${root.getText()}, ${pt}, ${thirdArg}, ${fourthArg})`
                  : `${fn}(${root.getText()}, ${pt}, ${thirdArg})`;
              },
              node,
            });
            return;
          }
        }

        // (G) Raw `tx` ops outside `RAW_OP_ALLOWED_RE`
        if (
          !allowRawOps &&
          propNames.length === 1 &&
          RAW_TX_OPS.has(propNames[0]) &&
          !hasOptional &&
          !isOptionalCall
        ) {
          const txKind = classifyReceiver(root, checker);
          if (
            txKind === 'tx' ||
            (txKind === 'untyped' &&
              fileUsesPlate &&
              Node.isIdentifier(root) &&
              (root.getText() === 'tx' || root.getText() === 'draft'))
          ) {
            const op = propNames[0];
            if (op === 'insertNodes' && args.length >= 3) {
              candidates.push({
                build: () => {
                  const fn = ensureHelper('nodesInsert');
                  if (!fn) return null;
                  const atExpr = buildAtPathExpr(args[0], args[1]);
                  const rootField = args[3]
                    ? `, root: ${args[3].getText()}`
                    : '';
                  return `${fn}(${root.getText()}, ${args[2].getText()}, { at: ${atExpr}${rootField} })`;
                },
                node,
              });
              return;
            }
            if (op === 'removeNodes' && args.length >= 2) {
              const countExpr = args[2] ? args[2].getText() : '1';
              candidates.push({
                build: () => {
                  const fn = ensureHelper('nodesReplaceChildren');
                  if (!fn) return null;
                  const rootField = args[3]
                    ? `, root: ${args[3].getText()}`
                    : '';
                  return `${fn}(${root.getText()}, [], { at: ${args[0].getText()}, count: ${countExpr}, index: ${args[1].getText()}${rootField} })`;
                },
                node,
              });
              return;
            }
            if (op === 'moveNode' && args.length >= 2) {
              candidates.push({
                build: () => {
                  const fn = ensureHelper('nodesMove');
                  if (!fn) return null;
                  const rootField = args[3]
                    ? `, fromRoot: ${args[2].getText()}, toRoot: ${args[3].getText()}`
                    : args[2]
                      ? `, root: ${args[2].getText()}`
                      : '';
                  return `${fn}(${root.getText()}, { at: ${args[0].getText()}, to: ${args[1].getText()}${rootField} })`;
                },
                node,
              });
              return;
            }
            if (op === 'setNodeProps' && args.length >= 2) {
              candidates.push({
                build: () => {
                  const fn = ensureHelper('nodesSet');
                  if (!fn) return null;
                  const rootField = args[2]
                    ? `, root: ${args[2].getText()}`
                    : '';
                  return `${fn}(${root.getText()}, ${args[1].getText()}, { at: ${args[0].getText()}${rootField} })`;
                },
                node,
              });
              return;
            }
          }
        }

        // (H) `tx.command(literalOrKnownCmd, input?)` -> `tx.run(Token, input)`
        if (
          propNames.length === 1 &&
          propNames[0] === 'command' &&
          !hasOptional &&
          !isOptionalCall &&
          isTxEligible(classifyReceiver(root, checker))
        ) {
          const cmdName = extractCommandName(args[0]);
          if (cmdName === 'addMark') {
            const inputArg = args[1];
            if (inputArg && Node.isObjectLiteralExpression(inputArg)) {
              const keyProp = inputArg.getProperty('key');
              const valProp = inputArg.getProperty('value');
              if (keyProp && Node.isPropertyAssignment(keyProp)) {
                const keyText = keyProp.getInitializer()?.getText();
                const valText =
                  valProp && Node.isPropertyAssignment(valProp)
                    ? valProp.getInitializer()?.getText()
                    : 'true';
                if (keyText) {
                  candidates.push({
                    build: () => {
                      const fn = ensureHelper('marksAdd');
                      if (!fn) return null;
                      return `${fn}(${root.getText()}, ${keyText}, ${valText})`;
                    },
                    node,
                  });
                  return;
                }
              }
            }
          }
          if (cmdName && Object.hasOwn(COMMAND_TOKEN_MAP, cmdName)) {
            const tokName = COMMAND_TOKEN_MAP[cmdName];
            candidates.push({
              build: () => {
                const tok = ensureHelper(tokName);
                if (!tok) return null;
                const inputArg = args[1];
                if (!inputArg) {
                  return `${root.getText()}.run(${tok})`;
                }
                if (
                  cmdName === 'insertText' &&
                  (Node.isStringLiteral(inputArg) ||
                    Node.isNoSubstitutionTemplateLiteral(inputArg))
                ) {
                  return `${root.getText()}.run(${tok}, { text: ${inputArg.getText()} })`;
                }
                if (
                  cmdName === 'insertText' &&
                  Node.isObjectLiteralExpression(inputArg) &&
                  inputArg.getProperty('options')
                ) {
                  const optProp = inputArg.getProperty('options');
                  const textProp = inputArg.getProperty('text');
                  if (
                    optProp &&
                    textProp &&
                    (Node.isPropertyAssignment(optProp) ||
                      Node.isShorthandPropertyAssignment(optProp))
                  ) {
                    const optVal = Node.isPropertyAssignment(optProp)
                      ? optProp.getInitializer()
                      : optProp.getNameNode();
                    const textVal = Node.isPropertyAssignment(textProp)
                      ? textProp.getInitializer()?.getText()
                      : textProp.getName();
                    if (optVal && textVal) {
                      const merged = mergeObjectPayload(
                        optVal,
                        [['text', textVal]],
                        true
                      );
                      return `${root.getText()}.run(${tok}, ${merged})`;
                    }
                  }
                }
                return `${root.getText()}.run(${tok}, ${inputArg.getText()})`;
              },
              node,
            });
            return;
          }
          return;
        }

        return;
      }

      // --- 2. Non-call PropertyAccessExpression rewrites ---
      if (Node.isPropertyAccessExpression(node)) {
        const parent = node.getParent();
        if (Node.isCallExpression(parent) && parent.getExpression() === node) {
          return;
        }
        const prop = node.getName();
        const expr = node.getExpression();

        // `R.read.schema` (when NOT `R.read.schema.canPlace(...)`) -> `R.state.schema`
        if (
          prop === 'schema' &&
          Node.isPropertyAccessExpression(expr) &&
          expr.getName() === 'read' &&
          !expr.hasQuestionDotToken() &&
          !node.hasQuestionDotToken()
        ) {
          const root = expr.getExpression();
          if (!isEditorEligible(classifyReceiver(root, checker))) return;
          if (
            Node.isPropertyAccessExpression(parent) &&
            parent.getExpression() === node &&
            parent.getName() === 'canPlace' &&
            Node.isCallExpression(parent.getParent()) &&
            parent.getParent().getExpression() === parent
          ) {
            return;
          }
          candidates.push({
            build: () => `${root.getText()}.state.schema`,
            node,
          });
        }
      }
    });

    if (candidates.length === 0) break;

    const leafCandidates = candidates.filter((c) => {
      const cStart = c.node.getStart();
      const cEnd = c.node.getEnd();
      return !candidates.some(
        (other) =>
          other !== c &&
          other.node.getStart() >= cStart &&
          other.node.getEnd() <= cEnd
      );
    });

    leafCandidates.sort((a, b) => b.node.getStart() - a.node.getStart());

    let nextText = sourceFile.getFullText();
    let passRewrites = 0;
    for (const item of leafCandidates) {
      const start = item.node.getStart();
      const end = item.node.getEnd();
      const replacement = item.build();
      if (!replacement) continue;
      nextText = nextText.slice(0, start) + replacement + nextText.slice(end);
      passRewrites += 1;
      totalRewrites += 1;
    }
    if (passRewrites === 0) break;
    sourceFile.replaceWithText(nextText);
  }

  // Add required imports
  for (const [modSpec, helperMap] of neededImports.entries()) {
    const entries = [...helperMap.entries()].sort((a, b) =>
      a[0].localeCompare(b[0])
    );
    const existingDecl = sourceFile
      .getImportDeclarations()
      .find(
        (imp) =>
          !imp.isTypeOnly() &&
          !imp.getNamespaceImport() &&
          imp.getModuleSpecifierValue() === modSpec
      );

    if (existingDecl) {
      const existingNames = new Set(
        existingDecl.getNamedImports().map((s) => s.getName())
      );
      for (const [importedName, localName] of entries) {
        if (existingNames.has(importedName)) continue;
        existingDecl.addNamedImport(
          localName === importedName
            ? importedName
            : { alias: localName, name: importedName }
        );
      }
    } else {
      const namedImports = entries.map(([importedName, localName]) =>
        localName === importedName
          ? importedName
          : { alias: localName, name: importedName }
      );
      sourceFile.addImportDeclaration({
        moduleSpecifier: modSpec,
        namedImports,
      });
    }
  }

  // Remove now-unused `editorCommands` / `domCommands` imports if we rewrote all references
  if (totalRewrites > 0) {
    for (const imp of sourceFile.getImportDeclarations()) {
      if (imp.isTypeOnly()) continue;
      for (const spec of imp.getNamedImports()) {
        const name = spec.getName();
        if (name !== 'editorCommands' && name !== 'domCommands') continue;
        const local = spec.getAliasNode()?.getText() ?? name;
        let used = false;
        sourceFile.forEachDescendant((n) => {
          if (used || !Node.isIdentifier(n) || n.getText() !== local) return;
          const p = n.getParent();
          if (p && Node.isImportSpecifier(p)) return;
          if (
            p &&
            Node.isPropertyAccessExpression(p) &&
            p.getNameNode() === n
          ) {
            return;
          }
          used = true;
        });
        if (!used) {
          spec.remove();
          if (
            imp.getNamedImports().length === 0 &&
            !imp.getDefaultImport() &&
            !imp.getNamespaceImport()
          ) {
            imp.remove();
            break;
          }
        }
      }
    }
  }

  const residuals = collectResiduals(
    sourceFile,
    normFile,
    checker,
    fileUsesPlate
  );
  const nextCode = sourceFile.getFullText();
  return {
    changed: nextCode !== code,
    code: nextCode,
    residuals,
    rewrites: totalRewrites,
    warnings,
  };
}

/**
 * Transform TypeScript / JavaScript code fences inside an MDX document.
 */
export function transformMdxText(mdx, filePath = 'doc.mdx', options = {}) {
  if (!QUICK_FILTER_RE.test(mdx)) {
    return {
      changed: false,
      code: mdx,
      residuals: [],
      rewrites: 0,
      warnings: [],
    };
  }

  let totalRewrites = 0;
  const warnings = [];
  const residuals = [];
  const fenceRe = /(^```([a-zA-Z0-9_-]*)([^\n]*)\n)([\s\S]*?)(^```[ \t]*$)/gm;

  const nextMdx = mdx.replace(
    fenceRe,
    (fullMatch, openLine, langRaw, _meta, body, closeLine, matchOffset) => {
      if (!QUICK_FILTER_RE.test(body)) {
        return fullMatch;
      }
      const lang = (langRaw || '').toLowerCase();
      if (
        lang &&
        !['ts', 'tsx', 'typescript', 'js', 'jsx', 'javascript'].includes(lang)
      ) {
        return fullMatch;
      }
      const ext =
        lang === 'tsx'
          ? '.tsx'
          : lang === 'jsx'
            ? '.jsx'
            : lang === 'js' || lang === 'javascript'
              ? '.js'
              : '.ts';
      const lineOffset = mdx.slice(0, matchOffset).split('\n').length;
      const res = transformSourceText(body, `${filePath}.fence${ext}`, {
        allowAmbient: true,
        project: options.project,
        relFilePath: filePath,
      });
      warnings.push(...res.warnings);
      for (const r of res.residuals) {
        residuals.push({ ...r, line: r.line + lineOffset });
      }
      if (!res.changed) return fullMatch;
      totalRewrites += res.rewrites;
      return `${openLine}${res.code}${closeLine}`;
    }
  );

  return {
    changed: nextMdx !== mdx,
    code: nextMdx,
    residuals,
    rewrites: totalRewrites,
    warnings,
  };
}

function readdirSyncSafe(p) {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Walk workspace directories from disk (covering both public git and .git-private).
 */
export function scanWorkspaceFiles(root = process.cwd(), explicitTargets = []) {
  const files = [];

  function walk(absPath) {
    if (!existsSync(absPath)) return;
    for (const entry of readdirSync(absPath, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.next')) continue;
      const full = join(absPath, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|mdx)$/.test(entry.name)) {
        continue;
      }
      const rel = toPosix(relative(root, full));
      if (ALLOWED_FILES.has(rel) || CORE_VERB_IMPL_RE.test(rel)) continue;
      if (rel.startsWith('apps/www/src/registry/changelog/')) continue;
      files.push({ full, rel });
    }
  }

  if (explicitTargets.length > 0) {
    for (const t of explicitTargets) {
      const full = resolve(root, t);
      if (!existsSync(full)) continue;
      if (readdirSyncSafe(full)) {
        walk(full);
      } else {
        const rel = toPosix(relative(root, full));
        if (!ALLOWED_FILES.has(rel) && !CORE_VERB_IMPL_RE.test(rel)) {
          files.push({ full, rel });
        }
      }
    }
  } else {
    for (const dir of SCAN_DIRS) {
      walk(join(root, dir));
    }
  }

  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

export function runCodemod({
  files: explicitTargets = [],
  root = process.cwd(),
  write = false,
} = {}) {
  const targets = scanWorkspaceFiles(root, explicitTargets);
  const changedFiles = [];
  const warnings = [];
  const residuals = [];

  let totalRewrites = 0;
  const pool = new WorkspaceProjectPool(root);

  // Pre-filter and batch by nearest tsconfig.json so each ts.Program is built ONCE
  // and NEVER invalidated by source edits.
  const mdxQueue = [];
  const untypedQueue = [];
  const byTsConfig = new Map();

  for (const item of targets) {
    const raw = readFileSync(item.full, 'utf-8');
    if (!QUICK_FILTER_RE.test(raw)) continue;
    if (item.rel.endsWith('.mdx')) {
      mdxQueue.push({ ...item, raw });
      continue;
    }
    const tsConfig = pool.findNearestTsConfig(item.full);
    if (!tsConfig) {
      untypedQueue.push({ ...item, raw });
      continue;
    }
    let bucket = byTsConfig.get(tsConfig);
    if (!bucket) {
      bucket = [];
      byTsConfig.set(tsConfig, bucket);
    }
    bucket.push({ ...item, raw });
  }

  const recordResult = (item, result) => {
    warnings.push(...result.warnings);
    residuals.push(...result.residuals);
    if (result.changed) {
      changedFiles.push({ rewrites: result.rewrites, rel: item.rel });
      totalRewrites += result.rewrites;
      if (write) {
        writeFileSync(item.full, result.code, 'utf-8');
      }
    }
  };

  // 1. Typed TS/TSX files grouped by tsconfig.json (raw ts.Program + TypeChecker per group)
  const tsLibDir = resolveTsLibDir(root);
  const sharedSourceFileCache = new Map();

  for (const [tsConfigFilePath, bucket] of byTsConfig) {
    let program = null;
    let tsChecker = null;
    try {
      const cfg = ts.readConfigFile(tsConfigFilePath, ts.sys.readFile);
      const parsed = ts.parseJsonConfigFileContent(
        cfg.config ?? {},
        ts.sys,
        dirname(tsConfigFilePath)
      );
      const compilerOptions = {
        ...parsed.options,
        noEmit: true,
        skipDefaultLibCheck: true,
        skipLibCheck: true,
      };
      const host = ts.createCompilerHost(compilerOptions, true);
      if (tsLibDir) {
        host.getDefaultLibLocation = () => tsLibDir;
        host.getDefaultLibFileName = (o) =>
          join(tsLibDir, ts.getDefaultLibFileName(o));
      }
      const origGetSourceFile = host.getSourceFile.bind(host);
      host.getSourceFile = (fileName, languageVersion, ...rest) => {
        if (tsLibDir && fileName.startsWith(tsLibDir)) {
          const cacheKey = `${fileName}@${typeof languageVersion === 'object' ? languageVersion?.languageVersion : languageVersion}`;
          if (sharedSourceFileCache.has(cacheKey)) {
            return sharedSourceFileCache.get(cacheKey);
          }
          const sf = origGetSourceFile(fileName, languageVersion, ...rest);
          sharedSourceFileCache.set(cacheKey, sf);
          return sf;
        }
        return origGetSourceFile(fileName, languageVersion, ...rest);
      };
      program = ts.createProgram(
        bucket.map((item) => item.full),
        compilerOptions,
        host
      );
      tsChecker = program.getTypeChecker();
    } catch {
      program = null;
      tsChecker = null;
    }

    let processedInBucket = 0;
    for (const item of bucket) {
      let typeSnapshot = null;
      if (program && tsChecker) {
        const tsSf = program.getSourceFile(item.full);
        if (tsSf) {
          typeSnapshot = buildRawTypeSnapshot(tsSf, tsChecker);
        }
      }
      const inMemSf = pool.fallbackProject.createSourceFile(
        `/__w5_work__/${item.rel}`,
        item.raw,
        { overwrite: true, scriptKind: scriptKindForPath(item.full) }
      );
      try {
        const result = transformSourceFile(inMemSf, item.raw, {
          allowAmbient: false,
          checker: typeSnapshot,
          relFilePath: item.rel,
        });
        recordResult(item, result);
      } finally {
        pool.fallbackProject.removeSourceFile(inMemSf);
      }
      processedInBucket += 1;
      if (processedInBucket % 200 === 0) {
        pool.fallbackProject = createMorphProject();
      }
    }
    program = null;
    tsChecker = null;
    pool.fallbackProject = createMorphProject();
  }

  // 2. Untyped JS/MJS/JSX/CJS files
  for (const item of untypedQueue) {
    const inMemSf = pool.fallbackProject.createSourceFile(
      `/__w5_work__/${item.rel}`,
      item.raw,
      { overwrite: true, scriptKind: scriptKindForPath(item.full) }
    );
    try {
      const result = transformSourceFile(inMemSf, item.raw, {
        allowAmbient: false,
        checker: null,
        relFilePath: item.rel,
      });
      recordResult(item, result);
    } finally {
      pool.fallbackProject.removeSourceFile(inMemSf);
    }
  }

  // 3. MDX fenced code blocks
  for (const item of mdxQueue) {
    const result = transformMdxText(item.raw, item.rel, {
      project: pool.fallbackProject,
    });
    recordResult(item, result);
  }

  changedFiles.sort((a, b) => a.rel.localeCompare(b.rel));
  residuals.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  return {
    changedFiles,
    residuals,
    scanned: targets.length,
    totalRewrites,
    warnings,
  };
}

function main() {
  const args = process.argv.slice(2);
  const isWrite = args.includes('--write');
  const isCheck = args.includes('--check') || !isWrite;
  const rootArg = args.find((a) => a.startsWith('--root='));
  const root = rootArg
    ? resolve(rootArg.slice('--root='.length))
    : process.cwd();
  const positional = args.filter((a) => !a.startsWith('--'));

  if (isWrite && args.includes('--check')) {
    console.error('Pass either --check or --write, not both.');
    process.exit(2);
  }

  const res = runCodemod({ files: positional, root, write: isWrite });

  for (const w of res.warnings) {
    console.warn(`[ax-w5-reads-verbs-commands] WARN: ${w}`);
  }

  if (isWrite) {
    console.log(
      `[ax-w5-reads-verbs-commands] Rewrote ${res.totalRewrites} callsite(s) across ${res.changedFiles.length} file(s) (scanned ${res.scanned}).`
    );
    if (res.residuals.length > 0) {
      console.warn(
        `[ax-w5-reads-verbs-commands] ${res.residuals.length} remaining legacy reference(s) require manual review:`
      );
      for (const r of res.residuals.slice(0, 40)) {
        console.warn(`  - ${r.file}:${r.line}: ${r.detail}`);
      }
    }
    return;
  }

  if (isCheck) {
    let failed = false;
    if (res.changedFiles.length > 0) {
      failed = true;
      console.error(
        `[ax-w5-reads-verbs-commands] ${res.changedFiles.length} file(s) have ${res.totalRewrites} pending rewrite(s):`
      );
      for (const f of res.changedFiles.slice(0, 40)) {
        console.error(`  - ${f.rel} (${f.rewrites})`);
      }
      if (res.changedFiles.length > 40) {
        console.error(`  ... and ${res.changedFiles.length - 40} more.`);
      }
    }
    if (res.residuals.length > 0) {
      failed = true;
      console.error(
        `[ax-w5-reads-verbs-commands] ${res.residuals.length} unmigrated legacy reference(s) remain:`
      );
      for (const r of res.residuals.slice(0, 40)) {
        console.error(`  - ${r.file}:${r.line}: ${r.detail}`);
      }
      if (res.residuals.length > 40) {
        console.error(`  ... and ${res.residuals.length - 40} more.`);
      }
    }
    if (res.warnings.length > 0) {
      failed = true;
    }
    if (failed) process.exit(1);

    console.log(
      `[ax-w5-reads-verbs-commands] Clean: 0 pending rewrites and 0 legacy references across ${res.scanned} scanned files.`
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
