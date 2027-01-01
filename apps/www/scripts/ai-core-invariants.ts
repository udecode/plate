import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  blockOf,
  blocksIn,
  BlockquotePlugin,
  BoldPlugin,
  byId,
  createEditor,
  type Editor,
  getPluginStore,
  insertBlocks,
  insertSlice,
  insertText,
  isElementNode,
  LinkPlugin,
  openSpeculativeLane,
  ParagraphPlugin,
  pluginElementType,
  point,
  removeNode,
  select,
  sliceOf,
  span,
  speculativeLanes,
  textOf,
  valueOf,
} from 'platejs';
import {
  applyAiBlockRefresh,
  BaseAiBlockPlugin,
  clearAiBlockSourceRecords,
  createEditorAI,
  readAiBlockSourceRecord,
  readAISelectionExcerpt,
  refreshAiBlock,
  registerEditorTools,
  resolveAIVisibleView,
  serializeAIEditContext,
  serializeAIVisibleMarkdown,
} from 'platejs/ai';
import {
  aiFinish,
  aiOpen,
  AIPlugin,
  aiReject,
  aiSet,
  aiStart,
  CopilotPlugin,
  copilotAccept,
  copilotAcceptNextWord,
  copilotSetBlockSuggestion,
  copilotStop,
  copilotTriggerSuggestion,
} from 'platejs/ai/react';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredPropose,
  projectAuthoredDocument,
} from 'platejs/authored';
import { CommentsPlugin } from 'platejs/comments';
import { DatabasePlugin } from 'platejs/database';
import { HistoryPlugin } from 'platejs/history';
import { defineLens } from 'platejs/labs/lens';
import { LockPlugin } from 'platejs/lock';
import { MarkdownPlugin } from 'platejs/markdown';
import { TableCellPlugin, TablePlugin, TableRowPlugin } from 'platejs/table';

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

const fullTextOf = (editor: Editor) =>
  textOf(editor, span(0, editor.state.doc.size()));

const readRepo = (relPath: string) =>
  readFileSync(path.join(ROOT, relPath), 'utf-8');

const configuredCopilot = () => CopilotPlugin.configure({ lens: 'allow-all' });

// 1. Static barrel & single-owner boundary invariants
function runStaticChecks() {
  const aiIndex = readRepo('packages/platejs/src/ai/index.ts');
  const reactIndex = readRepo('packages/platejs/src/ai/react/index.ts');
  const aiKitCore = readRepo(
    'apps/www/src/registry/components/editor/ai-kit-core.tsx'
  );
  const aiModels = readRepo(
    'apps/www/src/registry/components/editor/ai-models.ts'
  );
  const useWorkspaceAiSessionSrc = readRepo(
    'packages/platejs/src/agent/react/useWorkspaceAiSession.ts'
  );
  const liveBlockStoreSrc = readRepo(
    'apps/www/src/registry/components/editor/live-block-store.ts'
  );

  check(
    'static-barrel-hygiene',
    'no-internal-import-in-ai-index',
    !/from\s+['"][^'"]*\.internal['"]/.test(aiIndex),
    'packages/platejs/src/ai/index.ts imports directly from a .internal module',
    'Move public functions into a public contract module instead of re-exporting from .internal.ts'
  );

  check(
    'static-barrel-hygiene',
    'clean-shape-g-ai-react-index',
    /\bAIPlugin\b/.test(reactIndex) &&
      /\baiOpen\b/.test(reactIndex) &&
      /\baiClose\b/.test(reactIndex) &&
      /\baiStart\b/.test(reactIndex) &&
      /\baiSet\b/.test(reactIndex) &&
      /\baiFinish\b/.test(reactIndex) &&
      /\baiAccept\b/.test(reactIndex) &&
      /\baiReject\b/.test(reactIndex) &&
      /\buseEditorAI\b/.test(reactIndex) &&
      /\buseAICaret\b/.test(reactIndex) &&
      /\buseInlineAI\b/.test(reactIndex) &&
      /\bCopilotPlugin\b/.test(reactIndex) &&
      !/from\s+['"][^'"]*\.internal['"]/.test(reactIndex),
    'packages/platejs/src/ai/react/index.ts drifted from the Shape G React barrel',
    'Keep packages/platejs/src/ai/react/index.ts on the clean Shape G exports'
  );

  check(
    'static-barrel-hygiene',
    'no-copilot-runtime-in-ai-root-index',
    /\bcreateEditorAI\b/.test(aiIndex) &&
      /from\s+['"]\.\/live-block['"]/.test(aiIndex) &&
      !/\bCopilotPlugin\b/.test(aiIndex) &&
      !/\bcopilotAccept\b/.test(aiIndex) &&
      !/\bEditorInkPassageMark\b/.test(aiIndex),
    'packages/platejs/src/ai/index.ts leaks Copilot runtime or dead exports',
    'Keep Copilot exports on platejs/ai/react and keep platejs/ai on Shape G exports'
  );

  check(
    'static-barrel-hygiene',
    'no-showAI-wrapper-in-ai-kit-core',
    !/\bexport\s+const\s+showAI\b|\bconst\s+showAI\s*=/.test(aiKitCore),
    'ai-kit-core.tsx still defines a divergent showAI wrapper that unwraps read-only views',
    'Delete showAI and call aiOpen(editor) directly'
  );

  check(
    'static-barrel-hygiene',
    'no-platejs-ai-import-in-ai-models',
    !aiModels.includes('platejs/ai'),
    'ai-models.ts imports platejs/ai, leaking the AI runtime into Copilot and starter shells',
    'Keep ai-models.ts free of platejs/ai imports and put lens helpers in ai-lens.ts'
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

  const getLane = (editor: Editor, id: string) =>
    speculativeLanes(editor).find((lane) => lane.id === id) ?? null;

  const caretAt = (editor: Editor, p: readonly number[], offset: number) =>
    editor.doc.point(p, offset) ?? point(0);

  // 2a. Open and revise a speculative lane without mutating document version
  const versionBefore = ed.state.version;
  const lane = openSpeculativeLane(ed, {
    at: caretAt(ed, [0, 0], 5),
    id: 'pure-lane-only',
    tail: ' world',
  });
  lane.revise({ tail: ' world!' });
  check(
    'speculative-lane-tx-isolation',
    'pure-lane-tx-preserves-version-and-unchanged',
    ed.state.version === versionBefore &&
      getLane(ed, 'pure-lane-only')?.tail === ' world!',
    `versionBefore=${versionBefore} versionAfter=${ed.state.version} tail=${String(
      getLane(ed, 'pure-lane-only')?.tail
    )}`,
    'Keep speculative lane open/revise outside document version mutations'
  );

  // 2b. editor.can() dry-run must not clobber active lane
  const liveLane = openSpeculativeLane(ed, {
    at: caretAt(ed, [0, 0], 5),
    id: 'dry-run-guard',
    tail: 'v1',
  });
  ed.can((tx) => {
    const pt = tx.state.doc.point([0, 0], 5);
    if (pt) insertText(tx, 'dry', { anchor: pt, focus: pt });
  });
  check(
    'speculative-lane-tx-isolation',
    'dry-run-leaves-active-lane-untouched',
    liveLane.snapshot().tail === 'v1' &&
      getLane(ed, 'dry-run-guard')?.tail === 'v1',
    `tail after can()=${String(liveLane.snapshot().tail)}`,
    'Leave active SpeculativeLane untouched across editor.can() dry-runs'
  );

  // 2c. Promote commits tail into document and closes the lane
  const promoted = liveLane.promote((tx, snap) => {
    insertText(tx, String(snap.tail), snap.at);
  });
  check(
    'speculative-lane-tx-isolation',
    'promote-commits-and-closes-lane',
    promoted.status === 'committed' &&
      liveLane.snapshot().status === 'committed' &&
      getLane(ed, 'dry-run-guard') === null &&
      fullTextOf(ed) === 'Hellov1',
    `status=${promoted.status} lane=${liveLane.snapshot().status} text=${JSON.stringify(fullTextOf(ed))}`,
    'Commit SpeculativeLane.promote() cleanly and close the lane'
  );

  ed.destroy();

  // 2d. AuthoredPlugin proposal and subsequent edits preserve document integrity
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
    userId: 'u1',
  });
  authoredPropose(
    authEd,
    (tx) => {
      const row = byId(tx, 'r1');
      if (row) removeNode(tx, row);
    },
    { id: 'del-row' }
  );
  authEd.update((tx) => {
    const pt = tx.state.doc.point([1, 0], 0);
    if (pt) insertText(tx, '1', { anchor: pt, focus: pt });
  });
  authEd.update((tx) => {
    const pt = tx.state.doc.point([1, 0], 0);
    if (pt) insertText(tx, '2', { anchor: pt, focus: pt });
  });
  const pAfter = byId(authEd, 'p-after');
  const afterText = pAfter ? textOf(authEd, pAfter) : '';
  check(
    'speculative-lane-tx-isolation',
    'refused-authored-promote-keeps-lane-and-next-edit-intact',
    afterText === '21after',
    `afterText=${JSON.stringify(afterText)}`,
    'Keep document edits intact after authored row proposals'
  );
  authEd.destroy();
}

// 3. Optimistic block revisions preserve concurrent human edits
function runConcurrentRevisionChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Block A' }], id: 'a', type: 'paragraph' },
      { children: [{ text: 'Block B' }], id: 'b', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin],
  });
  const ai = createEditorAI(ed, {
    access: 'edit',
    authorId: 'agent:test',
    lens: 'allow-all',
  });
  const snap = ai.read();
  const blockA = snap.ok ? snap.blocks.find((b) => b.id === 'a') : undefined;
  const blockB = snap.ok ? snap.blocks.find((b) => b.id === 'b') : undefined;

  // Concurrent human edit on Block A after AI read
  ed.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 7);
    if (pt) insertText(tx, ' (human)', { anchor: pt, focus: pt });
  });

  const editB = blockB
    ? ai.edit(
        [
          {
            blockId: 'b',
            markdown: 'Block B (ai)',
            mode: 'replace',
            revision: blockB.revision,
          },
        ],
        { delivery: 'direct' }
      )
    : { code: 'not_found' as const, ok: false as const, reason: 'missing b' };
  const staleA = blockA
    ? ai.edit(
        [
          {
            blockId: 'a',
            markdown: 'Block A (stale)',
            mode: 'replace',
            revision: blockA.revision,
          },
        ],
        { delivery: 'direct' }
      )
    : { code: 'not_found' as const, ok: false as const, reason: 'missing a' };

  const blocks = blocksIn(ed, span(0, ed.doc.size()));
  const blockAText = blocks[0] ? textOf(ed, blocks[0].key) : '';
  const blockBText = blocks[1] ? textOf(ed, blocks[1].key) : '';
  check(
    'editor-ai-revision-concurrency',
    'concurrent-edit-on-sibling-preserves-human-edit-and-rejects-stale',
    editB.ok &&
      !staleA.ok &&
      staleA.code === 'stale' &&
      blockAText === 'Block A (human)' &&
      blockBText === 'Block B (ai)',
    `editB=${JSON.stringify(editB)} staleA=${JSON.stringify(staleA)} blockA=${JSON.stringify(blockAText)} blockB=${JSON.stringify(blockBText)}`,
    'Check per-block revisions atomically in createEditorAI().edit()'
  );
  ed.destroy();
}

// 4. Denied-root lens fails closed on read/edit/draft
function runDeniedRootLensChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Secret doc' }], id: 's1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, DatabasePlugin, MarkdownPlugin, AuthoredPlugin],
  });
  const deniedRootLens = defineLens({
    roots: { allow: () => false },
  });
  const ai = createEditorAI(ed, {
    access: 'edit',
    authorId: 'ai',
    lens: deniedRootLens,
  });
  const readRes = ai.read();
  const draftRes = ai.draft({ ids: ['s1'], kind: 'blocks' });
  const editRes = ai.edit(
    [
      {
        blockId: 's1',
        markdown: 'Injected text',
        mode: 'replace',
        revision: 'any',
      },
    ],
    { delivery: 'direct' }
  );
  const docText = fullTextOf(ed);
  check(
    'denied-root-lens-fail-closed',
    'denied-root-blocks-read-edit-and-draft',
    (!readRes.ok || readRes.blocks.length === 0) &&
      !draftRes.ok &&
      !editRes.ok &&
      docText === 'Secret doc',
    `read=${JSON.stringify(readRes)} draft=${JSON.stringify(draftRes)} edit=${JSON.stringify(editRes)} docText=${JSON.stringify(docText)}`,
    'Fail closed in createEditorAI when resolveAIVisibleView is null'
  );
  ed.destroy();
}

// 5. EditorAI identity under hidden prefix, AuthoredPlugin required for suggest, locked ancestor guard
function runEditorAIIdentityAndLockChecks() {
  // 5a. Hidden prefix must not shift b2 target onto b3
  const edWithAuthored = createEditor({
    initialValue: [
      { children: [{ text: 'Hidden one' }], id: 'b1', type: 'paragraph' },
      { children: [{ text: 'Target two' }], id: 'b2', type: 'paragraph' },
      { children: [{ text: 'Neighbor three' }], id: 'b3', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, AuthoredPlugin],
  });
  const hideB1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'b1',
      writable: (block) => (block as { id?: string }).id !== 'b1',
    },
  });
  const ai = createEditorAI(edWithAuthored, {
    access: 'suggest',
    authorId: 'agent:test',
    lens: hideB1,
  });
  const readRes = ai.read();
  const b2Read = readRes.ok
    ? readRes.blocks.find((b) => b.id === 'b2')
    : undefined;
  const editRes = b2Read
    ? ai.edit(
        [
          {
            blockId: 'b2',
            markdown: 'Updated two',
            mode: 'replace',
            revision: b2Read.revision,
          },
        ],
        { delivery: 'suggest' }
      )
    : { code: 'not_found' as const, ok: false as const, reason: 'missing b2' };
  const proposedDoc = projectAuthoredDocument(edWithAuthored, 'accepted');
  const b2Node = proposedDoc.children.find(
    (n) => isElementNode(n) && n.id === 'b2'
  );
  const b3Node = proposedDoc.children.find(
    (n) => isElementNode(n) && n.id === 'b3'
  );
  const nodePlain = (n: unknown): string => {
    if (!n || typeof n !== 'object') return '';
    if ('text' in n && typeof (n as { text?: unknown }).text === 'string') {
      return (n as { text: string }).text;
    }
    if (
      'children' in n &&
      Array.isArray((n as { children?: unknown[] }).children)
    ) {
      return (n as { children: unknown[] }).children.map(nodePlain).join('');
    }
    return '';
  };
  const b2Text = nodePlain(b2Node);
  const b3Text = nodePlain(b3Node);
  check(
    'editor-ai-identity-and-authored',
    'editor-ai-targets-b2-not-b3-under-hidden-prefix',
    editRes.ok && b2Text.includes('Updated two') && b3Text === 'Neighbor three',
    `editRes=${JSON.stringify(editRes)} b2Text=${JSON.stringify(b2Text)} b3Text=${JSON.stringify(b3Text)}`,
    'Resolve block targets by stable block ID under hidden-prefix lenses'
  );
  edWithAuthored.destroy();

  // 5b. Without AuthoredPlugin, suggest-mode edit must refuse instead of writing directly
  const edNoAuthored = createEditor({
    initialValue: [
      { children: [{ text: 'Original' }], id: 'b1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin],
  });
  const aiSuggestOnly = createEditorAI(edNoAuthored, {
    access: 'suggest',
    authorId: 'agent:test',
    lens: 'allow-all',
  });
  const noAuthRead = aiSuggestOnly.read();
  const b1Rev = noAuthRead.ok ? noAuthRead.blocks[0]?.revision : '';
  const wroteDirect = aiSuggestOnly.edit(
    [
      {
        blockId: 'b1',
        markdown: 'Mutated',
        mode: 'replace',
        revision: b1Rev ?? '',
      },
    ],
    { delivery: 'suggest' }
  );
  check(
    'editor-ai-identity-and-authored',
    'suggest-edit-requires-authored-plugin',
    !wroteDirect.ok && fullTextOf(edNoAuthored) === 'Original',
    `wroteDirect=${JSON.stringify(wroteDirect)} text=${JSON.stringify(fullTextOf(edNoAuthored))}`,
    'Require AuthoredPlugin for suggest delivery so proposals never silently write directly'
  );
  edNoAuthored.destroy();

  // 5c. Ancestor locked: true must block AI edits even without LockPlugin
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
    plugins: [
      ParagraphPlugin,
      BlockquotePlugin,
      MarkdownPlugin,
      AuthoredPlugin,
    ],
  });
  const aiLocked = createEditorAI(edLockedAncestor, {
    access: 'edit',
    authorId: 'agent:test',
    lens: 'allow-all',
  });
  const lockedRead = aiLocked.read();
  const bqRev = lockedRead.ok ? lockedRead.blocks[0]?.revision : '';
  const wroteLockedAncestor = aiLocked.edit(
    [
      {
        blockId: 'bq1',
        markdown: 'Mutated',
        mode: 'replace',
        revision: bqRev ?? '',
      },
    ],
    { delivery: 'direct' }
  );
  check(
    'editor-ai-identity-and-authored',
    'locked-block-blocked-without-lock-plugin',
    !wroteLockedAncestor.ok &&
      wroteLockedAncestor.code === 'locked' &&
      fullTextOf(edLockedAncestor) === 'Locked nested',
    `wroteLockedAncestor=${JSON.stringify(wroteLockedAncestor)} text=${JSON.stringify(fullTextOf(edLockedAncestor))}`,
    'Honor locked: true on blocks and ancestors even when LockPlugin is absent'
  );
  edLockedAncestor.destroy();

  // 5d. Nested locked suggestions inside a container block must refuse locked child without LockPlugin while open sibling succeeds
  const edNestedLocked = createEditor({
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
    plugins: [
      ParagraphPlugin,
      BlockquotePlugin,
      MarkdownPlugin,
      AuthoredPlugin,
    ],
  });
  const aiNested = createEditorAI(edNestedLocked, {
    access: 'suggest',
    authorId: 'agent:test',
    lens: 'allow-all',
  });
  const lockedChildDraft = aiNested.draft({ ids: ['c1'], kind: 'blocks' });
  const openChildDraft = aiNested.draft({ ids: ['c2'], kind: 'blocks' });
  const openFinish = openChildDraft.ok
    ? (() => {
        openChildDraft.set('OK:Unlocked c2');
        return openChildDraft.finish({ delivery: 'suggest' });
      })()
    : null;
  const nestedProposed = projectAuthoredDocument(edNestedLocked, 'accepted');
  const nestedJson = JSON.stringify(nestedProposed);
  check(
    'editor-ai-identity-and-authored',
    'nested-locked-suggestion-refused-without-lock-plugin',
    !lockedChildDraft.ok &&
      lockedChildDraft.code === 'locked' &&
      Boolean(openFinish?.ok) &&
      nestedJson.includes('Locked c1') &&
      nestedJson.includes('OK:Unlocked c2'),
    `lockedChildDraft=${JSON.stringify(lockedChildDraft)} openFinish=${JSON.stringify(openFinish)}`,
    'Enforce locked: true on nested child blocks inside createEditorAI even when LockPlugin is absent'
  );
  edNestedLocked.destroy();
}

// 6. Inline AI context lens confinement & lock mapping
async function runInlineRequestConfinementChecks() {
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
    const anchor = tx.state.doc.point([1, 0], 0);
    const focus = tx.state.doc.point([1, 0], 7);
    if (anchor && focus) select(tx, { anchor, focus });
  });

  const visibleView = resolveAIVisibleView(ed, hideB1);
  const visibleIds = (visibleView?.children ?? []).flatMap((n) =>
    isElementNode(n) && typeof n.id === 'string' ? [n.id] : []
  );
  check(
    'inline-request-lens-confinement',
    'visible-view-never-includes-hidden-block',
    visibleView !== null &&
      visibleIds.length === 1 &&
      visibleIds[0] === 'b2' &&
      !JSON.stringify(visibleView).includes('Top secret'),
    `visibleIds=${JSON.stringify(visibleIds)}`,
    'Confine resolveAIVisibleView to lens-visible blocks'
  );

  const excerpt = readAISelectionExcerpt(ed, hideB1);
  check(
    'inline-request-lens-confinement',
    'selection-excerpt-does-not-leak-hidden',
    excerpt.blockIds.every((id) => id !== 'b1') &&
      !excerpt.markdown.includes('Top secret') &&
      excerpt.markdown.includes('Visible'),
    `excerpt=${JSON.stringify(excerpt)}`,
    'Keep readAISelectionExcerpt strictly confined to lens-visible blocks'
  );

  const editCtx = serializeAIEditContext(ed, { lens: hideB1 });
  check(
    'inline-request-lens-confinement',
    'serializeAIEditContext-uses-confined-blocks',
    editCtx.target !== null &&
      editCtx.markdown.includes('Visible') &&
      !editCtx.markdown.includes('Top secret'),
    `editCtx=${JSON.stringify(editCtx)}`,
    'Serialize inline edit context strictly from the lens-confined view'
  );

  // 6a. serializeAIVisibleMarkdown resolves block IDs under hidden-prefix lens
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
  const visibleMd = serializeAIVisibleMarkdown(edVis, ['b1'], hideB0);
  const hiddenMd = serializeAIVisibleMarkdown(edVis, ['b0'], hideB0);
  check(
    'inline-request-lens-confinement',
    'serializeAIVisibleMarkdown-resolves-block-ids-and-drops-hidden',
    visibleMd.trim() === 'Visible one' && hiddenMd.trim() === '',
    `visibleMd=${JSON.stringify(visibleMd)} hiddenMd=${JSON.stringify(hiddenMd)}`,
    'Resolve block IDs against the lens-confined view in serializeAIVisibleMarkdown'
  );
  edVis.destroy();
  ed.destroy();

  // 6a2. Comment block pairing under hidden-prefix lens must never pair hidden id with visible text
  const edComment = createEditor({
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
    plugins: [
      ParagraphPlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      CommentsPlugin,
      LockPlugin,
    ],
  });
  const commentAi = createEditorAI(edComment, {
    access: 'suggest',
    authorId: 'ai',
    lens: hideB1,
  });
  const commentRead = commentAi.read();
  const commentHidden = await commentAi.run('editor_comment', {
    blockId: 'b1',
    body: 'Hidden target',
  });
  const commentVisible = await commentAi.run('editor_comment', {
    blockId: 'b2',
    body: 'Review visible',
  });
  const listedComments = await commentAi.run('editor_list_comments', {});
  const listedJson = JSON.stringify(listedComments);
  check(
    'inline-request-lens-confinement',
    'comment-blocks-never-pair-hidden-id-with-visible-text',
    commentRead.ok &&
      commentRead.blocks.length === 1 &&
      commentRead.blocks[0]?.id === 'b2' &&
      commentRead.blocks[0]?.markdown.includes('Visible paragraph') &&
      !commentRead.blocks.some(
        (b) => b.id === 'b1' || b.markdown.includes('Top secret')
      ) &&
      !commentHidden.ok &&
      commentHidden.code === 'not_found' &&
      commentVisible.ok &&
      listedComments.ok &&
      listedJson.includes('Review visible') &&
      !listedJson.includes('Top secret'),
    `read=${JSON.stringify(commentRead)} hidden=${JSON.stringify(commentHidden)} visible=${JSON.stringify(commentVisible)}`,
    'Keep comment block reads and editor_comment targets strictly confined to lens-visible blocks'
  );
  edComment.destroy();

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
  const tableAi = createEditorAI(realTableEd, {
    access: 'edit',
    authorId: 'ai',
    lens: hideH1,
  });
  const lockedCellsDraft = tableAi.draft({ ids: ['c1', 'c2'], kind: 'cells' });
  const openCellsDraft = tableAi.draft({ ids: ['c3', 'c4'], kind: 'cells' });
  if (openCellsDraft.ok) openCellsDraft.discard();
  check(
    'inline-request-lens-confinement',
    'locked-table-cell-under-hidden-prefix-is-refused',
    !lockedCellsDraft.ok &&
      lockedCellsDraft.code === 'locked' &&
      openCellsDraft.ok,
    `lockedCellsDraft=${JSON.stringify(lockedCellsDraft)} openCellsDraft=${JSON.stringify(openCellsDraft.ok)}`,
    'Refuse locked table cells in createEditorAI().draft({ kind: "cells" }) under a hidden-prefix lens while unlocked cells pass'
  );
  realTableEd.destroy();
}

// 7. Workspace projection: AuthoredPlugin pending flags & lens confinement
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
    plugins: [ParagraphPlugin, DatabasePlugin, MarkdownPlugin, AuthoredPlugin],
  });

  authoredPropose(
    ed,
    (tx) => {
      const pt = tx.state.doc.point([1, 0], 13);
      if (pt) insertText(tx, ' edited', { anchor: pt, focus: pt });
    },
    { id: 'sug-b2' }
  );

  const hideB1 = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'b1',
      writable: (block) => (block as { id?: string }).id !== 'b1',
    },
  });

  const ai = createEditorAI(ed, {
    access: 'suggest',
    authorId: 'agent:workspace',
    lens: hideB1,
  });
  const read = ai.read({ suggestions: 'all' });
  const b2 = read.ok ? read.blocks.find((b) => b.id === 'b2') : undefined;
  check(
    'workspace-projection-authored-and-lens',
    'editor-ai-read-flags-real-authored-suggestions-and-hides-b1',
    read.ok &&
      read.blocks.length === 1 &&
      b2?.id === 'b2' &&
      (b2.suggestions?.length ?? 0) > 0 &&
      !read.blocks.some((b) => b.id === 'b1'),
    `read=${JSON.stringify(read)}`,
    'Surface pending AuthoredPlugin suggestions on AIBlock.suggestions while honoring visibility lens'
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

  // 8a. Locked AI block veto must refuse and write no sourceRecord
  const lockedRes = applyAiBlockRefresh(
    ed,
    'aib-1',
    [{ children: [{ text: 'New summary' }], type: 'paragraph' }],
    { lens: 'allow-all', refreshedAt: Date.now(), sourceHash: 'hash-locked' }
  );
  const refreshLocked = await refreshAiBlock(ed, 'aib-1', {
    lens: 'allow-all',
    onRefresh: () => Promise.resolve('New summary'),
    pageId: 'page-locked-test',
  });
  const storedLocked = readAiBlockSourceRecord('page-locked-test', 'aib-1');
  check(
    'ai-block-refresh-truth',
    'locked-ai-block-refresh-refuses-without-persisting-freshness',
    !lockedRes.ok &&
      lockedRes.code === 'locked' &&
      refreshLocked.status === 'refused' &&
      authoredChanges(ed).length === 0 &&
      storedLocked === null,
    `lockedRes=${JSON.stringify(lockedRes)} refreshLocked=${JSON.stringify(
      refreshLocked
    )} changes=${authoredChanges(ed).length} stored=${JSON.stringify(storedLocked)}`,
    'Refuse locked AI block refreshes without creating proposals or persisting freshness records'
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
      BoldPlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      BaseAiBlockPlugin,
    ],
  });

  // Identical body must not create a spurious proposal
  const identicalRes = applyAiBlockRefresh(
    ed2,
    'aib-2',
    [
      { children: [{ text: 'First' }], type: 'paragraph' },
      { children: [{ text: 'Second' }], type: 'paragraph' },
    ],
    { lens: 'allow-all' }
  );
  check(
    'ai-block-refresh-truth',
    'identical-ai-block-body-skips-proposal',
    !identicalRes.ok &&
      identicalRes.code === 'unchanged' &&
      authoredChanges(ed2).length === 0,
    `identicalRes=${JSON.stringify(identicalRes)} changes=${authoredChanges(ed2).length}`,
    'Return unchanged refusal without mutating when applyAiBlockRefresh sees identical content'
  );

  // Formatting-only change on First + text change on Second must keep bold on First
  const fmtRes = applyAiBlockRefresh(
    ed2,
    'aib-2',
    [
      { children: [{ bold: true, text: 'First' }], type: 'paragraph' },
      { children: [{ text: 'Second updated' }], type: 'paragraph' },
    ],
    { lens: 'allow-all' }
  );
  const proposedAib = projectAuthoredDocument(ed2, 'accepted').children.find(
    (n) => isElementNode(n) && n.id === 'aib-2'
  );
  const firstHasBold =
    proposedAib && isElementNode(proposedAib)
      ? proposedAib.children.some(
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
    fmtRes.ok && firstHasBold,
    `fmtRes=${JSON.stringify(fmtRes)} children=${JSON.stringify(
      proposedAib && isElementNode(proposedAib) ? proposedAib.children : null
    )}`,
    'Preserve mark-only changes inside applyAiBlockRefresh'
  );

  // 8c. Refreshing back to baseline while a prior proposal exists must not withdraw or bump version
  const versionBeforeRevert = ed2.state.version;
  const changesBeforeRevert = authoredChanges(ed2).length;
  const revertRes = applyAiBlockRefresh(
    ed2,
    'aib-2',
    [
      { children: [{ text: 'First' }], type: 'paragraph' },
      { children: [{ text: 'Second' }], type: 'paragraph' },
    ],
    { lens: 'allow-all' }
  );
  check(
    'ai-block-refresh-truth',
    'baseline-identical-refresh-with-prior-proposal-rolls-back-atomically',
    !revertRes.ok &&
      revertRes.code === 'unchanged' &&
      ed2.state.version === versionBeforeRevert &&
      authoredChanges(ed2).length === changesBeforeRevert,
    `revertRes=${JSON.stringify(revertRes)} vBefore=${versionBeforeRevert} vAfter=${ed2.state.version} changes=${authoredChanges(ed2).length}`,
    'Detect baseline-identical refresh before withdrawing prior proposal in applyAiBlockRefresh'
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
    lens: 'allow-all',
    onRefresh: () =>
      new Promise<string>((resolve) => {
        resolveA = resolve;
        readyA();
      }),
    pageId: 'shared-page',
  });
  const pB = refreshAiBlock(edB, 'shared-aib', {
    lens: 'allow-all',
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
    [{ children: [{ text: 'Mutated' }], type: 'paragraph' }],
    { lens: 'allow-all' }
  );
  const firstRefresh = applyAiBlockRefresh(
    edNestedAib,
    'aib-nested',
    [{ children: [{ text: 'Updated body' }], type: 'paragraph' }],
    { lens: 'allow-all' }
  );
  let nestedIdenticalOk = true;
  let nestedRealOk = false;
  edNestedAib.update(() => {
    nestedIdenticalOk = applyAiBlockRefresh(
      edNestedAib,
      'aib-nested',
      [{ children: [{ text: 'Base body' }], type: 'paragraph' }],
      { lens: 'allow-all' }
    ).ok;
  });
  const changesAfterNestedIdentical = authoredChanges(edNestedAib).length;
  edNestedAib.update(() => {
    nestedRealOk = applyAiBlockRefresh(
      edNestedAib,
      'aib-nested',
      [{ children: [{ text: 'Updated body 2' }], type: 'paragraph' }],
      { lens: 'allow-all' }
    ).ok;
  });
  check(
    'ai-block-refresh-truth',
    'locked-ancestor-blocked-and-nested-refresh-preserves-atomic-result',
    !lockedAncestorRefresh.ok &&
      firstRefresh.ok &&
      !nestedIdenticalOk &&
      changesAfterNestedIdentical === 1 &&
      nestedRealOk &&
      authoredChanges(edNestedAib).length === 1,
    `lockedAncestor=${JSON.stringify(lockedAncestorRefresh)} first=${JSON.stringify(firstRefresh)} nestedIdenticalOk=${nestedIdenticalOk} changesAfterIdentical=${changesAfterNestedIdentical} nestedRealOk=${nestedRealOk} finalChanges=${authoredChanges(edNestedAib).length}`,
    'Block locked ancestors and keep identical nested refreshes atomic in applyAiBlockRefresh'
  );
  edNestedAib.destroy();
}

// 9. Copilot type-ahead under lens/propose, rollback safety, stop() cleanup
async function runCopilotChecks() {
  const ed = createEditor({
    initialValue: [
      { children: [{ text: 'Hidden' }], id: 'h1', type: 'paragraph' },
      { children: [{ text: 'Start ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [
      ParagraphPlugin,
      MarkdownPlugin,
      AuthoredPlugin,
      configuredCopilot(),
    ],
  });
  const readBlock0 = (editor: Editor, idx = 0) => {
    const at = editor.doc.point([idx, 0], 0);
    const b = at && blockOf(editor, at);
    return b ? textOf(editor, b.key) : '';
  };
  const copilotSuggestionText = (editor: Editor): string | null =>
    getPluginStore(editor, CopilotPlugin).get('suggestionText');

  ed.update((tx) => {
    const pt = tx.state.doc.point([1, 0], 6);
    if (pt) select(tx, pt);
  });
  copilotSetBlockSuggestion(ed, { text: 'world' });
  ed.update((tx) => {
    insertText(tx, 'wo');
    copilotAccept(tx);
  });
  const p1Node = byId(ed, 'p1');
  const p1Text = p1Node ? textOf(ed, p1Node) : '';
  check(
    'copilot-typeahead-and-rollback',
    'copilot-typeahead-plus-accept-under-lens-no-duplication',
    p1Text === 'Start world',
    `p1Text=${JSON.stringify(p1Text)}`,
    'Match Copilot type-ahead cleanly without duplicating typed prefix'
  );
  ed.destroy();

  // 9b. Throw or can() during InsertText must clear pendingTypeAhead and keep suggestion intact
  const ed2 = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, configuredCopilot()],
  });
  ed2.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 6);
    if (pt) select(tx, pt);
  });
  copilotSetBlockSuggestion(ed2, { text: 'world' });
  ed2.can((tx) => {
    insertText(tx, 'wo');
  });
  try {
    ed2.update((tx) => {
      insertText(tx, 'wo');
      throw new Error('force-abort');
    });
  } catch {
    // expected
  }
  copilotAccept(ed2);
  check(
    'copilot-typeahead-and-rollback',
    'copilot-dry-run-and-throw-preserve-full-ghost-text',
    fullTextOf(ed2) === 'Hello world',
    `textAfterAccept=${JSON.stringify(fullTextOf(ed2))}`,
    'Keep Copilot ghost text intact across editor.can() and aborted transactions'
  );

  // 9c. copilotStop must clear any active ghost suggestion
  copilotSetBlockSuggestion(ed2, { text: ' again' });
  copilotStop(ed2);
  check(
    'copilot-typeahead-and-rollback',
    'copilotStop-clears-active-ghost-suggestion',
    copilotSuggestionText(ed2) === null,
    `suggestionText=${JSON.stringify(copilotSuggestionText(ed2))}`,
    'Clear active Copilot ghost suggestion in copilotStop()'
  );

  // 9d. Wrong-offset insert invalidates ghost instead of stripping or accepting at stale offset
  const edWrong = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
      { children: [{ text: 'Other ' }], id: 'p2', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, configuredCopilot()],
  });
  edWrong.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 6);
    if (pt) select(tx, pt);
  });
  copilotSetBlockSuggestion(edWrong, { text: 'world' });
  edWrong.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 0);
    if (pt) insertText(tx, 'wo', { anchor: pt, focus: pt });
    copilotAccept(tx);
  });
  check(
    'copilot-typeahead-and-rollback',
    'wrong-offset-insert-invalidates-ghost-cleanly',
    readBlock0(edWrong, 0) === 'woHello ' &&
      copilotSuggestionText(edWrong) === null,
    `p1Text=${JSON.stringify(readBlock0(edWrong, 0))} ghost=${JSON.stringify(copilotSuggestionText(edWrong))}`,
    'Reject ghost suggestion when typing occurs away from the ghost anchor'
  );
  edWrong.destroy();

  // 9e. Multiple consumed deltas in one transaction must advance ghost text accurately
  const edAccum = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, configuredCopilot()],
  });
  edAccum.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 6);
    if (pt) select(tx, pt);
  });
  copilotSetBlockSuggestion(edAccum, { text: 'world wide ' });
  edAccum.update((tx) => {
    insertText(tx, 'wo');
    copilotAcceptNextWord(tx);
  });
  check(
    'copilot-typeahead-and-rollback',
    'multi-consume-in-one-tx-advances-word-cleanly',
    readBlock0(edAccum, 0) === 'Hello world',
    `text=${JSON.stringify(readBlock0(edAccum, 0))}`,
    'Consume type-ahead + copilotAcceptNextWord cleanly in one transaction'
  );
  edAccum.destroy();

  // 9f. In-tx block insertion before copilotSetBlockSuggestion must store live in-tx anchor
  const edInTxMove = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, configuredCopilot()],
  });
  edInTxMove.update((tx) => {
    insertBlocks(
      tx,
      [{ children: [{ text: 'Above' }], id: 'p0', type: 'paragraph' }],
      point(0)
    );
    const pt = tx.state.doc.point([1, 0], 6);
    if (pt) select(tx, pt);
    copilotSetBlockSuggestion(tx, { text: 'world' });
  });
  edInTxMove.update((tx) => {
    insertText(tx, 'wo');
    copilotAccept(tx);
  });
  check(
    'copilot-typeahead-and-rollback',
    'copilot-in-tx-block-move-keeps-live-anchor-path',
    readBlock0(edInTxMove, 1) === 'Hello world',
    `p1Text=${JSON.stringify(readBlock0(edInTxMove, 1))}`,
    'Track live anchor position across in-tx block insertions'
  );
  edInTxMove.destroy();

  // 9g. copilotAccept(tx) followed by copilotSetBlockSuggestion keeps the new suggestion
  const edChain = createEditor({
    initialValue: [
      { children: [{ text: 'Hello ' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, configuredCopilot()],
  });
  edChain.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 6);
    if (pt) select(tx, pt);
  });
  copilotSetBlockSuggestion(edChain, { text: 'world' });
  edChain.update((tx) => {
    copilotAccept(tx);
  });
  copilotSetBlockSuggestion(edChain, { text: ' again' });
  check(
    'copilot-typeahead-and-rollback',
    'copilotAccept-then-setBlockSuggestion-keeps-new-suggestion',
    readBlock0(edChain, 0) === 'Hello world' &&
      copilotSuggestionText(edChain) === ' again',
    `text=${JSON.stringify(readBlock0(edChain, 0))} ghost=${JSON.stringify(copilotSuggestionText(edChain))}`,
    'Keep newly set Copilot suggestion after accepting prior suggestion'
  );
  edChain.destroy();

  // 9h. Wrong-index slice insert invalidates ghost cleanly, and single-token streamed suggestion survives
  const edSplice = createEditor({
    initialValue: [
      { children: [{ bold: true, text: 'Hi' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, BoldPlugin, MarkdownPlugin, configuredCopilot()],
  });
  edSplice.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 2);
    if (pt) select(tx, pt);
  });
  copilotSetBlockSuggestion(edSplice, { text: 'world' });
  edSplice.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 0);
    if (pt) {
      insertSlice(tx, sliceOf([{ text: 'wo' }]), { anchor: pt, focus: pt });
    }
    copilotAccept(tx);
  });
  const spliceResultText = readBlock0(edSplice, 0);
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
        completeOptions: {
          async *complete() {
            await Promise.resolve();
            yield '!';
          },
          onFinish: () => {
            resolveFinish();
          },
        },
        debounceDelay: 0,
        getPrompt: () => 'complete',
        lens: 'allow-all',
      }),
    ],
  });
  edFinish.update((tx) => {
    const pt = tx.state.doc.point([0, 0], 6);
    if (pt) select(tx, pt);
  });
  await copilotTriggerSuggestion(edFinish);
  await finishDone;
  await Promise.resolve();
  const finishTailText = copilotSuggestionText(edFinish) ?? '';
  edFinish.destroy();
  check(
    'copilot-typeahead-and-rollback',
    'wrong-index-slice-invalidates-ghost-and-single-token-stream-survives',
    spliceResultText === 'woHi' && finishTailText === '!',
    `spliceResultText=${JSON.stringify(spliceResultText)} finishTailText=${JSON.stringify(finishTailText)}`,
    'Validate insert position against anchor and preserve final single-token completion'
  );

  ed2.destroy();
}

// 10. AIPlugin terminal guard, identical detached draft no-op, WebMCP registration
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
      AIPlugin.configure({
        access: 'edit',
        authorId: 'ai',
        lens: 'allow-all',
      }),
    ],
  });
  ed.update((tx) => {
    const anchor = tx.state.doc.point([0, 0], 0);
    const focus = tx.state.doc.point([0, 0], 4);
    if (anchor && focus) select(tx, { anchor, focus });
  });
  aiOpen(ed);
  const started = aiStart(ed, {
    delivery: 'suggest',
    target: { ids: ['p1'], kind: 'blocks' },
  });
  aiSet(ed, 'Partial');
  const rejected = aiReject(ed);
  aiSet(ed, 'Late chunk after reject');
  const lateFinish = aiFinish(ed);
  check(
    'ai-draft-session-and-error-terminal',
    'late-aiSet-and-aiFinish-after-reject-do-not-resume-or-land',
    started.ok &&
      rejected.ok &&
      !lateFinish.ok &&
      authoredChanges(ed).length === 0,
    `started=${JSON.stringify(started)} rejected=${JSON.stringify(rejected)} lateFinish=${JSON.stringify(lateFinish)} changes=${authoredChanges(ed).length}`,
    'Ensure aiReject tears down active draft session so late aiSet/aiFinish cannot land'
  );
  ed.destroy();

  // 10b. Identical detached replacement must be a no-op (no version/id churn)
  const edKeyOrder = createEditor({
    initialValue: [
      { type: 'paragraph', children: [{ text: 'Base' }], id: 'p-stable' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin, HistoryPlugin],
  });
  const versionBefore = edKeyOrder.state.version;
  const ai = createEditorAI(edKeyOrder, {
    access: 'edit',
    authorId: 'ai',
    lens: 'allow-all',
  });
  const draft = ai.draft({ ids: ['p-stable'], kind: 'blocks' });
  const finishIdentical = draft.ok
    ? (() => {
        draft.set('Base', true);
        const res = draft.finish({ delivery: 'direct', place: 'replace' });
        draft.discard();
        return res;
      })()
    : draft;
  const blockAfter = valueOf(edKeyOrder).children[0] as
    | { id?: string }
    | undefined;
  check(
    'ai-draft-session-and-error-terminal',
    'key-order-independent-identical-detached-apply-is-noop',
    ((finishIdentical.ok && finishIdentical.blocks.length === 0) ||
      (!finishIdentical.ok && finishIdentical.code === 'unchanged')) &&
      fullTextOf(edKeyOrder) === 'Base' &&
      blockAfter?.id === 'p-stable',
    `finishIdentical=${JSON.stringify(finishIdentical)} vBefore=${versionBefore} vAfter=${edKeyOrder.state.version} id=${String(blockAfter?.id)}`,
    'Preserve block id and avoid spurious edits when detached replacement equals baseline'
  );
  edKeyOrder.destroy();

  // 10c. registerEditorTools from platejs/ai registers allowed tools onto toolManager and cleans up
  const edTools = createEditor({
    initialValue: [
      { children: [{ text: 'Tools' }], id: 'p1', type: 'paragraph' },
    ],
    plugins: [ParagraphPlugin, MarkdownPlugin],
  });
  const registered: Array<{ name: string; signal: AbortSignal }> = [];
  const toolManager = {
    registerTool: (tool: { name: string; signal: AbortSignal }) => {
      registered.push({ name: tool.name, signal: tool.signal });
    },
  };
  const aiTools = createEditorAI(edTools, {
    access: 'suggest',
    authorId: 'agent:tools',
    lens: 'allow-all',
  });
  const disposeTools = registerEditorTools(aiTools, {
    allow: (call) => call.name === 'editor_read',
    toolManager,
  });
  const allLiveBeforeDispose =
    registered.length > 0 && registered.every((t) => !t.signal.aborted);
  disposeTools();
  const allAbortedAfterDispose = registered.every((t) => t.signal.aborted);
  edTools.destroy();
  check(
    'ai-draft-session-and-error-terminal',
    'registerEditorTools-registers-and-disposes-via-toolManager',
    allLiveBeforeDispose && allAbortedAfterDispose,
    `registered=${JSON.stringify(registered.map((t) => ({ aborted: t.signal.aborted, name: t.name })))}`,
    'Register editor tools onto explicit toolManager and abort their signals on dispose'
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
await runSafe('editor-ai-revision-concurrency', runConcurrentRevisionChecks);
await runSafe('denied-root-lens-fail-closed', runDeniedRootLensChecks);
await runSafe(
  'editor-ai-identity-and-authored',
  runEditorAIIdentityAndLockChecks
);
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
