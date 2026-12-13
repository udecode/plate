/**
 * Zero-baseline formal invariant checker for `plitejs/workspace` `MultiBuffer`
 * live excerpts (`#16 multibuffer-live-excerpts`) and persistent `SumTree`.
 *
 * Run:
 *   pnpm check:multibuffer-invariants
 *   pnpm check:multibuffer-invariants --light
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  createEditor,
  defineLens,
  type EditorDocumentValue,
  editorCommands,
  SelectionApi,
} from '../src';
import { authored } from '../src/authored';
import { fractionalKeyBetween } from '../src/core/fractional-index';
import { getHistoryTargetShortcutBridge } from '../src/core/history-bridge';
import { getEditorHistoryCoordinator } from '../src/core/history-coordinator';
import { history } from '../src/history';
import { SumTree, type SumTreeSummaryMonoid } from '../src/layout/sum-tree';
import { createWorkspace, type DocId, parseDocId } from '../src/workspace';
import {
  createWorkspaceBranch,
  createWorkspaceUndoManager,
} from '../src/workspace/history';
import {
  createMultiBuffer,
  type MultiBufferEditRefusal,
} from '../src/workspace/multibuffer';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_205;

const mustDocId = (raw: string): DocId => {
  const id = parseDocId(raw);

  assert.ok(id !== null, `Expected valid DocId for "${raw}"`);

  return id;
};

const mustEditor = (ws: ReturnType<typeof createWorkspace>, docId: DocId) => {
  const ed = ws.doc(docId).editor();

  assert.ok(ed !== null, `Expected ready editor for "${docId}"`);

  return ed;
};

const makeBlocksDoc = (
  blocks: ReadonlyArray<Readonly<{ id: string; text: string; type?: string }>>
): EditorDocumentValue => ({
  children: blocks.map((b) => ({
    children: [{ text: b.text }],
    id: b.id,
    type: b.type ?? 'p',
  })),
});

const textsOf = (doc: EditorDocumentValue, root?: string): string[] => {
  const children = root ? (doc.roots?.[root] ?? []) : doc.children;

  return children.map((block) =>
    block.children.map((leaf) => ('text' in leaf ? leaf.text : '')).join('')
  );
};

const idsOf = (doc: EditorDocumentValue): string[] =>
  doc.children.map((block) => {
    const { id } = block as { id?: unknown };

    return typeof id === 'string' ? id : '';
  });

const makeTestWorkspace = (opts?: Readonly<{ withAuthored?: boolean }>) => {
  const plugins = opts?.withAuthored
    ? [authored({ authorId: 'host-author' })]
    : [];

  return createWorkspace({
    createEditor: ({ docId, initialValue }) =>
      createEditor({
        id: docId,
        initialValue: initialValue ?? makeBlocksDoc([{ id: 'b0', text: '' }]),
        plugins,
      }),
  });
};

const reached = new Set<string>();
const markReached = (label: string): void => {
  reached.add(label);
};

// Law 1: Persistent SumTree B-tree + monoid homomorphism + seek oracle

type TestSumItem = Readonly<{ blocks: number; id: string }>;
type TestSummary = Readonly<{ blocks: number; count: number }>;

const TEST_MONOID: SumTreeSummaryMonoid<TestSumItem, TestSummary> = {
  combine: (l, r) => ({
    blocks: l.blocks + r.blocks,
    count: l.count + r.count,
  }),
  empty: { blocks: 0, count: 0 },
  summarize: (item) => ({ blocks: item.blocks, count: 1 }),
};

const summaryEq = (a: TestSummary, b: TestSummary): boolean =>
  a.blocks === b.blocks && a.count === b.count;

const runSumTreeDifferential = (): void => {
  type Op =
    | { blocks: number; index: number; kind: 'insert' }
    | { blocks: number; index: number; kind: 'update' }
    | { index: number; kind: 'remove' };

  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      blocks: fc.integer({ max: 5, min: 0 }),
      index: fc.integer({ max: 200, min: 0 }),
      kind: fc.constant('insert' as const),
    }),
    fc.record({
      blocks: fc.integer({ max: 5, min: 0 }),
      index: fc.integer({ max: 200, min: 0 }),
      kind: fc.constant('update' as const),
    }),
    fc.record({
      index: fc.integer({ max: 200, min: 0 }),
      kind: fc.constant('remove' as const),
    })
  );

  let nextId = 0;

  fc.assert(
    fc.property(
      fc.array(opArb, { maxLength: isLight ? 40 : 120, minLength: 10 }),
      (ops) => {
        let tree = SumTree.empty(TEST_MONOID);
        const oracle: Array<{ item: TestSumItem; key: string }> = [];

        for (const op of ops) {
          const prevTree = tree;
          const prevSize = prevTree.size;
          const prevSummary = prevTree.summary;
          const prevEntries = prevTree.toArray();

          if (op.kind === 'insert') {
            const idx =
              oracle.length === 0 ? 0 : op.index % (oracle.length + 1);
            const before = idx > 0 ? oracle[idx - 1].key : null;
            const after = idx < oracle.length ? oracle[idx].key : null;
            const key = fractionalKeyBetween(before, after);
            nextId += 1;
            const item: TestSumItem = { blocks: op.blocks, id: `n-${nextId}` };

            tree = tree.insert(key, item);
            oracle.splice(idx, 0, { item, key });
          } else if (op.kind === 'update' && oracle.length > 0) {
            const idx = op.index % oracle.length;
            const target = oracle[idx];
            const nextItem: TestSumItem = {
              blocks: op.blocks,
              id: target.item.id,
            };

            tree = tree.updateByKey(target.key, () => nextItem);
            oracle[idx] = { item: nextItem, key: target.key };
          } else if (op.kind === 'remove' && oracle.length > 0) {
            const idx = op.index % oracle.length;
            const target = oracle[idx];

            tree = tree.removeByKey(target.key);
            oracle.splice(idx, 1);
          }

          // Persistence: previous root untouched.
          assert.equal(prevTree.size, prevSize);
          assert.deepEqual(prevTree.summary, prevSummary);
          assert.deepEqual(prevTree.toArray(), prevEntries);

          // Structural B-tree + monoid homomorphism.
          tree.verifyInvariants(summaryEq);
          assert.equal(tree.size, oracle.length);

          let totalBlocks = 0;

          for (let i = 0; i < oracle.length; i += 1) {
            const o = oracle[i];
            const byIdx = tree.getAt(i);
            const byKey = tree.getByKey(o.key);

            assert.ok(byIdx && byKey);
            assert.equal(byIdx.item.id, o.item.id);
            assert.equal(byIdx.prefixSummary.blocks, totalBlocks);
            assert.equal(byKey.index, i);
            assert.equal(byKey.prefixSummary.blocks, totalBlocks);

            // Strict > seek skips zero-block entries cleanly.
            for (let b = 0; b < o.item.blocks; b += 1) {
              const targetBlock = totalBlocks + b;
              const hit = tree.seek((acc) => acc.blocks > targetBlock);

              assert.ok(hit);
              assert.equal(hit.item.id, o.item.id);
              assert.equal(hit.prefixSummary.blocks, totalBlocks);
            }

            totalBlocks += o.item.blocks;
          }

          assert.equal(tree.summary.blocks, totalBlocks);
          assert.equal(
            tree.seek((acc) => acc.blocks > totalBlocks),
            null
          );
        }
      }
    ),
    { numRuns: isLight ? 25 : 80, seed }
  );

  // Calibration: corrupted invariant must be rejected by verifyInvariants.
  assertCalibration(
    'sum-tree-corrupted-summary',
    'SumTree leaf summary mismatch',
    () => {
      let t = SumTree.empty(TEST_MONOID);

      t = t.insert('a0', { blocks: 2, id: 'x' });
      t.verifyInvariants(
        (a, b) => a.blocks === b.blocks && a.count === b.count
      );
      t.verifyInvariants(() => false);
    }
  );

  markReached('sum-tree-differential');
};

// Law 2: Composite ID bijection, overlap isolation, named roots, text.mask,
// and dynamic endBlockId split evolution

const runProjectionAndCoordinateLaws = (): void => {
  const ws = makeTestWorkspace();
  const docA = mustDocId('doc-a');
  const docB = mustDocId('doc-b');

  // Both docs share identical block IDs ('p1', 'p2')!
  ws.create({
    id: docA,
    initialValue: {
      children: [
        { children: [{ text: 'Alpha one' }], id: 'p1', type: 'p' },
        {
          children: [{ text: 'Alpha secret SSN 123-45' }],
          id: 'p2',
          type: 'p',
        },
        { children: [{ text: 'Alpha three' }], id: 'p3', type: 'p' },
      ],
      roots: {
        notes: [{ children: [{ text: 'Named note 1' }], id: 'p1', type: 'p' }],
      },
    },
  });
  ws.create({
    id: docB,
    initialValue: makeBlocksDoc([
      { id: 'p1', text: 'Beta one' },
      { id: 'p2', text: 'Beta two' },
    ]),
  });

  const maskLens = defineLens({
    name: 'mask-ssn',
    text: {
      mask: (text) => {
        const idx = text.indexOf('123-45');

        return idx === -1
          ? []
          : [{ end: idx + 6, replacement: 'REDACTED', start: idx }];
      },
    },
  });

  const unexpectedRefusals: MultiBufferEditRefusal[] = [];
  const mb = createMultiBuffer(ws, {
    onEditRefused: (r) => unexpectedRefusals.push(r),
    excerpts: [
      {
        doc: docA,
        id: 'ex-a1',
        lens: maskLens,
        range: { endBlockId: 'p2', kind: 'blocks', startBlockId: 'p1' },
      },
      {
        doc: docA,
        id: 'ex-a2-overlap',
        range: { endBlockId: 'p3', kind: 'blocks', startBlockId: 'p2' },
      },
      {
        doc: docA,
        id: 'ex-a-notes',
        root: 'notes',
      },
      {
        doc: docB,
        id: 'ex-b',
      },
    ],
  });

  // 7 total composite blocks: ex-a1(2) + ex-a2(2) + ex-a-notes(1) + ex-b(2)
  assert.equal(mb.snapshot().blockCount, 7);
  assert.equal(mb.snapshot().excerptCount, 4);

  // Every composite block ID must be strictly unique despite duplicate 'p1'/'p2' source IDs.
  const compositeIds = idsOf(mb.editor.read.value());

  assert.equal(new Set(compositeIds).size, 7);

  // Masked text projection check on ex-a1 block 1.
  assert.equal(textsOf(mb.editor.read.value())[1], 'Alpha secret SSN REDACTED');
  // Overlapping ex-a2 without mask sees canonical text!
  assert.equal(textsOf(mb.editor.read.value())[2], 'Alpha secret SSN 123-45');

  // Bidirectional coordinate round-trip across text.mask & named root.
  const preMaskPt = mb.locatePoint({ offset: 5, path: [1, 0] });

  assert.ok(preMaskPt);
  assert.equal(preMaskPt.docId, docA);
  assert.equal(preMaskPt.sourcePoint.offset, 5);
  assert.deepEqual(mb.toCompositePoint('ex-a1', preMaskPt.sourcePoint), {
    offset: 5,
    path: [1, 0],
  });

  // Point strictly inside masked span returns null!
  assert.equal(mb.locatePoint({ offset: 20, path: [1, 0] }), null);

  // Named root point carries root:'notes'.
  const namedPt = mb.locatePoint({ offset: 3, path: [4, 0] });

  assert.ok(namedPt);
  assert.equal(namedPt.root, 'notes');
  assert.equal(namedPt.sourcePoint.root, 'notes');
  assert.deepEqual(mb.toCompositePoint('ex-a-notes', namedPt.sourcePoint), {
    offset: 3,
    path: [4, 0],
  });

  // Edit inside named root lifts to docA's 'notes' root (never 'main'!).
  const namedEdit = mb.replaceRanges([
    {
      range: {
        anchor: { offset: 12, path: [4, 0] },
        focus: { offset: 12, path: [4, 0] },
      },
      text: '!',
    },
  ]);

  assert.equal(namedEdit.status, 'committed');
  assert.deepEqual(textsOf(mustEditor(ws, docA).read.value(), 'notes'), [
    'Named note 1!',
  ]);
  assert.equal(textsOf(mustEditor(ws, docA).read.value())[0], 'Alpha one');

  // Dynamic endBlockId evolution on split of endBlockId ('p2' in ex-a1)!
  mb.editor.update.selection.set({
    anchor: { offset: 5, path: [1, 0] },
    focus: { offset: 5, path: [1, 0] },
    kind: 'text',
  });
  mb.editor.update.break.insert();

  // Split right half stays visible in ex-a1 (blockCount grows from 2 -> 3)!
  assert.deepEqual(unexpectedRefusals, []);
  assert.equal(mb.excerpt('ex-a1')?.blockCount, 3);
  assert.equal(textsOf(mb.editor.read.value())[1], 'Alpha');
  assert.equal(textsOf(mb.editor.read.value())[2], ' secret SSN REDACTED');
  // Overlapping ex-a2 also refreshed automatically!
  assert.ok(
    textsOf(mustEditor(ws, docA).read.value()).includes(' secret SSN 123-45')
  );

  mb.destroy();
  assert.equal(ws.doc(docA).isRetained(), false);
  assert.equal(ws.doc(docB).isRetained(), false);
  ws.destroy();
  markReached('projection-and-coordinates');
};

// Law 3: Pre-publication boundary enforcement (empty buffer, removesPrev,
// cross-excerpt range delete/replace, direct editor.update guard)

const runBoundaryAndCrossExcerptLaws = async (): Promise<void> => {
  const ws = makeTestWorkspace();
  const undoManager = createWorkspaceUndoManager(ws);
  const refusals: MultiBufferEditRefusal[] = [];

  // 3a: Empty buffer creation must never throw and must refuse edits.
  const emptyMb = createMultiBuffer(ws, {
    onEditRefused: (r) => refusals.push(r),
  });

  assert.equal(emptyMb.snapshot().blockCount, 0);
  emptyMb.editor.update.text.insert('orphan');
  assert.equal(emptyMb.editor.read.value().children.length, 0);
  assert.equal(refusals.at(-1)?.reason, 'empty-buffer');
  emptyMb.destroy();
  markReached('empty-buffer-refusal');

  // 3b: Collapsed Backspace at start of Excerpt B when Excerpt A's last block
  //     is EMPTY (the removesPrev bug!) MUST be refused with ZERO mutation!
  const docA = mustDocId('b-doc-a');
  const docB = mustDocId('b-doc-b');
  const docC = mustDocId('b-doc-c');

  ws.create({
    id: docA,
    initialValue: makeBlocksDoc([
      { id: 'a1', text: 'First line' },
      // Empty trailing block in Doc A exercises removesPrev cross-excerpt guard.
      { id: 'a2', text: '' },
    ]),
  });
  ws.create({
    id: docB,
    initialValue: makeBlocksDoc([{ id: 'b1', text: 'Middle doc' }]),
  });
  ws.create({
    id: docC,
    initialValue: makeBlocksDoc([{ id: 'c1', text: 'Last doc' }]),
  });

  refusals.length = 0;
  const mb = createMultiBuffer(ws, {
    excerpts: [
      { doc: docA, id: 'ea' },
      { doc: docB, id: 'eb' },
      { doc: docC, id: 'ec' },
    ],
    onEditRefused: (r) => refusals.push(r),
    undoManager,
  });

  // Backspace at [2, 0] offset 0 (start of eb, right after empty a2!).
  mb.editor.update.selection.set({
    anchor: { offset: 0, path: [2, 0] },
    focus: { offset: 0, path: [2, 0] },
    kind: 'text',
  });
  mb.editor.update.text.deleteBackward();

  assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
  assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), [
    'First line',
    '',
  ]);
  assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['Middle doc']);
  markReached('removes-prev-boundary-refusal');

  // Delete forward at end of ea ([1, 0] offset 0 of empty block a2).
  refusals.length = 0;
  mb.editor.update.selection.set({
    anchor: { offset: 0, path: [1, 0] },
    focus: { offset: 0, path: [1, 0] },
    kind: 'text',
  });
  mb.editor.update.text.deleteForward();
  assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
  assert.equal(mustEditor(ws, docB).read.value().children.length, 1);

  // Direct editor.update attempting raw cross-excerpt mergeNodes -> rolled back by guard!
  // Both non-empty join_nodes ([3] into [2]) and empty-neighbor removesPrev ([2] into empty [1]) must roll back!
  refusals.length = 0;
  mb.editor.update((tx) => {
    tx.nodes.merge({ at: [3] });
  });
  assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
  assert.equal(mb.editor.read.value().children.length, 4);
  assert.deepEqual(textsOf(mustEditor(ws, docC).read.value()), ['Last doc']);

  refusals.length = 0;
  mb.editor.update.selection.set({
    anchor: { offset: 0, path: [2, 0] },
    focus: { offset: 0, path: [2, 0] },
    kind: 'text',
  });
  mb.editor.update((tx) => {
    tx.nodes.merge({ at: [2] });
  });
  assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
  assert.equal(mb.editor.read.value().children.length, 4);
  assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), [
    'First line',
    '',
  ]);
  assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['Middle doc']);
  markReached('direct-update-guard-rollback');

  // 3c: Expanded cross-excerpt replace across ea -> eb -> ec via native insertText!
  // Select from "First| line" across Doc B to "Last |doc".
  mb.editor.update.selection.set({
    anchor: { offset: 5, path: [0, 0] },
    focus: { offset: 5, path: [3, 0] },
    kind: 'text',
  });
  mb.editor.update.text.insert('!');

  // Doc A trimmed tail + inserted '!' once; Doc B cleared; Doc C trimmed head;
  // ZERO blocks merged across documents!
  assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['First!']);
  assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['']);
  assert.deepEqual(textsOf(mustEditor(ws, docC).read.value()), ['doc']);

  // Single WorkspaceUndoManager.undo() reverts ALL THREE docs atomically!
  const undone = await undoManager.undo();

  assert.equal(undone.status, 'applied');
  assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), [
    'First line',
    '',
  ]);
  assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['Middle doc']);
  assert.deepEqual(textsOf(mustEditor(ws, docC).read.value()), ['Last doc']);

  const redone = await undoManager.redo();

  assert.equal(redone.status, 'applied');
  assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['First!']);
  assert.deepEqual(textsOf(mustEditor(ws, docC).read.value()), ['doc']);

  mb.destroy();
  undoManager.destroy();
  ws.destroy();
  markReached('cross-excerpt-partition-and-atomic-undo');
};

// Law 4: DocHandle.lens enforcement, atomic all-or-nothing rollback,
// and authored: 'propose' preflight + logical offset alignment

const runLensAndAuthoredLaws = async (): Promise<void> => {
  const ws = makeTestWorkspace({ withAuthored: true });
  const doc1 = mustDocId('l-doc-1');
  const doc2 = mustDocId('l-doc-2');
  const doc3 = mustDocId('l-doc-3');

  ws.create({
    id: doc1,
    initialValue: makeBlocksDoc([{ id: 'd1', text: 'Doc one' }]),
  });
  ws.create({
    id: doc2,
    initialValue: makeBlocksDoc([
      { id: 'd2-vis', text: 'Visible' },
      { id: 'd2-hid', text: 'Secret' },
    ]),
  });
  ws.create({
    id: doc3,
    initialValue: makeBlocksDoc([{ id: 'd3', text: 'abXYcd' }]),
  });

  const unexpectedRefusals: MultiBufferEditRefusal[] = [];
  const mb = createMultiBuffer(ws, {
    onEditRefused: (r) => unexpectedRefusals.push(r),
    excerpts: [
      { doc: doc1, id: 'e1' },
      { doc: doc2, id: 'e2' },
      {
        authored: { authorId: 'reviewer-1', intent: 'propose' },
        doc: doc3,
        id: 'e3-propose',
      },
    ],
  });

  assert.equal(mb.excerpt('e2')?.blockCount, 2);

  // Dynamically apply a read-only filtering lens to already-ready doc2 via workspace.open!
  const handleLens = defineLens({
    blocks: {
      readOnly: true,
      where: (block) => (block as { id?: string }).id !== 'd2-hid',
    },
    name: 'handle-hide-secret-ro',
  });

  await ws.open(doc2, { lens: handleLens });

  // MultiBuffer MUST immediately react to handle lens change: hide d2-hid and lock e2!
  assert.equal(mb.excerpt('e2')?.blockCount, 1);
  assert.equal(mb.excerpt('e2')?.writable, false);
  markReached('handle-lens-live-notification');

  // Atomic rollback: multi-doc edit touching e1 (writable) + e2 (handle-lens readOnly)
  // MUST fail closed with ZERO mutation on doc1!
  const refused = mb.replaceRanges([
    {
      range: {
        anchor: { offset: 7, path: [0, 0] },
        focus: { offset: 7, path: [0, 0] },
      },
      text: ' MUTATED',
    },
    {
      range: {
        anchor: { offset: 7, path: [1, 0] },
        focus: { offset: 7, path: [1, 0] },
      },
      text: ' FORBIDDEN',
    },
  ]);

  assert.equal(refused.status, 'refused');
  assert.equal(refused.reason, 'read-only');
  assert.deepEqual(textsOf(mustEditor(ws, doc1).read.value()), ['Doc one']);
  assert.deepEqual(textsOf(mustEditor(ws, doc2).read.value()), [
    'Visible',
    'Secret',
  ]);
  markReached('atomic-rollback-on-readonly-lens');

  // Authored propose mode: delete 'XY' then type '!' at logical end (offset 4 of 'abcd').
  // Verifies Fable C7 logical offset alignment (never landing inside pending-delete leaves)!
  const e3Start = mb.toCompositeBlockIndex('e3-propose', 0);

  assert.ok(e3Start !== null);
  const proposeDel = mb.replaceRanges([
    {
      range: {
        anchor: { offset: 2, path: [e3Start, 0] },
        focus: { offset: 4, path: [e3Start, 0] },
      },
      text: '',
    },
  ]);

  assert.equal(proposeDel.status, 'committed');
  // Composite preview skips pending-delete 'XY' -> shows 'abcd'!
  assert.equal(textsOf(mb.editor.read.value())[e3Start], 'abcd');

  const proposeIns = mb.replaceRanges([
    {
      range: {
        anchor: { offset: 4, path: [e3Start, 0] },
        focus: { offset: 4, path: [e3Start, 0] },
      },
      text: '!',
    },
  ]);

  assert.equal(proposeIns.status, 'committed');
  assert.equal(textsOf(mb.editor.read.value())[e3Start], 'abcd!');
  markReached('authored-propose-offset-alignment');

  mb.destroy();
  ws.destroy();

  // Without AuthoredPlugin: propose excerpt stays readable, marks writable:false, never crashes!
  const plainWs = makeTestWorkspace({ withAuthored: false });
  const plainDoc = mustDocId('plain-doc');

  plainWs.create({
    id: plainDoc,
    initialValue: makeBlocksDoc([{ id: 'p1', text: 'Plain' }]),
  });
  const plainMb = createMultiBuffer(plainWs, {
    excerpts: [
      {
        authored: { authorId: 'a1', intent: 'propose' },
        doc: plainDoc,
        id: 'ep',
      },
    ],
  });

  assert.equal(plainMb.excerpt('ep')?.status, 'ready');
  assert.equal(plainMb.excerpt('ep')?.writable, false);
  const plainRes = plainMb.replaceRanges([
    {
      range: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 0, path: [0, 0] },
      },
      text: 'X',
    },
  ]);

  assert.equal(plainRes.status, 'refused');
  plainMb.destroy();
  plainWs.destroy();
  markReached('authored-propose-missing-plugin-preflight');
};

// Law 5: Canonical overlap detection, multi-cursor typing, mergeWindowMs,
// sibling MultiBuffer sync, foreign-delete shrink, expandExcerpt, teardown

const runOverlapMultiCursorAndLifecycleLaws = async (): Promise<void> => {
  const ws = makeTestWorkspace();
  const undoManager = createWorkspaceUndoManager(ws, { mergeWindowMs: 5000 });
  const docA = mustDocId('ov-a');
  const docB = mustDocId('ov-b');

  ws.create({
    id: docA,
    initialValue: makeBlocksDoc([
      { id: 'a0', text: 'ctx-before' },
      { id: 'a1', text: 'abcdef' },
      { id: 'a2', text: 'ctx-after' },
    ]),
  });
  ws.create({
    id: docB,
    initialValue: makeBlocksDoc([{ id: 'b1', text: '123456' }]),
  });

  const mb1 = createMultiBuffer(ws, {
    excerpts: [
      { doc: docA, id: 'e1', range: { kind: 'blocks', startBlockId: 'a1' } },
      { doc: docA, id: 'e2', range: { kind: 'blocks', startBlockId: 'a1' } },
      { doc: docB, id: 'e3' },
    ],
    undoManager,
  });
  const mb2 = createMultiBuffer(ws, {
    excerpts: [{ doc: docA, id: 'sib-a' }],
  });

  // 5a: Disjoint composite ranges aliasing the SAME canonical span [1, 2) in docA
  // MUST be refused BEFORE staging!
  const overlapRes = mb1.replaceRanges([
    {
      range: {
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 2, path: [0, 0] },
      },
      text: 'X',
    },
    {
      range: {
        anchor: { offset: 1, path: [1, 0] },
        focus: { offset: 2, path: [1, 0] },
      },
      text: 'Y',
    },
  ]);

  assert.equal(overlapRes.status, 'refused');
  assert.equal(overlapRes.reason, 'overlapping-edit');
  assert.equal(textsOf(mustEditor(ws, docA).read.value())[1], 'abcdef');
  markReached('canonical-overlap-refusal');

  // 5b: Multi-cursor native insertText across e1 (docA@0), e2 (docA@6), e3 (docB@3)!
  const sel = mb1.setSelection(
    SelectionApi.multiRange(
      [
        {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        },
        {
          anchor: { offset: 6, path: [1, 0] },
          focus: { offset: 6, path: [1, 0] },
        },
        {
          anchor: { offset: 3, path: [2, 0] },
          focus: { offset: 3, path: [2, 0] },
        },
      ],
      { primaryIndex: 0 }
    )
  );

  assert.equal(SelectionApi.isMultiRange(sel) ? sel.ranges.length : 0, 3);
  mb1.editor.update.text.insert('*');

  assert.equal(textsOf(mustEditor(ws, docA).read.value())[1], '*abcdef*');
  assert.equal(textsOf(mustEditor(ws, docB).read.value())[0], '123*456');
  // Sibling MultiBuffer mb2 immediately reflects mb1's commit!
  assert.equal(textsOf(mb2.editor.read.value())[1], '*abcdef*');
  markReached('multi-cursor-and-sibling-sync');

  // 5c: mergeWindowMs coalesces consecutive same-scope edits into 1 undo entry!
  mb1.replaceRanges([
    {
      range: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 0, path: [0, 0] },
      },
      text: '!',
    },
  ]);
  mb1.replaceRanges([
    {
      range: {
        anchor: { offset: 1, path: [0, 0] },
        focus: { offset: 1, path: [0, 0] },
      },
      text: '?',
    },
  ]);
  // [multi-cursor (docA+docB), coalesced docA]
  assert.equal(undoManager.entries('undo').length, 2);
  assert.equal(
    (mb1.editor.api as { history?: unknown }).history,
    undefined,
    'MultiBuffer must not install a fake history plugin'
  );
  assert.equal(undoManager.matchesEditorId(mb1.editor.id), true);

  const coordBinding = getEditorHistoryCoordinator(mb1.editor);
  const shortcutBridge = getHistoryTargetShortcutBridge(undoManager);

  assert.ok(coordBinding);
  assert.ok(shortcutBridge);
  assert.equal(coordBinding.canRun('undo'), 'action');
  assert.equal(
    shortcutBridge.runShortcut('undo', {
      focusPolicy: 'preserve',
      repeat: true,
    }),
    true
  );
  await Promise.resolve();
  assert.equal(
    textsOf(mustEditor(ws, docA).read.value())[1],
    '!?*abcdef*',
    'Held key-repeat must pause async workspace undo'
  );

  assert.equal(
    coordBinding.dispatchControl('undo', { focusPolicy: 'restore-root' }),
    true
  );
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  assert.equal(textsOf(mustEditor(ws, docA).read.value())[1], '*abcdef*');
  assert.equal(coordBinding.canRun('redo'), 'action');
  assert.equal(
    shortcutBridge.runShortcut('redo', { focusPolicy: 'preserve' }),
    true
  );
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
  assert.equal(textsOf(mustEditor(ws, docA).read.value())[1], '!?*abcdef*');
  await undoManager.undo();
  assert.equal(textsOf(mustEditor(ws, docA).read.value())[1], '*abcdef*');
  markReached('undo-merge-window-coalescing');

  // 5d: expandExcerpt dynamically grows & clamps context around 'a1'.
  const expanded = mb1.expandExcerpt('e1', { after: 1, before: 1 });

  assert.equal(expanded?.blockCount, 3);
  const shrunk = mb1.expandExcerpt('e1', { after: -10, before: -10 });

  assert.equal(shrunk?.blockCount, 1);
  markReached('expand-excerpt-context');

  // 5e: Foreign delete shrinks multi-block excerpt to surviving interior block,
  // then transitions to missing-range when all anchor blocks are deleted.
  mb1.updateExcerpt('e1', {
    range: { endBlockId: 'a2', kind: 'blocks', startBlockId: 'a0' },
  });
  assert.equal(mb1.excerpt('e1')?.blockCount, 3);
  mustEditor(ws, docA).update((tx) => {
    tx.nodes.remove({ at: [0] });
  });
  assert.equal(mb1.excerpt('e1')?.status, 'ready');
  assert.equal(mb1.excerpt('e1')?.blockCount, 2);
  markReached('foreign-delete-shrink');

  // 5f: Reject HistoryPlugin on custom createEditor and missing context.plugins.
  assert.throws(
    () =>
      createMultiBuffer(ws, {
        createEditor: ({ plugins }) =>
          createEditor({ plugins: [...plugins, history()] }),
      }),
    /HistoryPlugin/
  );
  assert.throws(
    () =>
      createMultiBuffer(ws, {
        createEditor: () => createEditor(),
      }),
    /context\.plugins/
  );
  markReached('custom-editor-guards');

  // 5g: Workspace destroy purges composite blocks and marks excerpts unavailable!
  ws.destroy();
  assert.equal(mb1.snapshot().blockCount, 0);
  assert.equal(mb1.excerpt('e1')?.status, 'unavailable');
  assert.equal(mb2.snapshot().blockCount, 0);

  mb1.destroy();
  mb2.destroy();
  undoManager.destroy();
  markReached('workspace-destroy-purge');
};

// Law 6: Regression witnesses covering dry-run can, nested blocks, boundary
// guards, lens/propose alignment, multi-cursor carets, and atomic setExcerpts.

const runPanelRegressionWitnesses = async (): Promise<void> => {
  // 6a: Dry-run editor.can.*() never mutates Workspace or leaks guard bypass.
  {
    const ws = makeTestWorkspace();
    const docA = mustDocId('can-a');
    const docB = mustDocId('can-b');

    ws.create({
      id: docA,
      initialValue: makeBlocksDoc([{ id: 'a1', text: 'AAAA' }]),
    });
    ws.create({
      id: docB,
      initialValue: makeBlocksDoc([{ id: 'b1', text: 'BBBB' }]),
    });

    const refusals: MultiBufferEditRefusal[] = [];
    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc: docA, id: 'ea' },
        { doc: docB, id: 'eb', readOnly: true },
      ],
      onEditRefused: (r) => refusals.push(r),
    });

    mb.editor.update.selection.set({
      anchor: { offset: 1, path: [0, 0] },
      focus: { offset: 2, path: [1, 0] },
      kind: 'text',
    });
    const canCross = mb.editor.can.command(editorCommands.insertText, {
      text: 'X',
    });

    assert.equal(canCross, false);
    assert.equal(refusals.length, 0);
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA']);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['BBBB']);

    // Even when can() returns true across writable excerpts, zero mutation occurs
    // and the guard still blocks a subsequent read-only edit.
    mb.updateExcerpt('eb', { readOnly: false });
    assert.equal(
      mb.editor.can.command(editorCommands.insertText, { text: 'X' }),
      true
    );
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA']);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['BBBB']);

    mb.updateExcerpt('eb', { readOnly: true });
    mb.editor.update.selection.set({
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 0, path: [1, 0] },
      kind: 'text',
    });
    mb.editor.update.text.insert('Z');
    const lastRefusal = refusals.at(-1);

    assert.equal(lastRefusal?.reason, 'read-only');
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['BBBB']);

    mb.destroy();
    ws.destroy();
    markReached('dry-run-can-safety');
  }

  // 6b: Nested element editing (blockquote -> paragraph with id) & schema-safe replaceRanges.
  {
    const ws = makeTestWorkspace();
    const doc = mustDocId('nested-doc');

    ws.create({
      id: doc,
      initialValue: {
        children: [
          {
            children: [
              { children: [{ text: 'one' }], id: 'q1', type: 'p' },
              { children: [{ text: 'two' }], id: 'q2', type: 'p' },
              { children: [{ text: 'three' }], id: 'q3', type: 'p' },
            ],
            id: 'bq',
            type: 'blockquote',
          },
          { children: [{ text: 'tail' }], id: 't1', type: 'p' },
        ],
      },
    });

    const mb = createMultiBuffer(ws, { excerpts: [{ doc, id: 'e' }] });

    mb.editor.update.selection.set({
      anchor: { offset: 1, path: [0, 0, 0] },
      focus: { offset: 1, path: [0, 0, 0] },
      kind: 'text',
    });
    mb.editor.update.text.insert('X');
    mb.editor.update.text.insert('Y');

    const bqBefore = mustEditor(ws, doc).read.value().children[0];

    assert.ok('children' in bqBefore);
    const firstNested = bqBefore.children[0];

    assert.ok('children' in firstNested);
    const firstLeaf = firstNested.children[0];

    assert.ok('text' in firstLeaf && firstLeaf.text === 'oXYne');

    const nestedDel = mb.replaceRanges([
      {
        range: {
          anchor: { offset: 1, path: [0, 0, 0] },
          focus: { offset: 1, path: [0, 2, 0] },
        },
        text: '',
      },
    ]);

    assert.equal(nestedDel.status, 'committed');
    const bqAfter = mustEditor(ws, doc).read.value().children[0];

    assert.ok('children' in bqAfter && bqAfter.children.length === 1);
    const mergedNested = bqAfter.children[0];

    assert.ok(
      'children' in mergedNested &&
        'text' in mergedNested.children[0] &&
        mergedNested.children[0].text === 'ohree'
    );

    mb.destroy();
    ws.destroy();
    markReached('nested-element-editing');
  }

  // 6c: Null-selection removesPrev merge refusal + explicit-at cross-excerpt updates.
  {
    const ws = makeTestWorkspace();
    const docA = mustDocId('exp-a');
    const docB = mustDocId('exp-b');

    ws.create({
      id: docA,
      initialValue: makeBlocksDoc([
        { id: 'a1', text: 'AAAA' },
        { id: 'a2', text: '' },
      ]),
    });
    ws.create({
      id: docB,
      initialValue: makeBlocksDoc([{ id: 'b1', text: 'BBBB' }]),
    });

    const refusals: MultiBufferEditRefusal[] = [];
    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc: docA, id: 'ea' },
        { doc: docB, id: 'eb' },
      ],
      onEditRefused: (r) => refusals.push(r),
    });

    // Selection is null; direct merge across boundary MUST still refuse removesPrev!
    mb.editor.update((tx) => {
      tx.nodes.merge({ at: [2] });
    });
    assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA', '']);

    // Programmatic edit targeting Excerpt A while caret is in Excerpt B MUST succeed!
    refusals.length = 0;
    mb.editor.update.selection.set({
      anchor: { offset: 0, path: [2, 0] },
      focus: { offset: 0, path: [2, 0] },
      kind: 'text',
    });
    mb.editor.update((tx) => {
      tx.nodes.set({ type: 'h1' }, { at: [0] });
    });
    assert.deepEqual(refusals, []);
    assert.equal(mustEditor(ws, docA).read.value().children[0].type, 'h1');

    // Explicit `at` on insertNodes while caret is in Excerpt A writes into Doc B, not Doc A!
    mb.editor.update.selection.set({
      anchor: { offset: 0, path: [0, 0] },
      focus: { offset: 0, path: [0, 0] },
      kind: 'text',
    });
    mb.editor.update.nodes.insert(
      { children: [{ text: 'InsertedB' }], id: 'b2', type: 'p' },
      { at: [2] }
    );
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA', '']);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), [
      'InsertedB',
      'BBBB',
    ]);

    mb.destroy();
    ws.destroy();
    markReached('removes-prev-null-selection-and-explicit-at');
  }

  // 6d: Own delete/merge of endBlockId shrinks kind:'blocks' excerpt instead of missing-range.
  {
    const ws = makeTestWorkspace();
    const doc = mustDocId('own-end');

    ws.create({
      id: doc,
      initialValue: makeBlocksDoc([
        { id: 'a', text: 'AAAA' },
        { id: 'b', text: 'BBBB' },
        { id: 'c', text: 'CCCC' },
        { id: 'z', text: 'ZZZZ' },
      ]),
    });

    const mb = createMultiBuffer(ws, {
      excerpts: [
        {
          doc,
          id: 'ex',
          range: { endBlockId: 'c', kind: 'blocks', startBlockId: 'a' },
        },
      ],
    });

    mb.editor.update.selection.set({
      anchor: { offset: 0, path: [2, 0] },
      focus: { offset: 0, path: [2, 0] },
      kind: 'text',
    });
    mb.editor.update.text.deleteBackward();
    assert.equal(mb.excerpt('ex')?.status, 'ready');
    assert.equal(mb.excerpt('ex')?.blockCount, 2);
    assert.deepEqual(textsOf(mustEditor(ws, doc).read.value()), [
      'AAAA',
      'BBBBCCCC',
      'ZZZZ',
    ]);

    mb.destroy();
    ws.destroy();
    markReached('own-endpoint-delete-shrink');
  }

  // 6e: Foreign prefix shift updates sourcePaths/overlap AND live DocHandle.lens tightening takes effect.
  {
    const ws = makeTestWorkspace();
    const doc = mustDocId('shift-doc');

    ws.create({
      id: doc,
      initialValue: makeBlocksDoc([
        { id: 'a', text: 'AAAA' },
        { id: 'b', text: 'BBBB' },
        { id: 'c', text: 'CCCC' },
      ]),
    });

    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc, id: 'full' },
        { doc, id: 'only-b', range: { kind: 'blocks', startBlockId: 'b' } },
      ],
    });

    const br = createWorkspaceBranch(ws);

    br.doc(doc).update((tx) => {
      tx.nodes.insert(
        { children: [{ text: 'XXXX' }], id: 'x', type: 'p' },
        { at: [1] }
      );
    });
    assert.equal(br.merge({ origin: 'remote' }).status, 'merged');
    br.destroy();

    const onlyBIdx = mb.toCompositeBlockIndex('only-b', 0);

    assert.equal(onlyBIdx, 4);
    assert.deepEqual(mb.locateBlock(4)?.sourcePath, [2]);

    // Same-span edit on 'b' through both excerpts MUST refuse as overlapping-edit!
    const ov = mb.replaceRanges([
      {
        range: {
          anchor: { offset: 1, path: [2, 0] },
          focus: { offset: 2, path: [2, 0] },
        },
        text: 'P',
      },
      {
        range: {
          anchor: { offset: 1, path: [4, 0] },
          focus: { offset: 2, path: [4, 0] },
        },
        text: 'Q',
      },
    ]);

    assert.equal(ov.status, 'refused');
    assert.equal(ov.reason, 'overlapping-edit');

    // Tightening DocHandle.lens via ws.open() with per-block writable: () => false MUST block writes!
    await ws.open(doc, {
      lens: defineLens({
        blocks: { where: () => true, writable: () => false },
        name: 'tight-lock',
      }),
    });
    const blocked = mb.replaceRanges([
      {
        range: {
          anchor: { offset: 0, path: [4, 0] },
          focus: { offset: 0, path: [4, 0] },
        },
        text: '!',
      },
    ]);

    assert.equal(blocked.status, 'refused');
    assert.equal(blocked.reason, 'lens-denied');
    assert.deepEqual(textsOf(mustEditor(ws, doc).read.value()), [
      'AAAA',
      'XXXX',
      'BBBB',
      'CCCC',
    ]);

    mb.destroy();
    ws.destroy();
    markReached('foreign-prefix-shift-and-lens-tighten');
  }

  // 6f: Un-ID'd neighbor block outside kind:'blocks' stays hidden and uneditable.
  {
    const ws = makeTestWorkspace();
    const doc = mustDocId('unid-doc');

    ws.create({
      id: doc,
      initialValue: {
        children: [
          { children: [{ text: 'Secret' }], type: 'p' },
          { children: [{ text: 'Public' }], id: 'pub', type: 'p' },
        ],
      },
    });

    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc, id: 'pub-only', range: { kind: 'blocks', startBlockId: 'pub' } },
      ],
    });

    assert.equal(mb.excerpt('pub-only')?.blockCount, 1);
    assert.deepEqual(textsOf(mb.editor.read.value()), ['Public']);

    mb.destroy();
    ws.destroy();
    markReached('unid-neighbor-isolation');
  }

  // 6g: Propose point mapping + overlap refusal + non-'collaboration' commit tags for sync capture.
  {
    const ws = createWorkspace({
      createEditor: ({ initialValue }) =>
        createEditor({
          initialValue,
          plugins: [authored({ authorId: 'alice', intent: 'edit' })],
        }),
    });
    const doc = mustDocId('prop-sync');

    ws.create({
      id: doc,
      initialValue: makeBlocksDoc([{ id: 'p1', text: 'abXYcd' }]),
    });

    const observedTagLists: Array<readonly string[]> = [];
    const stopCommit = mustEditor(ws, doc).subscribeCommit((commit) => {
      observedTagLists.push([...commit.tags]);
    });

    const mb = createMultiBuffer(ws, {
      excerpts: [
        {
          authored: { authorId: 'reviewer-1', intent: 'propose' },
          doc,
          id: 'prop',
        },
        { doc, id: 'raw' },
      ],
    });

    const del = mb.replaceRanges([
      {
        range: {
          anchor: { offset: 2, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
        },
        text: '',
      },
    ]);

    assert.equal(del.status, 'committed');
    assert.ok(observedTagLists.length > 0);
    for (const tags of observedTagLists) {
      assert.equal(
        tags.includes('collaboration'),
        false,
        'Authored branch merge must NOT carry remote collaboration tag'
      );
    }

    // After proposing deletion of 'XY', composite offset 3 ('c|d') maps to stored leaf [0, 2] offset 1!
    const mapped = mb.locatePoint({ offset: 3, path: [0, 0] });

    assert.ok(mapped !== null);
    assert.deepEqual(mapped.sourcePoint.path, [0, 2]);
    assert.equal(mapped.sourcePoint.offset, 1);
    assert.deepEqual(mb.toCompositePoint('prop', mapped.sourcePoint), {
      offset: 3,
      path: [0, 0],
    });

    // Overlapping edit on 'cd' across propose excerpt and raw excerpt MUST refuse!
    const ov = mb.replaceRanges([
      {
        range: {
          anchor: { offset: 2, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
        },
        text: 'P',
      },
      {
        range: {
          anchor: { offset: 0, path: [1, 2] },
          focus: { offset: 2, path: [1, 2] },
        },
        text: 'Q',
      },
    ]);

    assert.equal(ov.status, 'refused');
    assert.equal(ov.reason, 'overlapping-edit');

    stopCommit();
    mb.destroy();
    ws.destroy();
    markReached('propose-point-mapping-and-sync-capture');
  }

  // 6h: Consecutive multi-cursor typing, expanded replace, 2x backspace, and cross-excerpt delete caret.
  {
    const ws = makeTestWorkspace();
    const docA = mustDocId('mc-a');
    const docB = mustDocId('mc-b');

    ws.create({
      id: docA,
      initialValue: makeBlocksDoc([{ id: 'a', text: '0123456789' }]),
    });
    ws.create({
      id: docB,
      initialValue: makeBlocksDoc([{ id: 'b', text: 'abcdefghij' }]),
    });

    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc: docA, id: 'ea' },
        { doc: docB, id: 'eb' },
      ],
    });

    mb.setSelection(
      SelectionApi.multiRange(
        [
          {
            anchor: { offset: 5, path: [0, 0] },
            focus: { offset: 5, path: [0, 0] },
          },
          {
            anchor: { offset: 5, path: [1, 0] },
            focus: { offset: 5, path: [1, 0] },
          },
        ],
        { primaryIndex: 0 }
      )
    );
    mb.editor.update.text.insert('X');
    mb.editor.update.text.insert('Y');
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), [
      '01234XY56789',
    ]);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), [
      'abcdeXYfghij',
    ]);

    mb.editor.update.text.deleteBackward();
    mb.editor.update.text.deleteBackward();
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), [
      '0123456789',
    ]);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), [
      'abcdefghij',
    ]);

    mb.setSelection(
      SelectionApi.multiRange(
        [
          {
            anchor: { offset: 0, path: [0, 0] },
            focus: { offset: 3, path: [0, 0] },
          },
          {
            anchor: { offset: 0, path: [1, 0] },
            focus: { offset: 3, path: [1, 0] },
          },
        ],
        { primaryIndex: 0 }
      )
    );
    mb.editor.update.text.insert('X');
    mb.editor.update.text.insert('Y');
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['XY3456789']);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['XYdefghij']);

    // Cross-excerpt delete places native caret at deletion point so immediate typing lands there.
    mb.editor.update.selection.set({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 2, path: [1, 0] },
      kind: 'text',
    });
    mb.editor.update.text.deleteBackward();
    mb.editor.update.text.insert('!');
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['XY!']);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['defghij']);

    mb.destroy();
    ws.destroy();
    markReached('multi-cursor-selection-remapping');
  }

  // 6i: mergeWindowMs does NOT absorb an intervening untracked/foreign edit.
  {
    const ws = makeTestWorkspace();
    const doc = mustDocId('mw-foreign');

    ws.create({
      id: doc,
      initialValue: makeBlocksDoc([
        { id: 'a', text: 'AAAA' },
        { id: 'b', text: 'BBBB' },
      ]),
    });

    const um = createWorkspaceUndoManager(ws, {
      ignoredOrigins: ['remote-peer'],
      mergeWindowMs: 60_000,
    });
    const mb = createMultiBuffer(ws, {
      excerpts: [{ doc, id: 'e' }],
      undoManager: um,
    });

    mb.replaceRanges([
      {
        range: {
          anchor: { offset: 4, path: [0, 0] },
          focus: { offset: 4, path: [0, 0] },
        },
        text: '1',
      },
    ]);

    const remoteBranch = createWorkspaceBranch(ws);

    remoteBranch.doc(doc).update((tx) => {
      tx.text.insert('REMOTE', { at: { offset: 0, path: [1, 0] } });
    });
    assert.equal(
      remoteBranch.merge({ origin: 'remote-peer' }).status,
      'merged'
    );
    remoteBranch.destroy();

    mb.replaceRanges([
      {
        range: {
          anchor: { offset: 5, path: [0, 0] },
          focus: { offset: 5, path: [0, 0] },
        },
        text: '2',
      },
    ]);

    assert.equal(um.entries('undo').length, 2);
    await um.undo();
    assert.deepEqual(textsOf(mustEditor(ws, doc).read.value()), [
      'AAAA1',
      'REMOTEBBBB',
    ]);
    await um.undo();
    assert.deepEqual(textsOf(mustEditor(ws, doc).read.value()), [
      'AAAA',
      'REMOTEBBBB',
    ]);

    mb.destroy();
    um.destroy();
    ws.destroy();
    markReached('merge-window-intervening-foreign-edit');
  }

  // 6j: Deferred re-entrant deltas during activeOwnMerge, atomic setExcerpts, and undoManager+HistoryPlugin error.
  {
    const ws = makeTestWorkspace();
    const docA = mustDocId('def-a');
    const docB = mustDocId('def-b');

    ws.create({
      id: docA,
      initialValue: makeBlocksDoc([{ id: 'a1', text: 'AAAA' }]),
    });
    ws.create({
      id: docB,
      initialValue: makeBlocksDoc([{ id: 'b1', text: 'BBBB' }]),
    });

    let triggered = false;
    const stopSideEffect = mustEditor(ws, docA).subscribeCommit(() => {
      if (triggered) return;
      triggered = true;
      mustEditor(ws, docB).update((tx) => {
        tx.text.insert('SIDE', { at: { offset: 0, path: [0, 0] } });
      });
    });

    const um = createWorkspaceUndoManager(ws);
    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc: docA, id: 'ea' },
        { doc: docB, id: 'eb' },
      ],
      undoManager: um,
    });

    mb.replaceRanges([
      {
        range: {
          anchor: { offset: 0, path: [0, 0] },
          focus: { offset: 0, path: [0, 0] },
        },
        text: 'X',
      },
    ]);
    assert.deepEqual(textsOf(mb.editor.read.value()), ['XAAAA', 'SIDEBBBB']);

    // Invalid setExcerpts leaves existing excerpts & pins untouched!
    assert.throws(() => {
      mb.setExcerpts([
        { doc: docA, id: 'dup' },
        { doc: docB, id: 'dup' },
      ]);
    });
    assert.equal(mb.excerpts().length, 2);
    assert.equal(ws.doc(docA).isRetained(), true);

    // Passing BOTH undoManager and HistoryPlugin throws WorkspaceError('invalid-shape')!
    assert.throws(
      () =>
        createMultiBuffer(ws, {
          createEditor: ({ plugins }) =>
            createEditor({ plugins: [...plugins, history()] }),
          undoManager: um,
        }),
      /HistoryPlugin/
    );

    stopSideEffect();
    mb.destroy();
    um.destroy();
    ws.destroy();
    markReached('deferred-delta-atomic-set-and-history-guard');
  }

  // 6k: Round 3 fixes — explicit options.at, COMMAND_OWNER_ANNOTATION boundary insert,
  //     direct tx.text.deleteBackward empty-block fast-path, G1/G2 live draft merge guard,
  //     read-only editor.can(), propose leaf-split carets, h2b positional corrections,
  //     h3 context shrink, h4 block-merging multi-cursor backspace, and UTF-16 emoji delete.
  {
    const ws = makeTestWorkspace();
    const docA = mustDocId('r3-a');
    const docB = mustDocId('r3-b');

    ws.create({
      id: docA,
      initialValue: makeBlocksDoc([
        { id: 'a1', text: 'AAAA' },
        { id: 'a2', text: '' },
      ]),
    });
    ws.create({
      id: docB,
      initialValue: makeBlocksDoc([{ id: 'b1', text: 'BBBB' }]),
    });

    const refusals: MultiBufferEditRefusal[] = [];
    const mb = createMultiBuffer(ws, {
      excerpts: [
        { doc: docA, id: 'ea' },
        { doc: docB, id: 'eb', readOnly: true },
      ],
      onEditRefused: (r) => refusals.push(r),
    });

    // D1: editor.can on read-only excerpt returns false without mutating or refusing.
    mb.editor.update.selection.set({
      anchor: { offset: 2, path: [2, 0] },
      focus: { offset: 2, path: [2, 0] },
      kind: 'text',
    });
    assert.equal(
      mb.editor.can.command(editorCommands.insertText, { text: 'X' }),
      false
    );
    assert.equal(
      mb.editor.can((tx) => {
        tx.text.insert('X');
      }),
      false
    );
    assert.equal(refusals.length, 0);

    // Direct tx.text.deleteBackward at start of Doc B with empty trailing Doc A block refuses!
    mb.editor.update.selection.set({
      anchor: { offset: 0, path: [2, 0] },
      focus: { offset: 0, path: [2, 0] },
      kind: 'text',
    });
    mb.editor.update((tx) => {
      tx.text.deleteBackward();
    });
    assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA', '']);

    // G1: remove a1 + merge across boundary in ONE transaction still refuses!
    refusals.length = 0;
    mb.editor.update((tx) => {
      tx.nodes.remove({ at: [0] });
      tx.nodes.merge({ at: [1] });
    });
    assert.equal(refusals.at(-1)?.reason, 'cross-excerpt-boundary');
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA', '']);

    // G2: insertBreak + deleteBackward inside Doc A in ONE transaction succeeds!
    refusals.length = 0;
    mb.editor.update.selection.set({
      anchor: { offset: 2, path: [0, 0] },
      focus: { offset: 2, path: [0, 0] },
      kind: 'text',
    });
    mb.editor.update((tx) => {
      tx.command(editorCommands.insertBreak);
      tx.command(editorCommands.delete, { direction: 'backward' });
    });
    assert.equal(refusals.length, 0);
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), ['AAAA', '']);

    // Implicit boundary insertNodes with caret in Doc A stays in Doc A (COMMAND_OWNER_ANNOTATION)!
    mb.updateExcerpt('eb', { readOnly: false });
    mb.editor.update.selection.set({
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 0, path: [1, 0] },
      kind: 'text',
    });
    mb.editor.update.nodes.insert({
      children: [{ text: 'AFTER_A2' }],
      id: 'a3',
      type: 'p',
    });
    assert.deepEqual(textsOf(mustEditor(ws, docA).read.value()), [
      'AAAA',
      '',
      'AFTER_A2',
    ]);
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['BBBB']);

    // Explicit options.at on insertText ignores multi-cursor and writes only to targeted doc!
    mb.setSelection(
      SelectionApi.multiRange(
        [
          {
            anchor: { offset: 2, path: [0, 0] },
            focus: { offset: 2, path: [0, 0] },
          },
          {
            anchor: { offset: 2, path: [3, 0] },
            focus: { offset: 2, path: [3, 0] },
          },
        ],
        { primaryIndex: 0 }
      )
    );
    mb.editor.update.text.insert('Z', { at: { offset: 0, path: [0, 0] } });
    assert.equal(textsOf(mustEditor(ws, docA).read.value())[0], 'ZAAAA');
    assert.deepEqual(textsOf(mustEditor(ws, docB).read.value()), ['BBBB']);

    mb.destroy();
    ws.destroy();
    markReached('r3-boundary-can-options-at-and-owner');
  }

  // 6l: Context shrink non-widening (h3) + block-merging multi-cursor backspace (h4) + UTF-16 emoji delete.
  {
    const ws = makeTestWorkspace();
    const docCtx = mustDocId('r3-ctx');

    ws.create({
      id: docCtx,
      initialValue: makeBlocksDoc([
        { id: 'b0', text: 'T0' },
        { id: 'b1', text: 'T1' },
        { id: 'b2', text: 'T2' },
        { id: 'b3', text: 'T3' },
        { id: 'b4', text: 'T4' },
        { id: 'b5', text: 'T5' },
        { id: 'b6', text: 'T6' },
      ]),
    });

    const mbCtx = createMultiBuffer(ws, {
      excerpts: [
        {
          doc: docCtx,
          id: 'ex',
          range: {
            contextAfter: 1,
            contextBefore: 1,
            endBlockId: 'b4',
            kind: 'blocks',
            startBlockId: 'b2',
          },
        },
      ],
    });

    // Visible: b1..b5 (5 blocks). Deleting b4 shrinks core to b2..b3 (visible b1..b4, NOT widening!).
    assert.equal(mbCtx.excerpt('ex')?.blockCount, 5);
    mustEditor(ws, docCtx).update((tx) => {
      tx.nodes.remove({ at: [4] });
    });
    assert.equal(mbCtx.excerpt('ex')?.blockCount, 4);
    assert.deepEqual(textsOf(mbCtx.editor.read.value()), [
      'T1',
      'T2',
      'T3',
      'T5',
    ]);
    mbCtx.destroy();

    // Multi-cursor Backspace merging blocks + UTF-16 surrogate-pair emoji deletion.
    const docMc = mustDocId('r3-mc');

    ws.create({
      id: docMc,
      initialValue: makeBlocksDoc([
        { id: 'm0', text: 'aaaa' },
        { id: 'm1', text: 'bbbb' },
        { id: 'm2', text: 'cc🚀dd' },
        { id: 'm3', text: 'eeee' },
      ]),
    });

    const mbMc = createMultiBuffer(ws, { excerpts: [{ doc: docMc, id: 'e' }] });

    mbMc.setSelection(
      SelectionApi.multiRange(
        [
          {
            anchor: { offset: 0, path: [1, 0] },
            focus: { offset: 0, path: [1, 0] },
          },
          {
            anchor: { offset: 4, path: [2, 0] },
            focus: { offset: 4, path: [2, 0] },
          },
        ],
        { primaryIndex: 0 }
      )
    );
    mbMc.editor.update.text.deleteBackward();
    mbMc.editor.update.text.insert('Z');
    assert.deepEqual(textsOf(mustEditor(ws, docMc).read.value()), [
      'aaaaZbbbb',
      'ccZdd',
      'eeee',
    ]);

    mbMc.destroy();
    ws.destroy();
    markReached('r3-context-shrink-block-merge-and-unicode');
  }
};

const main = async (): Promise<void> => {
  runSumTreeDifferential();
  runProjectionAndCoordinateLaws();
  await runBoundaryAndCrossExcerptLaws();
  await runLensAndAuthoredLaws();
  await runOverlapMultiCursorAndLifecycleLaws();
  await runPanelRegressionWitnesses();

  const expectedWitnesses = [
    'sum-tree-differential',
    'projection-and-coordinates',
    'empty-buffer-refusal',
    'removes-prev-boundary-refusal',
    'direct-update-guard-rollback',
    'cross-excerpt-partition-and-atomic-undo',
    'handle-lens-live-notification',
    'atomic-rollback-on-readonly-lens',
    'authored-propose-offset-alignment',
    'authored-propose-missing-plugin-preflight',
    'canonical-overlap-refusal',
    'multi-cursor-and-sibling-sync',
    'undo-merge-window-coalescing',
    'expand-excerpt-context',
    'foreign-delete-shrink',
    'custom-editor-guards',
    'workspace-destroy-purge',
    'dry-run-can-safety',
    'nested-element-editing',
    'removes-prev-null-selection-and-explicit-at',
    'own-endpoint-delete-shrink',
    'foreign-prefix-shift-and-lens-tighten',
    'unid-neighbor-isolation',
    'propose-point-mapping-and-sync-capture',
    'multi-cursor-selection-remapping',
    'merge-window-intervening-foreign-edit',
    'deferred-delta-atomic-set-and-history-guard',
    'r3-boundary-can-options-at-and-owner',
    'r3-context-shrink-block-merge-and-unicode',
  ];

  for (const w of expectedWitnesses) {
    assertReached(w, reached.has(w));
  }

  console.log(
    `[multibuffer-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${seed}, witnesses=${expectedWitnesses.length})`
  );
};

await main();
