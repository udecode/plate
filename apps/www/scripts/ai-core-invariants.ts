import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  BlockquotePlugin,
  childrenGet,
  createBranch,
  createEditor,
  createView,
  definePlugin,
  getSpeculativeLane,
  isElementNode,
  lifecycleFacet,
  LinkPlugin,
  nodesById,
  nodesInsert,
  nodesRemove,
  openSpeculativeLane,
  ParagraphPlugin,
  pluginElementType,
  provide,
  recordSet,
  selectionSet,
  subscribeSpeculativeLanes,
  textInsert,
  textString,
  updateResult,
} from 'platejs';
import {
  type AIContextRecordProvider,
  applyAiBlockRefresh,
  BaseAiBlockPlugin,
  clearAiBlockSourceRecords,
  createEditorAgent,
  decideChange,
  readAiBlockSourceRecord,
  refreshAiBlock,
  serializeAIVisibleMarkdown,
  writeProposal,
} from 'platejs/ai';
import {
  AIPlugin,
  aiFinish,
  aiSet,
  aiSetError,
  aiShow,
  aiStart,
  aiStop,
  CopilotPlugin,
  copilotAccept,
  copilotAcceptNextWord,
  copilotSetBlockSuggestion,
  copilotStop,
  copilotTriggerSuggestion,
  getAIPluginState,
  registerEditorTools,
} from 'platejs/ai/react';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredPropose,
} from 'platejs/authored';
import { HistoryPlugin } from 'platejs/history';
import { defineLens } from 'platejs/labs/lens';
import { LockPlugin } from 'platejs/lock';
import { MarkdownPlugin } from 'platejs/markdown';
import { TableCellPlugin, TablePlugin, TableRowPlugin } from 'platejs/table';

import { createAIDraftSession } from '../../../packages/platejs/src/features/ai/aiDraftSession';
import {
  annotatePendingAuthoredBlocks,
  readWorkspaceAiRecordRefs,
} from '../../../packages/platejs/src/features/ai/contracts/workspace-projection';
import {
  buildInlineAIRequest,
  readAISelectionExcerpt,
} from '../../../packages/platejs/src/features/ai/inlineAIRequest.internal';

type Violation = Readonly<{
  caseId: string;
  detail: string;
  fix: string;
  law: string;
}>;

const ROOT = path.resolve(import.meta.dir, '../../..');
const caseArg = process.argv.find((arg) => arg.startsWith('--case='));
const caseFilter = caseArg ? caseArg.slice('--case='.length) : null;

const violations: Violation[] = [];
const lawCounts = new Map<string, number>();

const check = (
  law: string,
  caseId: string,
  condition: boolean,
  detail: string,
  fix: string
) => {
  if (caseFilter && !caseId.includes(caseFilter) && !law.includes(caseFilter)) {
    return;
  }
  lawCounts.set(law, (lawCounts.get(law) ?? 0) + 1);
  if (!condition) {
    violations.push({ caseId, detail, fix, law });
  }
};

const readRepo = (relPath: string) =>
  readFileSync(path.join(ROOT, relPath), 'utf-8');

// 1. Static barrel & single-owner boundary invariants
function runStaticChecks() {
  const aiIndex = readRepo('packages/platejs/src/features/ai/index.ts');
  const reactIndex = readRepo(
    'packages/platejs/src/subpaths/ai/react/index.ts'
  );
  const workspaceProjection = readRepo(
    'packages/platejs/src/features/ai/contracts/workspace-projection.ts'
  );
  const aiKitCore = readRepo(
    'apps/www/src/registry/components/editor/ai-kit-core.tsx'
  );
  const useWorkspaceAiSessionSrc = readRepo(
    'packages/platejs/src/subpaths/ai/react/useWorkspaceAiSession.ts'
  );
  const liveBlockStoreSrc = readRepo(
    'apps/www/src/registry/components/editor/live-block-store.ts'
  );

  check(
    'static-barrel-hygiene',
    'no-internal-import-in-ai-index',
    !/from\s+['"][^'"]*\.internal['"]/.test(aiIndex),
    'packages/platejs/src/features/ai/index.ts imports directly from a .internal module',
    'Move public functions into a public contract module instead of re-exporting from .internal.ts'
  );

  check(
    'static-barrel-hygiene',
    'no-duplicate-inline-types-in-ai-react-index',
    !/export\s+type\s+(WorkspaceAiSessionStatus|EditorAgentCaretRect|EditorAgentCaretGeometry|CopilotCompleteContext|CopilotCompletionResult|CopilotCompleteOptions|CopilotPluginState|AIPluginStartOptions|AIPluginStartResult|UseWebMCPOptions)\b/.test(
      reactIndex
    ),
    'packages/platejs/src/subpaths/ai/react/index.ts defines duplicate or dead inline types',
    'Delete dead types and re-export canonical types from their owning implementation files'
  );

  check(
    'static-barrel-hygiene',
    'no-dead-exports-in-ai-react-index',
    !/\b(AIDefinition|aiSetShowChanges)\b/.test(reactIndex),
    'packages/platejs/src/subpaths/ai/react/index.ts still exports AIDefinition or aiSetShowChanges',
    'Remove dead exports from packages/platejs/src/subpaths/ai/react/index.ts'
  );

  check(
    'static-barrel-hygiene',
    'no-duplicate-copilot-or-dead-types-in-ai-index',
    !/\b(BaseCopilotPlugin|copilotAccept|EditorAgentTarget|EditorInkPassageMark)\b/.test(
      aiIndex
    ),
    'packages/platejs/src/features/ai/index.ts still exports duplicate headless Copilot symbols or dead types',
    'Keep Copilot exports on platejs/ai/react and cut dead EditorAgentTarget/EditorInkPassageMark'
  );

  check(
    'static-barrel-hygiene',
    'no-isPathLockedOnEditor-bypass',
    !/\bisPathLockedOnEditor\b/.test(workspaceProjection),
    'workspace-projection.ts still defines unmapped isPathLockedOnEditor',
    'Delete isPathLockedOnEditor and route lock checks through hasNonWritableAt'
  );

  check(
    'static-barrel-hygiene',
    'no-showAI-wrapper-in-ai-kit-core',
    !/\bexport\s+const\s+showAI\b|\bconst\s+showAI\s*=/.test(aiKitCore),
    'ai-kit-core.tsx still defines a divergent showAI wrapper that unwraps read-only views',
    'Delete showAI and call aiShow(editor) directly'
  );

  check(
    'static-barrel-hygiene',
    'no-render-phase-updateHandlers-in-useWorkspaceAiSession',
    !/^\s{2}runtime\.updateHandlers\(/m.test(useWorkspaceAiSessionSrc),
    'useWorkspaceAiSession.ts calls runtime.updateHandlers() directly during render',
    'Move runtime.updateHandlers() into useIsomorphicLayoutEffect'
  );

  check(
    'static-barrel-hygiene',
    'no-render-phase-liveBlockStoreCount-in-live-block-store',
    !/liveBlockStoreCount\s*\+=/.test(liveBlockStoreSrc),
    'live-block-store.ts mutates a module-global counter inside createLiveBlockStore',
    'Use deterministic instance identity without mutating module globals during render'
  );
}

// 2. SpeculativeLane tx isolation & lens compatibility
function runSpeculativeLaneChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Hello' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin],
  });

  // 2a. stateFields: 'deny' lens must not crash SpeculativeLane tx ops
  const denyFieldsLens = defineLens({ stateFields: 'deny' });
  const confined = createView(ed, { lens: denyFieldsLens });
  let lensThrew: unknown = null;
  try {
    confined.tx((tx) => {
      const lane = openSpeculativeLane(confined, {
        hypothesisTail: ' world',
        id: 'deny-fields-lane',
        tx,
      });
      lane.revise(' world!', { tx });
    });
  } catch (error) {
    lensThrew = error;
  }
  check(
    'speculative-lane-tx-isolation',
    'lane-works-under-stateFields-deny-lens',
    lensThrew === null &&
      getSpeculativeLane(ed, 'deny-fields-lane')?.hypothesisTail === ' world!',
    `SpeculativeLane under stateFields:'deny' lens threw=${String(lensThrew)} tail=${String(
      getSpeculativeLane(ed, 'deny-fields-lane')?.hypothesisTail
    )}`,
    'Stage SpeculativeLane ops per TxDraft instead of tx.setField(LANE_TX_FIELD)'
  );

  // 2b. Pure lane-only tx must not bump editor.state.version or fake 'committed'
  const versionBefore = ed.state.version;
  const laneOnlyRes = updateResult(ed, (tx) => {
    openSpeculativeLane(ed, {
      hypothesisTail: 'ghost',
      id: 'pure-lane-only',
      tx,
    });
  });
  check(
    'speculative-lane-tx-isolation',
    'pure-lane-tx-preserves-version-and-unchanged',
    ed.state.version === versionBefore &&
      laneOnlyRes.status === 'unchanged' &&
      getSpeculativeLane(ed, 'pure-lane-only')?.hypothesisTail === 'ghost',
    `versionBefore=${versionBefore} versionAfter=${ed.state.version} status=${laneOnlyRes.status} tail=${String(
      getSpeculativeLane(ed, 'pure-lane-only')?.hypothesisTail
    )}`,
    'Commit standalone speculative lane ops without bumping document version or setting __hasFieldChanges'
  );

  // 2c. editor.can() dry-run must not clobber outer tx or live lane
  const liveLane = openSpeculativeLane(ed, {
    hypothesisTail: 'v1',
    id: 'dry-run-guard',
  });
  ed.can((tx) => {
    liveLane.revise('v-dry', { tx });
    return true;
  });
  check(
    'speculative-lane-tx-isolation',
    'dry-run-leaves-active-lane-untouched',
    liveLane.snapshot().hypothesisTail === 'v1' &&
      getSpeculativeLane(ed, 'dry-run-guard')?.hypothesisTail === 'v1',
    `tail after can()=${String(liveLane.snapshot().hypothesisTail)}`,
    'Key SpeculativeLane pending ops by TxDraft so dry-run abort only retires dry-run ops'
  );

  // 2d. Read-only view must abort standalone speculative lane commits
  const roView = createView(ed, { lens: defineLens({ readOnly: true }) });
  let roThrew = false;
  try {
    roView.tx((tx) => {
      openSpeculativeLane(roView, {
        hypothesisTail: 'ro-leak',
        id: 'ro-lane',
        tx,
      });
    });
  } catch {
    roThrew = true;
  }
  check(
    'speculative-lane-tx-isolation',
    'read-only-lens-aborts-standalone-lane',
    getSpeculativeLane(ed, 'ro-lane') === null,
    `roThrew=${roThrew} ro-lane=${String(getSpeculativeLane(ed, 'ro-lane')?.status)}`,
    'Guard commitStandalone with !roBlocked(e, s, false) in core/editor.ts'
  );

  ed.destroy();

  // 2e. Refused AuthoredPlugin promote with no selection must refuse and reset txRefusedAbort
  const authSchemaEd = createEditor({
    plugins: [ParagraphPlugin, TablePlugin, TableRowPlugin, TableCellPlugin],
  });
  const authTableType = pluginElementType(authSchemaEd, TablePlugin);
  const authRowType = pluginElementType(authSchemaEd, TableRowPlugin);
  const authCellType = pluginElementType(authSchemaEd, TableCellPlugin);
  authSchemaEd.destroy();
  const authEd = createEditor({
    initialValue: [
      {
        children: [
          {
            children: [
              {
                children: [
                  { children: [{ text: 'Cell 1' }], type: 'paragraph' },
                ],
                id: 'c1',
                type: authCellType,
              },
            ],
            id: 'r1',
            type: authRowType,
          },
        ],
        id: 't1',
        type: authTableType,
      },
      { children: [{ text: 'after' }], id: 'p-after', type: 'paragraph' },
    ],
    plugins: [
      ParagraphPlugin,
      TablePlugin,
      TableRowPlugin,
      TableCellPlugin,
      AuthoredPlugin,
    ],
  });
  const propView = createView(authEd, { authorId: 'u1' });
  propView.update((tx) => {
    authoredPropose(tx, { changeId: 'del-row' });
    nodesRemove(tx, { at: [0, 0] });
  });
  const promoteLane = openSpeculativeLane(propView, {
    hypothesisTail: 'x',
    id: 'refuse-promote',
  });
  const promoteRes = updateResult(propView, (tx) => {
    promoteLane.promote({
      apply: (t) => {
        authoredPropose(t, { changeId: 'ins-deleted-row' });
        textInsert(t, 'X', { at: { offset: 0, path: [0, 0, 0, 0, 0] } });
      },
      tx,
    });
  });
  authEd.update((tx) => {
    textInsert(tx, '1', { at: { offset: 0, path: [1, 0] } });
  });
  authEd.update((tx) => {
    textInsert(tx, '2', { at: { offset: 0, path: [1, 0] } });
  });
  const afterText = textString(authEd, [1]);
  check(
    'speculative-lane-tx-isolation',
    'refused-authored-promote-keeps-lane-and-next-edit-intact',
    promoteRes.status === 'refused' &&
      promoteLane.snapshot().status === 'active' &&
      afterText === '21after',
    `promoteStatus=${promoteRes.status} laneStatus=${promoteLane.snapshot().status} afterText=${JSON.stringify(afterText)}`,
    'Run admitDraft and reset capability abort state before commitStandalone in core/editor.ts'
  );
  authEd.destroy();

  // 2f. beforePublish throw must retire newly opened tx lanes
  let shouldThrow = false;
  const throwBeforePublish = definePlugin({
    build: () => [
      provide(lifecycleFacet, {
        beforePublish: () => {
          if (shouldThrow) throw new Error('beforePublish-boom');
        },
      }),
    ],
    key: 'throw-before-publish',
  });
  const bpEd = createEditor({
    initialValue: [
      { children: [{ text: 'Hello' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, throwBeforePublish],
  });
  shouldThrow = true;
  try {
    bpEd.update((tx) => {
      openSpeculativeLane(bpEd, { hypothesisTail: 'ghost', id: 'bp-lane', tx });
      textInsert(tx, '!', { at: { offset: 5, path: [0, 0] } });
    });
  } catch {
    // expected
  }
  shouldThrow = false;
  check(
    'speculative-lane-tx-isolation',
    'beforePublish-throw-retires-opened-tx-lane',
    getSpeculativeLane(bpEd, 'bp-lane') === null,
    `bp-lane=${String(getSpeculativeLane(bpEd, 'bp-lane')?.status)}`,
    'Pass current TxDraft to runLocked catch abort handler so beforePublish throws retire staged lanes'
  );
  bpEd.destroy();

  // 2g. Standalone lane-only tx must release F_TX before notifying lane subscribers
  const reenterEd = createEditor({
    initialValue: [
      { children: [{ text: 'Start' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin],
  });
  let reenterErr: unknown = null;
  let reenterRan = false;
  const unsubReenter = subscribeSpeculativeLanes(reenterEd, () => {
    if (reenterRan) return;
    reenterRan = true;
    try {
      reenterEd.update((tx) => {
        textInsert(tx, '!', { at: { offset: 5, path: [0, 0] } });
      });
    } catch (error) {
      reenterErr = error;
    }
  });
  reenterEd.update((tx) => {
    openSpeculativeLane(reenterEd, {
      hypothesisTail: 'x',
      id: 'reenter-lane',
      tx,
    });
  });
  unsubReenter();
  check(
    'speculative-lane-tx-isolation',
    'standalone-lane-subscriber-can-write-without-nested-tx-error',
    reenterErr === null && textString(reenterEd, [0]) === 'Start!',
    `reenterErr=${String(reenterErr)} text=${JSON.stringify(textString(reenterEd, [0]))}`,
    'Release F_TX and clear e._tr before invoking specHooks.commitStandalone(txDraft) in core/editor.ts'
  );
  reenterEd.destroy();
}

// 3. Direct createBranch + commitBranch preserves baseValue
function runBranchBaseValueChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Block A' }], id: 'a', type: 'paragraph' },
      { children: [{ text: 'Block B' }], id: 'b', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin],
  });
  const branch = createBranch(ed);
  branch.update((tx) => {
    textInsert(tx, ' (branch)', { at: { offset: 7, path: [1, 0] } });
  });
  // Concurrent human edit on Block A after branch fork
  ed.update((tx) => {
    textInsert(tx, ' (human)', { at: { offset: 7, path: [0, 0] } });
  });
  const agent = createEditorAgent(ed, {
    access: 'edit',
    authorId: 'agent:test',
    lens: 'allow-all',
  });
  const res = agent.commitBranch(branch);
  const blockAText = textString(ed, [0]);
  const blockBText = textString(ed, [1]);
  check(
    'branch-commit-base-value',
    'direct-createBranch-preserves-concurrent-human-edit',
    res.ok &&
      blockAText === 'Block A (human)' &&
      blockBText === 'Block B (branch)',
    `res.ok=${res.ok} blockA=${JSON.stringify(blockAText)} blockB=${JSON.stringify(blockBText)}`,
    'Store immutable baseValue in setBranchSourceMeta inside createBranch()'
  );
  agent.dispose();
  branch.destroy();
  ed.destroy();
}

// 4. Denied-root lens fails closed on aiApply/aiSuggest
function runDeniedRootLensChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Secret doc' }], id: 's1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, AuthoredPlugin],
  });
  const deniedRootLens = defineLens({
    roots: { allow: () => false },
  });
  const session = createAIDraftSession(ed, {
    authorId: 'ai',
    lens: deniedRootLens,
    mode: 'detached',
  });
  session.set('Injected text');
  const applyRes = session.apply();
  const suggestRes = session.suggest();
  const docText = textString(ed);
  check(
    'denied-root-lens-fail-closed',
    'denied-root-blocks-aiApply-and-aiSuggest',
    applyRes.status !== 'applied' &&
      suggestRes.status !== 'applied' &&
      docText === 'Secret doc',
    `apply=${applyRes.status} suggest=${suggestRes.status} docText=${JSON.stringify(docText)}`,
    'Fail closed in createAIDraftSession when confinedEditor is null instead of falling back to rawEditor'
  );
  session.dispose();
  ed.destroy();
}

// 5. writeProposal hidden-prefix identity & AuthoredPlugin required
function runWriteProposalChecks() {
  // 5a. Hidden prefix must not shift b2 target onto b3
  const edWithAuthored = createEditor({
    initialValue: [
      { children: [{ text: 'Hidden one' }], id: 'b1', type: 'paragraph' },
      { children: [{ text: 'Target two' }], id: 'b2', type: 'paragraph' },
      { children: [{ text: 'Neighbor three' }], id: 'b3', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, AuthoredPlugin],
  });
  const hideB1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'b1',
      writable: (block) => (block as { id?: string }).id !== 'b1',
    },
  });
  const lensView = createView(edWithAuthored, { lens: hideB1 });
  const ok = writeProposal(lensView, {
    agentId: 'agent:test',
    blockId: 'b2',
    changeId: 'chg-b2',
    spans: [{ end: 10, kind: 'replace', start: 0, text: 'Updated two' }],
  });
  const b2Node = nodesById(edWithAuthored, 'b2');
  const b3Node = nodesById(edWithAuthored, 'b3');
  const b2Text = b2Node ? textString(edWithAuthored, b2Node.path) : '';
  const b3Text = b3Node ? textString(edWithAuthored, b3Node.path) : '';
  check(
    'write-proposal-identity-and-authored',
    'writeProposal-targets-b2-not-b3-under-hidden-prefix',
    ok && b2Text.includes('Updated two') && b3Text === 'Neighbor three',
    `ok=${ok} b2Text=${JSON.stringify(b2Text)} b3Text=${JSON.stringify(b3Text)}`,
    'Resolve writeProposal target by stable block ID inside the confined transaction'
  );
  edWithAuthored.destroy();

  // 5b. Without AuthoredPlugin, writeProposal must refuse instead of silently writing directly
  const edNoAuthored = createEditor({
    initialValue: [
      { children: [{ text: 'Original' }], id: 'b1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin],
  });
  const wroteDirect = writeProposal(edNoAuthored, {
    agentId: 'agent:test',
    blockId: 'b1',
    changeId: 'chg-direct',
    spans: [{ end: 8, kind: 'replace', start: 0, text: 'Mutated' }],
  });
  check(
    'write-proposal-identity-and-authored',
    'writeProposal-requires-authored-plugin',
    !wroteDirect && textString(edNoAuthored) === 'Original',
    `wroteDirect=${wroteDirect} text=${JSON.stringify(textString(edNoAuthored))}`,
    'Require AuthoredPlugin in writeProposal so proposals never silently write directly'
  );
  edNoAuthored.destroy();

  // 5c. Ancestor locked: true must block writeProposal even without LockPlugin
  const edLockedAncestor = createEditor({
    initialValue: [
      {
        children: [
          {
            children: [{ text: 'Locked nested' }],
            id: 'p-in-bq',
            type: 'paragraph',
          },
        ],
        id: 'bq1',
        locked: true,
        type: 'blockquote',
      },
    ],
    plugins: [ParagraphPlugin, BlockquotePlugin, AuthoredPlugin],
  });
  const wroteLockedAncestor = writeProposal(edLockedAncestor, {
    agentId: 'agent:test',
    blockId: 'p-in-bq',
    changeId: 'chg-locked-ancestor',
    spans: [{ end: 13, kind: 'replace', start: 0, text: 'Mutated' }],
  });
  check(
    'write-proposal-identity-and-authored',
    'writeProposal-blocks-locked-ancestor-without-lock-plugin',
    !wroteLockedAncestor && textString(edLockedAncestor) === 'Locked nested',
    `wroteLockedAncestor=${wroteLockedAncestor} text=${JSON.stringify(textString(edLockedAncestor))}`,
    'Walk ancestor paths for locked: true inside hasNonWritableAt even when LockPlugin is absent'
  );
  edLockedAncestor.destroy();

  // 5d. decideChange legacy suggestion path must map arbitrary nested raw sug.path and enforce locked:true without LockPlugin
  const edLegacyNested = createEditor({
    initialValue: [
      {
        children: [
          { children: [{ text: 'Hidden c0' }], id: 'c0', type: 'paragraph' },
          {
            children: [{ text: 'Locked c1' }],
            id: 'c1',
            locked: true,
            type: 'paragraph',
          },
          { children: [{ text: 'Unlocked c2' }], id: 'c2', type: 'paragraph' },
        ],
        id: 'bq0',
        type: 'blockquote',
      },
    ],
    plugins: [ParagraphPlugin, BlockquotePlugin, AuthoredPlugin],
  });
  edLegacyNested.update((tx) => {
    recordSet(tx, 'suggestions', 'legacy-locked-c1', {
      agentId: 'agent:test',
      createdAt: Date.now(),
      id: 'legacy-locked-c1',
      kind: 'insert',
      offset: 0,
      path: [0, 1, 0],
      text: 'HACKED:',
    });
    recordSet(tx, 'suggestions', 'legacy-open-c2', {
      agentId: 'agent:test',
      createdAt: Date.now(),
      id: 'legacy-open-c2',
      kind: 'insert',
      offset: 0,
      path: [0, 2, 0],
      text: 'OK:',
    });
  });
  const hideNestedC0 = defineLens({
    elements: {
      where: (el) => (el as { id?: string }).id !== 'c0',
    },
  });
  const nestedView = createView(edLegacyNested, { lens: hideNestedC0 });
  const lockedDirectAccepted = decideChange(
    edLegacyNested,
    'legacy-locked-c1',
    'accept'
  );
  const lockedViewAccepted = decideChange(
    nestedView,
    'legacy-locked-c1',
    'accept'
  );
  const openViewAccepted = decideChange(nestedView, 'legacy-open-c2', 'accept');
  check(
    'write-proposal-identity-and-authored',
    'decideChange-maps-nested-legacy-path-and-blocks-locked-without-lock-plugin',
    !lockedDirectAccepted &&
      !lockedViewAccepted &&
      openViewAccepted &&
      textString(edLegacyNested, [0, 1]) === 'Locked c1' &&
      textString(edLegacyNested, [0, 2]) === 'OK:Unlocked c2',
    `lockedDirect=${lockedDirectAccepted} lockedView=${lockedViewAccepted} openView=${openViewAccepted} c1=${JSON.stringify(textString(edLegacyNested, [0, 1]))} c2=${JSON.stringify(textString(edLegacyNested, [0, 2]))}`,
    'Resolve legacy sug.path via parent node key in projected view and gate with hasNonWritableAt before port delegation in decideChange'
  );
  edLegacyNested.destroy();
}

// 6. Inline AI request lens confinement & lock mapping
function runInlineRequestConfinementChecks() {
  const ed = createEditor({
    initialValue: [
      {
        children: [{ text: 'Top secret prefix' }],
        id: 'b1',
        type: 'paragraph',
      },
      {
        children: [{ text: 'Visible paragraph' }],
        id: 'b2',
        type: 'paragraph',
      },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, LockPlugin],
  });
  const hideB1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'b1',
      writable: (block) => (block as { id?: string }).id !== 'b1',
    },
  });
  ed.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 7, path: [1, 0] },
    });
  });

  const commentReq = buildInlineAIRequest(ed, {
    canComment: () => true,
    intent: 'comment',
    lens: hideB1,
    prompt: 'Review',
  });
  const commentBlocks =
    commentReq.ok && commentReq.ctx.intent === 'comment'
      ? (commentReq.ctx.blocks ?? [])
      : [];
  check(
    'inline-request-lens-confinement',
    'comment-blocks-never-pair-hidden-id-with-visible-text',
    commentReq.ok &&
      commentBlocks.length === 1 &&
      commentBlocks[0]?.ref === 'b2' &&
      commentBlocks[0]?.markdown.includes('Visible paragraph') &&
      !commentBlocks.some(
        (b) => b.ref === 'b1' || b.markdown.includes('Top secret')
      ),
    `commentBlocks=${JSON.stringify(commentBlocks)}`,
    'Collect comment block entries from resolveAIVisibleView(editor, lens) instead of raw editor'
  );

  const excerpt = readAISelectionExcerpt(ed, hideB1);
  check(
    'inline-request-lens-confinement',
    'selection-excerpt-does-not-double-wrap-or-leak-hidden',
    excerpt.blockIds.every((id) => id !== 'b1') &&
      !excerpt.markdown.includes('Top secret') &&
      excerpt.markdown.includes('Visible'),
    `excerpt=${JSON.stringify(excerpt)}`,
    'Pass already-confined view without double-wrapping lens in readAISelectionExcerpt'
  );

  const genReq = buildInlineAIRequest(ed, {
    intent: 'generate',
    lens: hideB1,
    prompt: 'Continue',
  });
  const genMd =
    genReq.ok && genReq.ctx.intent === 'generate'
      ? (genReq.ctx.markdown ?? '')
      : '';
  const genSelMd =
    genReq.ok && genReq.ctx.intent === 'generate'
      ? (genReq.ctx.selectionMarkdown ?? '')
      : '';
  check(
    'inline-request-lens-confinement',
    'generate-request-uses-confined-entries',
    genReq.ok &&
      genMd.includes('Visible paragraph') &&
      !genMd.includes('Top secret') &&
      !genSelMd.includes('Top secret'),
    `genMd=${JSON.stringify(genMd)} genSelMd=${JSON.stringify(genSelMd)}`,
    'Collect generate entries from resolveAIVisibleView(editor, lens) instead of raw editor'
  );

  // 6a. serializeAIVisibleMarkdown must resolve raw entries by node key under hidden-prefix lens
  const edVis = createEditor({
    initialValue: [
      { children: [{ text: 'Secret zero' }], id: 'b0', type: 'paragraph' },
      { children: [{ text: 'Visible one' }], id: 'b1', type: 'paragraph' },
      { children: [{ text: 'Visible two' }], id: 'b2', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin],
  });
  const hideB0 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'b0',
      writable: (block) => (block as { id?: string }).id !== 'b0',
    },
  });
  const rawB1 = childrenGet(edVis)[1];
  const visibleMd =
    rawB1 && isElementNode(rawB1)
      ? serializeAIVisibleMarkdown(edVis, [[rawB1, [1]]], hideB0)
      : '';
  check(
    'inline-request-lens-confinement',
    'serializeAIVisibleMarkdown-resolves-entries-by-key-not-raw-path',
    visibleMd.trim() === 'Visible one',
    `visibleMd=${JSON.stringify(visibleMd)}`,
    'Resolve entries in serializeAIVisibleMarkdown via editor.key(node) instead of raw path'
  );
  edVis.destroy();
  ed.destroy();

  // 6b. Locked table cell under hidden-prefix lens must be refused while unlocked sibling passes
  const tableEd = createEditor({
    plugins: [
      ParagraphPlugin,
      TablePlugin,
      TableRowPlugin,
      TableCellPlugin,
      MarkdownPlugin,
      LockPlugin,
    ],
  });
  const tableType = pluginElementType(tableEd, TablePlugin);
  const rowType = pluginElementType(tableEd, TableRowPlugin);
  const cellType = pluginElementType(tableEd, TableCellPlugin);
  tableEd.destroy();
  const realTableEd = createEditor({
    initialValue: [
      { children: [{ text: 'Hidden block' }], id: 'h1', type: 'paragraph' },
      {
        children: [
          {
            children: [
              {
                children: [
                  { children: [{ text: 'Locked cell 1' }], type: 'paragraph' },
                ],
                id: 'c1',
                locked: true,
                type: cellType,
              },
              {
                children: [
                  { children: [{ text: 'Locked cell 2' }], type: 'paragraph' },
                ],
                id: 'c2',
                locked: true,
                type: cellType,
              },
              {
                children: [
                  { children: [{ text: 'Open cell 1' }], type: 'paragraph' },
                ],
                id: 'c3',
                type: cellType,
              },
              {
                children: [
                  { children: [{ text: 'Open cell 2' }], type: 'paragraph' },
                ],
                id: 'c4',
                type: cellType,
              },
            ],
            type: rowType,
          },
        ],
        id: 't1',
        type: tableType,
      },
    ],
    plugins: [
      ParagraphPlugin,
      TablePlugin,
      TableRowPlugin,
      TableCellPlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      LockPlugin,
    ],
  });
  const hideH1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'h1',
      writable: (block) => (block as { id?: string }).id !== 'h1',
    },
  });
  const getCells = (view: typeof realTableEd, indices: readonly number[]) => {
    const tableEntry = nodesById(view, 't1');
    if (!tableEntry || !isElementNode(tableEntry.node)) return [];
    const row = tableEntry.node.children[0];
    if (!row || !isElementNode(row)) return [];
    return indices.flatMap((cellIndex) => {
      const cell = row.children[cellIndex];
      return cell && isElementNode(cell)
        ? [[cell, [...tableEntry.path, 0, cellIndex]] as const]
        : [];
    });
  };
  const lockedTableReq = buildInlineAIRequest(realTableEd, {
    getSelectedTableCells: (view) => getCells(view, [0, 1]),
    intent: 'table',
    lens: hideH1,
    prompt: 'Edit table',
  });
  const openTableReq = buildInlineAIRequest(realTableEd, {
    getSelectedTableCells: (view) => getCells(view, [2, 3]),
    intent: 'table',
    lens: hideH1,
    prompt: 'Edit table',
  });
  check(
    'inline-request-lens-confinement',
    'locked-table-cell-under-hidden-prefix-is-refused',
    !lockedTableReq.ok &&
      openTableReq.ok &&
      openTableReq.ctx.intent === 'table' &&
      openTableReq.ctx.tableCells?.length === 2,
    `lockedTableReq=${JSON.stringify(lockedTableReq)} openTableReq=${JSON.stringify(openTableReq)}`,
    'Check table cell writability with hasNonWritableAt on the confined view using real table element types'
  );
  realTableEd.destroy();
}

// 7. Workspace projection: AuthoredPlugin pending flags & lens record refs
function runWorkspaceProjectionChecks() {
  const ed = createEditor({
    initialValue: [
      {
        children: [{ text: 'Hidden database' }],
        databaseId: 'db-secret',
        id: 'b1',
        type: 'database',
      },
      { children: [{ text: 'Visible prose' }], id: 'b2', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, AuthoredPlugin],
  });

  // Propose a real AuthoredPlugin suggestion on b2
  createView(ed, { authorId: 'human-1' }).update((tx) => {
    authoredPropose(tx, { changeId: 'sug-b2' });
    textInsert(tx, ' edited', { at: { offset: 13, path: [1, 0] } });
  });

  const hideB1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'b1',
      writable: (block) => (block as { id?: string }).id !== 'b1',
    },
  });

  const annotated = annotatePendingAuthoredBlocks(
    ed,
    [
      {
        id: 'b2',
        locked: false,
        markdown: 'Visible prose',
        revision: '1',
        type: 'paragraph',
      },
    ],
    { lens: hideB1 }
  );
  check(
    'workspace-projection-authored-and-lens',
    'annotatePendingAuthoredBlocks-flags-real-authored-suggestions',
    annotated[0]?.hasPendingSuggestion === true,
    `annotated=${JSON.stringify(annotated)}`,
    'Inspect canonical AuthoredPlugin changes/marks in annotatePendingAuthoredBlocks instead of only doc.records.suggestions'
  );

  const dbProvider: AIContextRecordProvider = {
    extract: ({ blockId, node }) => {
      const { databaseId } = node as Readonly<Record<string, unknown>>;
      return typeof databaseId === 'string'
        ? {
            blockId,
            id: databaseId,
            kind: 'database',
          }
        : null;
    },
    kind: 'database',
  };
  const hiddenRefs = readWorkspaceAiRecordRefs(ed, {
    lens: hideB1,
    recordProviders: [dbProvider],
  });
  check(
    'workspace-projection-authored-and-lens',
    'readWorkspaceAiRecordRefs-honors-visibility-lens',
    hiddenRefs.length === 0,
    `hiddenRefs=${JSON.stringify(hiddenRefs)}`,
    'Walk resolveAIVisibleView(editor, options.lens) inside readWorkspaceAiRecordRefs'
  );
  ed.destroy();
}

// 8. AI Block refresh refusal truth, structural diff, identical no-op
async function runAiBlockRefreshChecks() {
  clearAiBlockSourceRecords();
  const ed = createEditor({
    initialValue: [
      {
        children: [{ text: 'Context paragraph' }],
        id: 'ctx-1',
        type: 'paragraph',
      },
      {
        blockId: 'aib-1',
        children: [{ children: [{ text: 'Old summary' }], type: 'paragraph' }],
        contextScope: 'page',
        id: 'aib-1',
        locked: true,
        prompt: 'Summarize page',
        type: 'ai_block',
      },
    ],
    plugins: [
      ParagraphPlugin,
      LinkPlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      LockPlugin,
      BaseAiBlockPlugin,
    ],
  });

  // 8a. Locked AI block veto must return null / refused and write no sourceRecord
  const lockedChangeId = applyAiBlockRefresh(
    ed,
    'aib-1',
    [{ children: [{ text: 'New summary' }], type: 'paragraph' }],
    Date.now(),
    'hash-locked'
  );
  const refreshLocked = await refreshAiBlock(ed, 'aib-1', {
    onRefresh: () => Promise.resolve('New summary'),
    pageId: 'page-locked-test',
  });
  const storedLocked = readAiBlockSourceRecord('page-locked-test', 'aib-1');
  check(
    'ai-block-refresh-truth',
    'locked-ai-block-refresh-refuses-without-persisting-freshness',
    lockedChangeId === null &&
      refreshLocked.status === 'refused' &&
      authoredChanges(ed).items.length === 0 &&
      storedLocked === null,
    `lockedChangeId=${String(lockedChangeId)} refreshLocked=${JSON.stringify(
      refreshLocked
    )} changes=${authoredChanges(ed).items.length} stored=${JSON.stringify(storedLocked)}`,
    'Check updateResult.status === "committed" and verify authoredChange exists in applyAiBlockRefresh'
  );
  ed.destroy();

  // 8b. Formatting-only change preserved + identical body creates no proposal
  const ed2 = createEditor({
    initialValue: [
      {
        blockId: 'aib-2',
        children: [
          { children: [{ text: 'First' }], type: 'paragraph' },
          { children: [{ text: 'Second' }], type: 'paragraph' },
        ],
        contextScope: 'page',
        id: 'aib-2',
        prompt: 'Summarize',
        type: 'ai_block',
      },
    ],
    plugins: [
      ParagraphPlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      BaseAiBlockPlugin,
    ],
  });

  // Identical body must not create a spurious proposal
  const identicalId = applyAiBlockRefresh(ed2, 'aib-2', [
    { children: [{ text: 'First' }], type: 'paragraph' },
    { children: [{ text: 'Second' }], type: 'paragraph' },
  ]);
  check(
    'ai-block-refresh-truth',
    'identical-ai-block-body-skips-proposal',
    identicalId === null && authoredChanges(ed2).items.length === 0,
    `identicalId=${String(identicalId)} changes=${authoredChanges(ed2).items.length}`,
    'Return null without mutating when identical === true in applyAiBlockRefresh'
  );

  // Formatting-only change on First + text change on Second must keep bold on First
  const fmtId = applyAiBlockRefresh(ed2, 'aib-2', [
    { children: [{ bold: true, text: 'First' }], type: 'paragraph' },
    { children: [{ text: 'Second updated' }], type: 'paragraph' },
  ]);
  const aibNode = nodesById(ed2, 'aib-2')?.node;
  const firstHasBold =
    aibNode && isElementNode(aibNode)
      ? aibNode.children.some(
          (child) =>
            isElementNode(child) &&
            child.children.some(
              (leaf) =>
                'bold' in leaf && (leaf as { bold?: boolean }).bold === true
            )
        )
      : false;
  check(
    'ai-block-refresh-truth',
    'formatting-only-change-preserved-in-ai-block-refresh',
    fmtId !== null && firstHasBold,
    `fmtId=${String(fmtId)} children=${JSON.stringify(
      aibNode && isElementNode(aibNode) ? aibNode.children : null
    )}`,
    'Deep-compare block structure (marks, attrs, props) in sameBlockContent'
  );

  // 8c. Refreshing back to baseline while a prior proposal exists must not withdraw or bump version
  const versionBeforeRevert = ed2.state.version;
  const changesBeforeRevert = authoredChanges(ed2).items.length;
  const revertId = applyAiBlockRefresh(ed2, 'aib-2', [
    { children: [{ text: 'First' }], type: 'paragraph' },
    { children: [{ text: 'Second' }], type: 'paragraph' },
  ]);
  check(
    'ai-block-refresh-truth',
    'baseline-identical-refresh-with-prior-proposal-rolls-back-atomically',
    revertId === null &&
      ed2.state.version === versionBeforeRevert &&
      authoredChanges(ed2).items.length === changesBeforeRevert,
    `revertId=${String(revertId)} vBefore=${versionBeforeRevert} vAfter=${ed2.state.version} changes=${authoredChanges(ed2).items.length}`,
    'Roll back the transaction when identical refresh follows authoredWithdraw in applyAiBlockRefresh'
  );
  ed2.destroy();

  // 8d. Per-editor refresh tokens must not supersede another editor on the same pageId/blockId
  const makeAiBlockEd = () =>
    createEditor({
      initialValue: [
        {
          blockId: 'shared-aib',
          children: [{ children: [{ text: 'Old' }], type: 'paragraph' }],
          contextScope: 'page',
          id: 'shared-aib',
          prompt: 'Summarize',
          type: 'ai_block',
        },
      ],
      plugins: [
        ParagraphPlugin,
        MarkdownPlugin,
        AuthoredPlugin,
        BaseAiBlockPlugin,
      ],
    });
  const edA = makeAiBlockEd();
  const edB = makeAiBlockEd();
  let resolveA!: (value: string) => void;
  let resolveB!: (value: string) => void;
  let readyA!: () => void;
  let readyB!: () => void;
  const startedA = new Promise<void>((resolve) => {
    readyA = resolve;
  });
  const startedB = new Promise<void>((resolve) => {
    readyB = resolve;
  });
  const pA = refreshAiBlock(edA, 'shared-aib', {
    onRefresh: () =>
      new Promise<string>((resolve) => {
        resolveA = resolve;
        readyA();
      }),
    pageId: 'shared-page',
  });
  const pB = refreshAiBlock(edB, 'shared-aib', {
    onRefresh: () =>
      new Promise<string>((resolve) => {
        resolveB = resolve;
        readyB();
      }),
    pageId: 'shared-page',
  });
  await Promise.all([startedA, startedB]);
  resolveB('Fresh B');
  resolveA('Fresh A');
  const [resA, resB] = await Promise.all([pA, pB]);
  check(
    'ai-block-refresh-truth',
    'ai-block-refresh-tokens-isolated-per-editor',
    resA.status === 'proposed' && resB.status === 'proposed',
    `resA=${JSON.stringify(resA)} resB=${JSON.stringify(resB)}`,
    'Key refresh tokens per Editor instance in a WeakMap instead of a module-global Map'
  );
  edA.destroy();
  edB.destroy();

  // 8e. Locked ancestor without LockPlugin blocks refresh, and nested outer update preserves prior proposal on identical refresh
  const edNestedAib = createEditor({
    initialValue: [
      {
        children: [
          {
            blockId: 'aib-in-locked-bq',
            children: [
              { children: [{ text: 'Locked body' }], type: 'paragraph' },
            ],
            contextScope: 'page',
            id: 'aib-in-locked-bq',
            prompt: 'Summarize',
            type: 'ai_block',
          },
        ],
        id: 'bq-locked',
        locked: true,
        type: 'blockquote',
      },
      {
        blockId: 'aib-nested',
        children: [{ children: [{ text: 'Base body' }], type: 'paragraph' }],
        contextScope: 'page',
        id: 'aib-nested',
        prompt: 'Summarize',
        type: 'ai_block',
      },
    ],
    plugins: [
      ParagraphPlugin,
      BlockquotePlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      BaseAiBlockPlugin,
    ],
  });
  const lockedAncestorRefresh = applyAiBlockRefresh(
    edNestedAib,
    'aib-in-locked-bq',
    [{ children: [{ text: 'Mutated' }], type: 'paragraph' }]
  );
  const firstRefreshId = applyAiBlockRefresh(edNestedAib, 'aib-nested', [
    { children: [{ text: 'Updated body' }], type: 'paragraph' },
  ]);
  let nestedIdenticalRes: string | null = 'unset';
  let nestedRealRes: string | null = null;
  edNestedAib.update(() => {
    nestedIdenticalRes = applyAiBlockRefresh(edNestedAib, 'aib-nested', [
      { children: [{ text: 'Base body' }], type: 'paragraph' },
    ]);
  });
  const changesAfterNestedIdentical = authoredChanges(edNestedAib).items.length;
  edNestedAib.update(() => {
    nestedRealRes = applyAiBlockRefresh(edNestedAib, 'aib-nested', [
      { children: [{ text: 'Updated body 2' }], type: 'paragraph' },
    ]);
  });
  check(
    'ai-block-refresh-truth',
    'locked-ancestor-blocked-and-nested-refresh-preserves-atomic-result',
    lockedAncestorRefresh === null &&
      firstRefreshId !== null &&
      nestedIdenticalRes === null &&
      changesAfterNestedIdentical === 1 &&
      nestedRealRes !== null &&
      authoredChanges(edNestedAib).items.length === 1,
    `lockedAncestor=${String(lockedAncestorRefresh)} first=${String(firstRefreshId)} nestedIdentical=${String(nestedIdenticalRes)} changesAfterIdentical=${changesAfterNestedIdentical} nestedReal=${String(nestedRealRes)} finalChanges=${authoredChanges(edNestedAib).items.length}`,
    'Check hasNonWritableAt on entry path and compare accepted baseline before withdrawing in nested applyAiBlockRefresh'
  );
  edNestedAib.destroy();
}

// 9. Copilot type-ahead under lens/propose, rollback safety, stop() cleanup
async function runCopilotChecks() {
  // 9a. Hidden prefix + proposing view type-ahead must not dismiss or duplicate
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Hidden' }], id: 'h1', type: 'paragraph' },
      { children: [{ text: 'Start ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, AuthoredPlugin, CopilotPlugin],
  });
  const hideH1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'h1',
      writable: (block) => (block as { id?: string }).id !== 'h1',
    },
  });
  const view = createView(ed, { authorId: 'u1', lens: hideH1 });
  view.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });
  });
  copilotSetBlockSuggestion(view, { text: 'world' });
  view.update((tx) => {
    textInsert(tx, 'wo');
    copilotAccept(tx);
  });
  const p1Node = nodesById(ed, 'p1');
  const p1Text = p1Node ? textString(ed, p1Node.path) : '';
  check(
    'copilot-typeahead-and-rollback',
    'copilot-typeahead-plus-accept-under-lens-no-duplication',
    p1Text === 'Start world',
    `p1Text=${JSON.stringify(p1Text)}`,
    'Match Copilot type-ahead in consistent projected/raw coordinate space and support spliceChildren text inserts'
  );
  ed.destroy();

  // 9b. Throw or can() during InsertText must clear pendingTypeAhead and keep suggestion intact
  const ed2 = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, CopilotPlugin],
  });
  ed2.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });
  });
  copilotSetBlockSuggestion(ed2, { text: 'world' });
  ed2.can((tx) => {
    textInsert(tx, 'wo');
    return true;
  });
  try {
    ed2.update((tx) => {
      textInsert(tx, 'wo');
      throw new Error('force-abort');
    });
  } catch {
    // expected
  }
  copilotAccept(ed2);
  check(
    'copilot-typeahead-and-rollback',
    'copilot-dry-run-and-throw-preserve-full-ghost-text',
    textString(ed2) === 'Hello world',
    `textAfterAccept=${JSON.stringify(textString(ed2))}`,
    'Stage Copilot pendingTypeAhead and consumedNodes per committed transaction and clear on abort'
  );

  // 9c. copilotStop must abort any active ghost lane
  copilotSetBlockSuggestion(ed2, { text: ' again' });
  copilotStop(ed2);
  check(
    'copilot-typeahead-and-rollback',
    'copilotStop-aborts-active-ghost-lane',
    getSpeculativeLane(ed2, 'copilot.suggestion') === null,
    `activeLane=${JSON.stringify(getSpeculativeLane(ed2, 'copilot.suggestion'))}`,
    'Abort active Copilot SpeculativeLane in copilotController.stop()'
  );

  // 9d. Wrong-offset or wrong-paragraph insert before copilotAccept must not strip ghost prefix
  const edWrong = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
      { children: [{ text: 'Other ' }], id: 'p2', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, CopilotPlugin],
  });
  edWrong.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });
  });
  copilotSetBlockSuggestion(edWrong, { text: 'world' });
  edWrong.update((tx) => {
    textInsert(tx, 'wo', { at: { offset: 0, path: [0, 0] } });
    copilotAccept(tx);
  });
  check(
    'copilot-typeahead-and-rollback',
    'wrong-offset-insert-does-not-strip-ghost-prefix',
    textString(edWrong, [0]) === 'woHello world',
    `p1Text=${JSON.stringify(textString(edWrong, [0]))}`,
    'Require step path and offset to match the raw ghost anchor in applyPendingCopilotTypeAheadInTx'
  );
  edWrong.destroy();

  // 9e. Multiple consumed deltas in one transaction must accumulate instead of overwriting
  const edAccum = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, CopilotPlugin],
  });
  edAccum.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });
  });
  copilotSetBlockSuggestion(edAccum, { text: 'world wide ' });
  edAccum.update((tx) => {
    textInsert(tx, 'wo');
    copilotAcceptNextWord(tx);
  });
  const accumSnap = getSpeculativeLane(edAccum, 'copilot.suggestion');
  const accumDeltaText = (
    (
      accumSnap?.meta as
        | { consumedDelta?: ReadonlyArray<{ text?: string }> }
        | undefined
    )?.consumedDelta ?? []
  )
    .map((n) => n.text ?? '')
    .join('');
  check(
    'copilot-typeahead-and-rollback',
    'multi-consume-in-one-tx-accumulates-consumedDelta',
    textString(edAccum, [0]) === 'Hello world' && accumDeltaText === 'world',
    `text=${JSON.stringify(textString(edAccum, [0]))} accumDeltaText=${JSON.stringify(accumDeltaText)}`,
    'Accumulate consumedDelta per TxDraft across multiple lane updates in the same transaction'
  );
  edAccum.destroy();

  // 9f. In-tx block insertion before copilotSetBlockSuggestion must store live in-tx anchor path
  const edInTxMove = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, CopilotPlugin],
  });
  edInTxMove.update((tx) => {
    nodesInsert(
      tx,
      [{ children: [{ text: 'Above' }], id: 'p0', type: 'paragraph' }],
      {
        at: [0],
      }
    );
    selectionSet(tx, {
      anchor: { offset: 6, path: [1, 0] },
      focus: { offset: 6, path: [1, 0] },
    });
    copilotSetBlockSuggestion(tx, { text: 'world' });
  });
  edInTxMove.update((tx) => {
    textInsert(tx, 'wo');
    copilotAccept(tx);
  });
  check(
    'copilot-typeahead-and-rollback',
    'copilot-in-tx-block-move-keeps-live-anchor-path',
    textString(edInTxMove, [1]) === 'Hello world',
    `p1Text=${JSON.stringify(textString(edInTxMove, [1]))}`,
    'Use raw TxDraft handle instead of committed owner in toOwnerPoint during transactions'
  );
  edInTxMove.destroy();

  // 9g. copilotAccept(tx) followed by copilotSetBlockSuggestion(tx) in one tx must keep the new lane
  const edChain = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, CopilotPlugin],
  });
  edChain.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });
  });
  copilotSetBlockSuggestion(edChain, { text: 'world' });
  edChain.update((tx) => {
    copilotAccept(tx);
    copilotSetBlockSuggestion(tx, { text: ' again' });
  });
  check(
    'copilot-typeahead-and-rollback',
    'copilotAccept-then-setBlockSuggestion-in-same-tx-keeps-new-lane',
    textString(edChain, [0]) === 'Hello world' &&
      getSpeculativeLane(edChain, 'copilot.suggestion') !== null,
    `text=${JSON.stringify(textString(edChain, [0]))} lane=${JSON.stringify(getSpeculativeLane(edChain, 'copilot.suggestion'))}`,
    'Stop only the prior stream in onCommit without aborting a newly opened lane'
  );
  edChain.destroy();

  // 9h. Wrong-index spliceChildren must not strip ghost prefix, and finish()-materialized single-token suggestion must survive
  const edSplice = createEditor({
    initialValue: [
      { children: [{ bold: true, text: 'Hi' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, CopilotPlugin],
  });
  edSplice.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 2, path: [0, 0] },
    });
  });
  copilotSetBlockSuggestion(edSplice, { text: 'world' });
  edSplice.update((tx) => {
    nodesInsert(tx, [{ text: 'wo' }], { at: [0, 0] });
    copilotAccept(tx);
  });
  const spliceResultText = textString(edSplice, [0]);
  edSplice.destroy();

  let resolveFinish!: () => void;
  const finishDone = new Promise<void>((resolve) => {
    resolveFinish = resolve;
  });
  const edFinish = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [
      ParagraphPlugin,
      MarkdownPlugin,
      CopilotPlugin.configure({
        initialState: {
          completeOptions: {
            async *complete() {
              await Promise.resolve();
              yield '_';
            },
            onFinish: () => {
              resolveFinish();
            },
          },
          debounceDelay: 0,
          getPrompt: () => 'complete',
        },
      }),
    ],
  });
  edFinish.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 6, path: [0, 0] },
      focus: { offset: 6, path: [0, 0] },
    });
  });
  await copilotTriggerSuggestion(edFinish);
  await finishDone;
  await Promise.resolve();
  const finishLane = getSpeculativeLane(edFinish, 'copilot.suggestion');
  const finishTailText = Array.isArray(finishLane?.hypothesisTail)
    ? (finishLane.hypothesisTail as ReadonlyArray<{ text?: string }>)
        .map((n) => n.text ?? '')
        .join('')
    : '';
  edFinish.destroy();
  check(
    'copilot-typeahead-and-rollback',
    'spliceChildren-index-checked-and-finish-materialized-lane-survives',
    spliceResultText === 'woHiworld' &&
      finishLane !== null &&
      finishTailText === '_',
    `spliceResultText=${JSON.stringify(spliceResultText)} finishTailText=${JSON.stringify(finishTailText)} finishLane=${JSON.stringify(finishLane)}`,
    'Validate spliceChildren index against anchor leaf and record session.lastGoodNodes = finalNodes in onFinish'
  );

  ed2.destroy();
}

// 10. AIPlugin error terminal guard, identical detached apply, WebMCP discovery
function runAIPluginErrorAndApplyChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Base' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [
      ParagraphPlugin,
      MarkdownPlugin,
      HistoryPlugin,
      AuthoredPlugin,
      AIPlugin,
    ],
  });
  ed.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 4, path: [0, 0] },
    });
  });
  aiShow(ed);
  const started = aiStart(ed, { lens: 'allow-all', mode: 'suggestion' });
  const sid = started.status === 'started' ? started.sessionId : undefined;
  aiSet(ed, 'Partial', sid);
  aiSetError(ed, 'Upstream failed');
  aiSet(ed, 'Late chunk after error', sid);
  const afterLateSet = getAIPluginState(ed);
  const lateFinish = aiFinish(ed, sid);
  const lateStop = aiStop(ed, sid);
  check(
    'ai-draft-session-and-error-terminal',
    'late-aiSet-aiFinish-aiStop-after-error-do-not-resume-or-land',
    afterLateSet.status !== 'streaming' &&
      afterLateSet.error === 'Upstream failed' &&
      lateFinish.status !== 'applied' &&
      lateStop.status !== 'applied' &&
      authoredChanges(ed).items.length === 0,
    `afterLateSet=${JSON.stringify({
      error: afterLateSet.error,
      status: afterLateSet.status,
    })} lateFinish=${JSON.stringify(lateFinish)} lateStop=${JSON.stringify(lateStop)} changes=${authoredChanges(ed).items.length}`,
    'Guard aiSet/aiPush/aiFinish/aiStop in AIPlugin when rt.erroredSessionId === rt.activeSessionId'
  );
  ed.destroy();

  // 10b. Identical detached replacement must be key-order independent (no version/id churn)
  const edKeyOrder = createEditor({
    initialValue: [
      { type: 'paragraph', children: [{ text: 'Base' }], id: 'p-stable' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, HistoryPlugin, AIPlugin],
  });
  edKeyOrder.update((tx) => {
    selectionSet(tx, {
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
    });
  });
  const versionBefore = edKeyOrder.state.version;
  const keyOrderSession = createAIDraftSession(edKeyOrder, {
    authorId: 'ai',
    lens: 'allow-all',
    mode: 'detached',
  });
  keyOrderSession.set('Base');
  const applyIdentical = keyOrderSession.apply({ mode: 'replace' });
  keyOrderSession.dispose();
  const blockAfter = childrenGet(edKeyOrder)[0] as { id?: string } | undefined;
  check(
    'ai-draft-session-and-error-terminal',
    'key-order-independent-identical-detached-apply-is-noop',
    applyIdentical.status === 'empty' &&
      edKeyOrder.state.version === versionBefore &&
      blockAfter?.id === 'p-stable',
    `status=${applyIdentical.status} vBefore=${versionBefore} vAfter=${edKeyOrder.state.version} id=${String(blockAfter?.id)}`,
    'Sort object keys in stripIds before JSON equality comparison in aiDraftSessionActions.internal.ts'
  );
  edKeyOrder.destroy();

  // 10c. registerEditorTools from platejs/ai must auto-discover browser document.modelContext
  const edTools = createEditor({
    initialValue: [
      { children: [{ text: 'Tools' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin],
  });
  const registered: string[] = [];
  const prevDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = {
    modelContext: {
      registerTool: (tool: { name: string }) => {
        registered.push(tool.name);
        return () => {};
      },
    },
  };
  const agent = createEditorAgent(edTools, {
    access: 'suggest',
    authorId: 'agent:tools',
    lens: 'allow-all',
  });
  let disposeTools: (() => void) | undefined;
  try {
    disposeTools = registerEditorTools(agent, { allow: () => true });
  } finally {
    disposeTools?.();
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = prevDocument;
    }
    agent.dispose();
    edTools.destroy();
  }
  check(
    'ai-draft-session-and-error-terminal',
    'registerEditorTools-auto-discovers-browser-modelContext',
    registered.length > 0,
    `registered=${JSON.stringify(registered)}`,
    'Keep browser document.modelContext / navigator.modelContext discovery on platejs/ai/react registerEditorTools'
  );
}

const runSafe = async (law: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
  } catch (error) {
    check(
      law,
      `${law}-unhandled-throw`,
      false,
      `threw ${error instanceof Error ? error.message : String(error)}`,
      `Eliminate unhandled throw in ${law}`
    );
  }
};

await runSafe('static-barrel-hygiene', runStaticChecks);
await runSafe('speculative-lane-tx-isolation', runSpeculativeLaneChecks);
await runSafe('branch-commit-base-value', runBranchBaseValueChecks);
await runSafe('denied-root-lens-fail-closed', runDeniedRootLensChecks);
await runSafe('write-proposal-identity-and-authored', runWriteProposalChecks);
await runSafe(
  'inline-request-lens-confinement',
  runInlineRequestConfinementChecks
);
await runSafe(
  'workspace-projection-authored-and-lens',
  runWorkspaceProjectionChecks
);
await runSafe('ai-block-refresh-truth', runAiBlockRefreshChecks);
await runSafe('copilot-typeahead-and-rollback', runCopilotChecks);
await runSafe(
  'ai-draft-session-and-error-terminal',
  runAIPluginErrorAndApplyChecks
);

const totalChecks = [...lawCounts.values()].reduce((a, b) => a + b, 0);
if (violations.length > 0) {
  for (const v of violations) {
    console.error(`[${v.law}] ${v.caseId}: ${v.detail}\n  fix: ${v.fix}`);
  }
  console.error(
    `ai-core-invariants: FAILED (${violations.length}/${totalChecks} checks failed across ${lawCounts.size} laws)`
  );
  process.exit(1);
}

console.log(
  `ai-core-invariants: ok (${totalChecks} checks across ${lawCounts.size} laws)`
);
