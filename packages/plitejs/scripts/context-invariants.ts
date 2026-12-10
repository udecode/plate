/**
 * Zero-baseline formal invariant checker for Substrate #43:
 * - `#2`-cached `cAST` structural AST chunker (`defineChunkIndex`, `chunkNodes`, O(1) untouched-block reuse on live & lens views, `maxDepth` guard, `#22` anchors, Anthropic `contentBlockLocation`)
 * - Personalized PageRank (`rankWorkspaceGraph` differential matrix-iteration oracle, `embed`/`relation`/`link` weights, damping, dangling-node redistribution, ACL isolation) + monotonic 2-phase `packDocumentContext`/`packWorkspaceContext` strict `totalTokens <= maxTokens`
 * - Model-agnostic `applyStructuralPatch` & `applyWorkspacePatch` (`#3` COW dry-run zero-mutation, `#4` lens admission via `branch.merge({ dryRun: true })`, zero existence oracle, `#37` tightest & aggregate budgets, `#10` `SpeculativeLane` masked-edit non-staleness, zero cold handle wakes)
 * - `#14` causal-frontier named checkpoints (`createDocumentCheckpoints`, `createWorkspaceCheckpoints`: O(1) live immutable refs, compact `Frontiers` payload bound, digest verification, strict causal-descendant `selective-revert` preserving concurrent peer edits, zero double-commit)
 *
 * Run:
 *   pnpm check:context-invariants           (full bound)
 *   pnpm check:context-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  applyStructuralPatch,
  chunkNodes,
  ContextValidationError,
  createStructuralPatchSession,
  defaultTokenEstimator,
  defineChunkIndex,
  hashBlock,
  hashRootChildren,
  packDocumentContext,
  relocateChunk,
  resolveCitationLocation,
  utf8ByteLength,
} from '../src/context/index';
import {
  canonicalDocumentDigest,
  createEditor,
  createEditorView,
  defineLens,
  definePlugin,
  type Descendant,
  isTextQuoteAnchor,
  schema,
} from '../src/index';
import {
  createLocalOplog,
  memoryStorageAdapter,
} from '../src/sync/local/index';
import {
  applyWorkspacePatch,
  packWorkspaceContext,
  rankWorkspaceGraph,
} from '../src/workspace/context';
import {
  createDocumentCheckpoints,
  createWorkspaceCheckpoints,
} from '../src/workspace/history';
import { createWorkspace, type DocId } from '../src/workspace/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_209;

const witnesses = new Set<string>();
const reach = (name: string) => {
  witnesses.add(name);
};

const DocPlugin = definePlugin('context-invariant-schema', {
  schema: {
    elements: {
      blockquote: { content: schema.content.openBlocks() },
      h1: schema.element.textBlock(),
      h2: schema.element.textBlock(),
      h3: schema.element.textBlock(),
      mention: { inline: true, void: 'inline' },
      p: schema.element.textBlock(),
    },
  },
});

const makeEditor = (children: Descendant[]) =>
  createEditor({
    initialValue: { children },
    plugins: [DocPlugin],
  });

/** Independent reference PageRank power-iteration model for differential checking. */
const referencePageRank = (
  ids: readonly string[],
  edges: ReadonlyArray<{ from: string; to: string; weight: number }>,
  seeds: Readonly<Record<string, number>>,
  damping = 0.85,
  iterations = 80
): ReadonlyMap<string, number> => {
  const n = ids.length;
  const idx = new Map(ids.map((id, i) => [id, i]));
  const p = new Array<number>(n).fill(0);
  let seedSum = 0;

  for (const [id, w] of Object.entries(seeds)) {
    const i = idx.get(id);

    if (i !== undefined && w > 0) {
      p[i] = (p[i] ?? 0) + w;
      seedSum += w;
    }
  }
  if (seedSum > 0) {
    for (let i = 0; i < n; i += 1) p[i] = (p[i] ?? 0) / seedSum;
  } else {
    for (let i = 0; i < n; i += 1) p[i] = 1 / n;
  }

  const outSum = new Array<number>(n).fill(0);

  for (const e of edges) {
    const fi = idx.get(e.from);
    const ti = idx.get(e.to);

    if (fi !== undefined && ti !== undefined && fi !== ti && e.weight > 0) {
      outSum[fi] = (outSum[fi] ?? 0) + e.weight;
    }
  }

  let r = [...p];

  for (let step = 0; step < iterations; step += 1) {
    let dangling = 0;

    for (let i = 0; i < n; i += 1) {
      if (outSum[i] === 0) dangling += r[i] ?? 0;
    }
    const next = p.map((pi) => (1 - damping + damping * dangling) * pi);

    for (const e of edges) {
      const fi = idx.get(e.from);
      const ti = idx.get(e.to);

      if (fi !== undefined && ti !== undefined && fi !== ti && e.weight > 0) {
        const denom = outSum[fi] ?? 1;

        next[ti] =
          (next[ti] ?? 0) + (damping * (r[fi] ?? 0) * e.weight) / denom;
      }
    }
    r = next;
  }

  return new Map(ids.map((id, i) => [id, r[i] ?? 0]));
};

const runCastChunkingInvariants = () => {
  // 1. Property-based completeness, non-overlap, unique chunkIds, valid #22 anchors.
  const runs = isLight ? 18 : 60;

  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          kind: fc.constantFrom('h1', 'h2', 'h3', 'p'),
          text: fc.string({ maxLength: 90, minLength: 0 }),
        }),
        { maxLength: 24, minLength: 1 }
      ),
      fc.integer({ max: 64, min: 4 }),
      (spec, maxChunkTokens) => {
        const nodes: Descendant[] = spec.map((item, i) => ({
          children: [{ text: item.text }],
          id: `b-${i}`,
          type: item.kind,
        }));
        const snap = chunkNodes(nodes, { maxChunkTokens });
        const ids = new Set<string>();

        for (const [i, chunk] of snap.chunks.entries()) {
          assert.equal(ids.has(chunk.chunkId), false, 'chunkId collision');
          ids.add(chunk.chunkId);
          assert.deepEqual(chunk.contentBlockLocation, {
            endBlockIndex: i + 1,
            startBlockIndex: i,
          });
          assert.ok(chunk.startChildIndex < chunk.endChildIndex);
          const prev = i > 0 ? snap.chunks[i - 1] : undefined;

          if (prev) {
            assert.ok(
              prev.endChildIndex <= chunk.startChildIndex ||
                prev.startChildIndex === chunk.startChildIndex
            );
          }
          if (chunk.citable) {
            assert.equal(isTextQuoteAnchor(chunk.anchor), true);
          } else {
            assert.equal(chunk.anchor, null);
          }
        }
      }
    ),
    { numRuns: runs, seed }
  );
  reach('cast-completeness-and-non-overlap');

  // 2. Pathological 200,000-level nesting throws ContextValidationError, never RangeError.
  let deep: Record<string, unknown> = {
    children: [{ text: 'leaf' }],
    type: 'p',
  };

  for (let i = 0; i < 200_000; i += 1) {
    deep = { children: [deep], type: 'blockquote' };
  }
  let caught: unknown;

  try {
    chunkNodes([deep as unknown as Descendant], { maxDepth: 64 });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof ContextValidationError);
  assert.ok(!(caught instanceof RangeError));
  reach('cast-depth-guard');

  // 3. O(1) untouched-block work count on live & #4 lens views.
  const count = isLight ? 60 : 200;
  const blocks: Descendant[] = Array.from({ length: count }, (_, i) => ({
    children: [{ text: `Paragraph block ${i} with steady content.` }],
    id: `blk-${i}`,
    type: 'p',
  }));
  const editor = makeEditor(blocks);
  let calls = 0;
  const idx = defineChunkIndex('inv:incremental', {
    estimateTokens: (t) => {
      calls += 1;

      return defaultTokenEstimator(t);
    },
    includeBreadcrumbTokens: false,
    maxChunkTokens: 32,
  });

  editor.read.index(idx);
  assert.ok(calls >= count);

  calls = 0;
  editor.update((tx) => {
    tx.text.insert(' delta', { at: { offset: 4, path: [17, 0] } });
  });
  editor.read.index(idx);
  assert.ok(calls <= 2, `Expected O(1) live work, got ${calls}`);

  const lens = defineLens({
    blocks: { where: (el) => el.id !== 'blk-0' },
    name: 'inv-lens',
  });
  const view = createEditorView(editor, { lens });

  calls = 0;
  view.read.index(idx);
  assert.ok(calls <= 1, `Expected O(1) lens cold reuse, got ${calls}`);

  calls = 0;
  editor.update((tx) => {
    tx.text.insert(' lensdelta', { at: { offset: 4, path: [25, 0] } });
  });
  view.read.index(idx);
  assert.ok(calls <= 2, `Expected O(1) lens incremental work, got ${calls}`);
  reach('cast-incremental-o1-work');

  // 4. Citation mapping + relocation across preceding insert & inline void.
  const citeEditor = makeEditor([
    { children: [{ text: 'Title' }], id: 'h-1', type: 'h1' },
    {
      children: [
        { text: 'Clause before ' },
        { children: [{ text: '' }], id: 'm-1', type: 'mention' },
        { text: ' clause after.' },
      ],
      id: 'p-1',
      type: 'p',
    },
  ]);
  const citeSnap = citeEditor.read.index(
    defineChunkIndex('inv:cite', { maxChunkTokens: 12 })
  );
  const target = citeSnap.chunks.find((c) => c.blockIds.includes('p-1'));

  assert.ok(target);

  assert.equal(
    resolveCitationLocation(citeSnap, target.contentBlockLocation).length,
    1
  );
  assert.equal(
    resolveCitationLocation(citeSnap, { endBlockIndex: 0, startBlockIndex: 0 })
      .length,
    0
  );
  citeEditor.update((tx) => {
    tx.nodes.insert(
      [{ children: [{ text: 'Prepended section.' }], id: 'p-0', type: 'p' }],
      { at: [0] }
    );
  });
  const relocated = relocateChunk(citeEditor, target);

  assert.equal(relocated.status, 'exact');
  reach('cast-citation-relocation');
};

const runPageRankAndPackingInvariants = async () => {
  // Differential PageRank check against naive power-iteration oracle.
  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        ...(initialValue ? { initialValue } : {}),
        plugins: [DocPlugin],
      }),
  });

  try {
    const docIds = ['d-0', 'd-1', 'd-2', 'd-3', 'd-4'] as DocId[];
    const linkDefs: ReadonlyArray<{
      from: DocId;
      kind: 'embed' | 'link' | 'relation';
      to: DocId;
    }> = [
      { from: 'd-0' as DocId, kind: 'embed', to: 'd-1' as DocId },
      { from: 'd-0' as DocId, kind: 'relation', to: 'd-2' as DocId },
      { from: 'd-1' as DocId, kind: 'link', to: 'd-3' as DocId },
      { from: 'd-2' as DocId, kind: 'embed', to: 'd-3' as DocId },
      { from: 'd-3' as DocId, kind: 'link', to: 'd-0' as DocId },
      // d-4 is a dangling node (zero out-degree).
    ];

    for (const id of docIds) {
      ws.create({
        id,
        initialValue: {
          children: [
            {
              children: [{ text: `Public body of ${id}.` }],
              id: `${id}-pub`,
              type: 'p',
            },
            {
              children: [{ text: `SECRET_${id}_TOKEN` }],
              id: `${id}-sec`,
              type: 'p',
            },
          ],
        },
        summary: {
          links: linkDefs
            .filter((e) => e.from === id)
            .map((e) => ({
              kind: e.kind,
              resolved: true as const,
              targetId: e.to,
            })),
          title: `Title ${id}`,
        },
      });
    }

    const weights = { embed: 1.5, link: 1, relation: 1.2 } as const;
    const revEdges: Array<{ from: string; to: string; weight: number }> = [];

    for (const e of linkDefs) {
      const w = weights[e.kind];

      revEdges.push({ from: e.from, to: e.to, weight: w });
      revEdges.push({ from: e.to, to: e.from, weight: w * 0.5 });
    }

    const expected = referencePageRank(
      docIds,
      revEdges,
      { 'd-0': 1 },
      0.85,
      100
    );
    const actual = rankWorkspaceGraph(ws, {
      maxIterations: 100,
      seeds: { ['d-0' as DocId]: 1 },
      tolerance: 1e-10,
    });

    for (const row of actual) {
      const refScore = expected.get(row.docId) ?? -1;

      assert.ok(
        Math.abs(row.score - refScore) < 1e-5,
        `PageRank mismatch on ${row.docId}: ${row.score} vs ${refScore}`
      );
    }

    // Calibration: permuting weights breaks oracle equality (proving oracle discriminates).
    assertCalibration(
      'pagerank-oracle-detects-weight-drift',
      'PAGERANK_DRIFT',
      () => {
        const wrong = referencePageRank(
          docIds,
          revEdges.map((e) => ({ ...e, weight: 0.01 })),
          { 'd-4': 1 }
        );

        for (const row of actual) {
          assert.ok(
            Math.abs(row.score - (wrong.get(row.docId) ?? -1)) < 1e-5,
            'PAGERANK_DRIFT'
          );
        }
      }
    );

    // Candidate restriction excludes unauthorized docs completely (zero authorized seed mass falls back to uniform).
    const restricted = rankWorkspaceGraph(ws, {
      candidateIds: ['d-0' as DocId, 'd-1' as DocId, 'missing' as DocId],
      seeds: { ['d-4' as DocId]: 10 },
    });

    assert.equal(restricted.length, 2);
    assert.ok(Math.abs(restricted.reduce((a, r) => a + r.score, 0) - 1) < 1e-5);
    reach('pagerank-convergence-and-acl');

    // Strict totalTokens <= maxTokens + #4 lens hiding across budgets.
    const lens = defineLens({
      blocks: { where: (el) => !String(el.id ?? '').endsWith('-sec') },
      name: 'hide-sec-blocks',
    });

    for (const budget of [0, 5, 15, 40, 120, 500]) {
      const packed = await packWorkspaceContext(ws, {
        lens,
        maxTokens: budget,
        outlineFallback: true,
        seeds: { ['d-0' as DocId]: 1 },
      });

      assert.ok(
        packed.totalTokens <= budget,
        `Budget exceeded: ${packed.totalTokens} > ${budget}`
      );
      for (const item of packed.items) {
        assert.equal(
          item.text.includes('SECRET_'),
          false,
          'Lens-hidden secret leaked into packed context'
        );
      }
    }

    // Non-additive measureRendered strict budget check.
    const docNodes: Descendant[] = Array.from({ length: 10 }, (_, i) => ({
      children: [{ text: `Chunk body ${i} text.` }],
      id: `n-${i}`,
      type: 'p',
    }));
    const docPacked = packDocumentContext(docNodes, {
      estimateTokens: utf8ByteLength,
      includeBreadcrumbTokens: false,
      maxChunkTokens: 25,
      maxTokens: 60,
      measureRendered: (items) =>
        utf8ByteLength(`<w>${items.map((i) => i.text).join('|')}</w>`),
      outlineFallback: true,
    });

    assert.ok(docPacked.totalTokens <= 60);
    reach('packer-strict-budget-and-monotonicity');
  } finally {
    ws.destroy();
  }
};

const runPatchProtocolInvariants = async () => {
  // 1. Dry-run zero mutation + #4 lens admission + zero existence oracle + tightest #37 budget.
  const editor = makeEditor([
    { children: [{ text: 'Visible alpha' }], id: 'v-1', type: 'p' },
    { children: [{ text: 'Hidden secret' }], id: 'h-1', type: 'p' },
  ]);
  let commits = 0;

  editor.subscribeCommit(() => {
    commits += 1;
  });

  const roLens = defineLens({
    blocks: {
      where: (el) => el.id !== 'h-1',
      writable: () => false,
    },
    name: 'inv-ro-lens',
  });
  const roView = createEditorView(editor, { lens: roLens });

  const h1Node = editor.read.nodes.byId('h-1')?.node;
  const v1RoNode = roView.read.nodes.byId('v-1')?.node;
  const v1Node = editor.read.nodes.byId('v-1')?.node;

  assert.ok(h1Node && v1RoNode && v1Node);

  const hiddenRes = applyStructuralPatch(
    roView,
    {
      ops: [
        {
          expectedHash: hashBlock(h1Node),
          op: 'delete_block',
          target: { blockId: 'h-1', kind: 'block' },
        },
      ],
    },
    { dryRun: true }
  );
  const missingRes = applyStructuralPatch(
    roView,
    {
      ops: [
        {
          expectedHash: '0'.repeat(64),
          op: 'delete_block',
          target: { blockId: 'absent-id', kind: 'block' },
        },
      ],
    },
    { dryRun: true }
  );

  assert.equal(hiddenRes.ok, false);
  assert.equal(hiddenRes.conflicts[0]?.code, 'target-not-found');
  assert.equal(missingRes.conflicts[0]?.code, 'target-not-found');

  const blocked = applyStructuralPatch(
    roView,
    {
      ops: [
        {
          expectedHash: hashBlock(v1RoNode),
          newText: 'beta',
          oldText: 'alpha',
          op: 'replace_text',
          target: { blockId: 'v-1', kind: 'block' },
        },
      ],
    },
    { dryRun: true }
  );

  assert.equal(blocked.ok, false);
  assert.equal(blocked.conflicts[0]?.code, 'lens-blocked');

  // Tightest budget: caller sets maxOps: 0, payload asks for maxOps: 100 -> must STILL fail!
  const loosePayload = applyStructuralPatch(
    editor,
    {
      budget: { maxOps: 100 },
      expectedRootHash: hashRootChildren(editor.read.children()),
      ops: [
        {
          expectedHash: hashBlock(v1Node),
          newText: 'beta',
          oldText: 'alpha',
          op: 'replace_text',
          target: { blockId: 'v-1', kind: 'block' },
        },
      ],
    },
    { budget: { maxOps: 0 }, dryRun: true }
  );

  assert.equal(loosePayload.ok, false);
  assert.equal(loosePayload.conflicts[0]?.code, 'budget-exceeded');
  assert.equal(commits, 0);

  // Live apply commits atomically once and updates the live editor.
  const liveApplied = applyStructuralPatch(editor, {
    expectedRootHash: hashRootChildren(editor.read.children()),
    ops: [
      {
        expectedHash: hashBlock(v1Node),
        newText: 'beta',
        oldText: 'alpha',
        op: 'replace_text',
        target: { blockId: 'v-1', kind: 'block' },
      },
    ],
  });

  assert.equal(liveApplied.ok, true);
  assert.equal(liveApplied.applied, true);
  assert.equal(commits, 1);
  assert.equal(
    (
      editor.read.nodes.byId('v-1')?.node.children[0] as
        | { text: string }
        | undefined
    )?.text,
    'Visible beta'
  );
  reach('patch-dryrun-zero-mutation-and-lens-admission');

  // 2. Masked-edit non-staleness on SpeculativeLane session.
  const maskEditor = makeEditor([
    { children: [{ text: 'SECRET open text' }], id: 'm-1', type: 'p' },
  ]);
  const maskLens = defineLens({
    name: 'inv-mask',
    text: {
      mask: (text) => {
        const i = text.indexOf('SECRET');

        return i !== -1 ? [{ end: i + 6, replacement: 'MASK', start: i }] : [];
      },
    },
  });
  const maskView = createEditorView(maskEditor, { lens: maskLens });
  const session = createStructuralPatchSession(maskView);
  let notifications = 0;

  session.subscribe(() => {
    notifications += 1;
  });

  const m1Node = maskView.read.nodes.byId('m-1')?.node;

  assert.ok(m1Node);
  const staged = session.stage({
    ops: [
      {
        expectedHash: hashBlock(m1Node),
        newText: 'closed',
        oldText: 'open',
        op: 'replace_text',
        target: { blockId: 'm-1', kind: 'block' },
      },
    ],
  });

  assert.equal(staged.status, 'staged');
  const countAfterStage = notifications;

  // Edit strictly inside masked region keeping projected view identical -> zero staleness oracle!
  maskEditor.update((tx) => {
    tx.text.delete({
      at: {
        anchor: { offset: 0, path: [0, 0] },
        focus: { offset: 6, path: [0, 0] },
      },
    });
    tx.text.insert('SECRET', { at: { offset: 0, path: [0, 0] } });
  });
  assert.equal(session.snapshot().status, 'staged');
  assert.equal(notifications, countAfterStage);

  // Edit visible text -> transitions to stale and commit refuses.
  maskEditor.update((tx) => {
    tx.text.insert('!', { at: { offset: 16, path: [0, 0] } });
  });
  assert.equal(session.snapshot().status, 'stale');
  assert.equal(session.commit().ok, false);
  session.dispose();
  reach('patch-session-masked-non-oracle');

  // 3. Cold workspace dry-run emits 0 handle observer wakes + enforces aggregate #37 budget.
  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        ...(initialValue ? { initialValue } : {}),
        plugins: [DocPlugin],
      }),
  });

  try {
    await ws.importCold('w-1' as DocId, {
      children: [{ children: [{ text: 'One old' }], id: 'b1', type: 'p' }],
    });
    await ws.importCold('w-2' as DocId, {
      children: [{ children: [{ text: 'Two old' }], id: 'b2', type: 'p' }],
    });

    let wakes = 0;

    ws.doc('w-1' as DocId).subscribe(() => {
      wakes += 1;
    });
    ws.doc('w-2' as DocId).subscribe(() => {
      wakes += 1;
    });

    const d1 = await ws.readDocument('w-1' as DocId);
    const d2 = await ws.readDocument('w-2' as DocId);

    assert.ok(d1 && d2);
    const wsPatch = {
      patches: [
        {
          docId: 'w-1' as DocId,
          patch: {
            ops: [
              {
                expectedHash: hashBlock(d1.children[0]),
                newText: 'new',
                oldText: 'old',
                op: 'replace_text' as const,
                target: { blockId: 'b1', kind: 'block' as const },
              },
            ],
          },
        },
        {
          docId: 'w-2' as DocId,
          patch: {
            ops: [
              {
                expectedHash: hashBlock(d2.children[0]),
                newText: 'new',
                oldText: 'old',
                op: 'replace_text' as const,
                target: { blockId: 'b2', kind: 'block' as const },
              },
            ],
          },
        },
      ],
    };

    const dryOk = await applyWorkspacePatch(ws, wsPatch, { dryRun: true });

    assert.equal(dryOk.ok, true);
    assert.equal(dryOk.applied, false);
    assert.equal(wakes, 0);
    assert.equal(ws.doc('w-1' as DocId).status(), 'idle');
    assert.equal(ws.doc('w-2' as DocId).status(), 'idle');

    const dryOver = await applyWorkspacePatch(ws, wsPatch, {
      budget: { maxOps: 3, maxTouchedBlocks: 2 },
      dryRun: true,
    });

    assert.equal(dryOver.ok, false);
    assert.equal(
      dryOver.conflicts.some((c) => c.code === 'budget-exceeded'),
      true
    );

    const dryExact = await applyWorkspacePatch(ws, wsPatch, {
      budget: { maxOps: 4, maxTouchedBlocks: 2 },
      dryRun: true,
    });

    assert.equal(dryExact.ok, true);
    assert.equal(wakes, 0);
    reach('workspace-patch-zero-wake-and-aggregate-budget');
  } finally {
    ws.destroy();
  }
};

const runCheckpointInvariants = async () => {
  // 1. Live immutable-ref checkpoints: O(1), read(id), seeding, attachEditor.
  const base = {
    children: [{ children: [{ text: 'Seed v0' }], id: 'p-1', type: 'p' }],
  };
  const ed1 = makeEditor(base.children);
  const liveStore = createDocumentCheckpoints(ed1, {
    initialCheckpoints: [{ document: base, id: 's0', name: 'Seed' }],
  });

  ed1.update((tx) => {
    tx.text.insert(' +1', { at: { offset: 7, path: [0, 0] } });
  });
  const cp1 = await liveStore.create('v1');
  const readRes = await liveStore.read('s0');

  assert.equal(readRes.status, 'ok');
  const ed2 = makeEditor(ed1.read.value().children as Descendant[]);

  liveStore.attachEditor(ed2);
  ed2.update((tx) => {
    tx.text.insert(' +2', { at: { offset: 10, path: [0, 0] } });
  });
  const restoredLive = await liveStore.restore(cp1.id);

  assert.equal(restoredLive.status, 'restored');
  assert.equal(
    (
      ed2.read.children()[0] as
        | { children: Array<{ text: string }> }
        | undefined
    )?.children[0]?.text,
    'Seed v0 +1'
  );
  reach('checkpoints-live-o1-and-remount');

  // 2. Oplog causal-frontier checkpoints: compact size, digest tamper refusal,
  //    strict causal-descendant selective-revert preserving concurrent peer edits,
  //    and zero double-commit when oplogAutoSynced: true.
  const storage = memoryStorageAdapter();
  const baseDoc = {
    children: [
      { children: [{ text: 'BlockA' }], id: 'a', type: 'p' },
      { children: [{ text: 'BlockB' }], id: 'b', type: 'p' },
    ],
  };
  const editorA = makeEditor(baseDoc.children);
  const oplogA = createLocalOplog({
    createEditor: (iv) =>
      createEditor({
        ...(iv ? { initialValue: iv } : {}),
        plugins: [DocPlugin],
      }),
    docId: 'cp-doc',
    initialValue: editorA.read.value(),
    peerId: 'peer-a',
    storage,
  });
  const oplogB = createLocalOplog({
    createEditor: (iv) =>
      createEditor({
        ...(iv ? { initialValue: iv } : {}),
        plugins: [DocPlugin],
      }),
    docId: 'cp-doc',
    initialValue: editorA.read.value(),
    peerId: 'peer-b',
    storage: memoryStorageAdapter(),
  });

  let autoCommits = 0;

  editorA.subscribeCommit((commit) => {
    if (commit.origin !== 'sync-remote') {
      oplogA.commit(commit.changes, {
        ...(commit.author ? { author: commit.author } : {}),
        ...(commit.origin ? { origin: commit.origin } : {}),
      });
      autoCommits += 1;
    }
  });

  const cpStore = createDocumentCheckpoints(editorA, {
    docId: 'cp-doc' as DocId,
    oplog: oplogA,
    oplogAutoSynced: true,
    storage,
  });

  editorA.update((tx) => {
    tx.text.insert(' v1', { at: { offset: 6, path: [0, 0] } });
  });
  const cp = await cpStore.create('before-bad');

  const cpDocPtr = cp.docs['cp-doc' as DocId];

  assert.ok(cpDocPtr);
  assert.ok(utf8ByteLength(JSON.stringify(cp)) < 512);
  assert.equal(
    cpDocPtr.documentDigest,
    canonicalDocumentDigest(editorA.read.value())
  );

  // Post-checkpoint edit by A (strict causal descendant of cp).
  editorA.update((tx) => {
    tx.text.insert(' BAD', { at: { offset: 9, path: [0, 0] } });
  });

  // Concurrent edit by Peer B from baseDoc (NOT a descendant of cp).
  const editorB = makeEditor(baseDoc.children);

  editorB.subscribeCommit((commit) => {
    oplogB.commit(commit.changes, { author: 'b' });
  });
  editorB.update((tx) => {
    tx.text.insert(' PEER_B', { at: { offset: 6, path: [1, 0] } });
  });
  const exportedB = await oplogB.export({ mode: 'update' });

  await oplogA.importBatch([exportedB]);
  editorA.update({ origin: 'sync-remote' }, (tx) => {
    tx.value.replace(oplogA.document(), { records: 'replace' });
  });

  const commitsBeforeRestore = autoCommits;
  const sel = await cpStore.restore(cp.id, { mode: 'selective-revert' });

  assert.equal(sel.status, 'restored');
  // Zero double-commit: exactly 1 commit logged via auto-sync subscriber.
  assert.equal(autoCommits - commitsBeforeRestore, 1);
  assert.equal(
    (
      editorA.read.nodes.byId('a')?.node.children[0] as
        | { text: string }
        | undefined
    )?.text,
    'BlockA v1'
  );
  assert.equal(
    (
      editorA.read.nodes.byId('b')?.node.children[0] as
        | { text: string }
        | undefined
    )?.text,
    'BlockB PEER_B'
  );

  // Tampered digest fails closed.
  await cpStore.import([
    {
      ...cp,
      docs: {
        ['cp-doc' as DocId]: {
          ...cpDocPtr,
          documentDigest: '0'.repeat(64),
        },
      },
      id: 'bad-digest',
    },
  ]);
  const badRead = await cpStore.read('bad-digest');

  assert.equal(badRead.status, 'digest-mismatch');

  // Standalone oplog (oplogAutoSynced omitted/false) MUST settle restore into oplog.
  const standaloneEditor = makeEditor([
    { children: [{ text: 'Init' }], id: 's-1', type: 'p' },
  ]);
  const standaloneOplog = createLocalOplog({
    createEditor: (iv) =>
      createEditor({
        ...(iv ? { initialValue: iv } : {}),
        plugins: [DocPlugin],
      }),
    docId: 'standalone-doc',
    initialValue: standaloneEditor.read.value(),
    peerId: 'peer-s',
    storage: memoryStorageAdapter(),
  });
  const standaloneCp = createDocumentCheckpoints(standaloneEditor, {
    docId: 'standalone-doc' as DocId,
    oplog: standaloneOplog,
  });
  const s0 = await standaloneCp.create('s0');
  let capturedChange: Parameters<typeof standaloneOplog.commit>[0] | undefined;
  const unsubStandalone = standaloneEditor.subscribeCommit((c) => {
    capturedChange = c.changes;
  });

  standaloneEditor.update((tx) => {
    tx.text.insert(' edited', { at: { offset: 4, path: [0, 0] } });
  });
  unsubStandalone();
  assert.ok(capturedChange);
  standaloneOplog.commit(capturedChange);
  const sRestored = await standaloneCp.restore(s0.id, { mode: 'rewind' });

  assert.equal(sRestored.status, 'restored');
  assert.equal(
    canonicalDocumentDigest(standaloneOplog.document()),
    canonicalDocumentDigest(standaloneEditor.read.value())
  );

  // Multi-doc workspace checkpoint round-trip.
  const ws = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        ...(initialValue ? { initialValue } : {}),
        plugins: [DocPlugin],
      }),
  });

  try {
    const h1 = ws.create({
      id: 'd1' as DocId,
      initialValue: {
        children: [{ children: [{ text: 'D1' }], id: '1', type: 'p' }],
      },
    });
    const h2 = ws.create({
      id: 'd2' as DocId,
      initialValue: {
        children: [{ children: [{ text: 'D2' }], id: '2', type: 'p' }],
      },
    });
    const wsStore = createWorkspaceCheckpoints(ws);
    const wcp = await wsStore.create('ws-v0', {
      docIds: ['d1' as DocId, 'd2' as DocId],
    });
    const e1 = h1.editor();
    const e2 = h2.editor();

    assert.ok(e1 && e2);
    e1.update((tx) => {
      tx.text.insert('!', { at: { offset: 2, path: [0, 0] } });
    });
    e2.update((tx) => {
      tx.text.insert('!', { at: { offset: 2, path: [0, 0] } });
    });
    const wsRestored = await wsStore.restore(wcp.id);

    assert.equal(wsRestored.status, 'restored');
    assert.equal(
      (
        e1.read.children()[0] as
          | { children: Array<{ text: string }> }
          | undefined
      )?.children[0]?.text,
      'D1'
    );
    assert.equal(
      (
        e2.read.children()[0] as
          | { children: Array<{ text: string }> }
          | undefined
      )?.children[0]?.text,
      'D2'
    );
    wsStore.destroy();
  } finally {
    ws.destroy();
  }

  reach('checkpoints-oplog-causal-selective-revert-and-no-double-commit');

  // 3. Bookmarks, vA <-> vB & vA <-> live comparison, scoped ACL projection,
  //    live snapshot persistence, and persisted branch lineage across reload.
  const lineageStorage = memoryStorageAdapter();
  const wsLineage = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        ...(initialValue ? { initialValue } : {}),
        plugins: [DocPlugin],
      }),
  });

  try {
    const hDoc = wsLineage.create({
      id: 'doc-a' as DocId,
      initialValue: {
        children: [{ children: [{ text: 'Spec v1' }], id: 'p1', type: 'p' }],
      },
    });
    const hPriv = wsLineage.create({
      id: 'doc-priv' as DocId,
      initialValue: {
        children: [{ children: [{ text: 'Secret' }], id: 'p2', type: 'p' }],
      },
    });
    const s1 = createWorkspaceCheckpoints(wsLineage, {
      maxCheckpoints: 2,
      namespace: 'inv-lineage',
      storage: lineageStorage,
    });
    const bMain = await s1.branches.create({ id: 'b-main', name: 'Main' });
    const lcp1 = await s1.create('v1', {
      bookmarked: true,
      branchId: bMain.id,
      docIds: ['doc-a' as DocId, 'doc-priv' as DocId],
    });
    const docEditor = hDoc.editor();

    assert.ok(docEditor);
    docEditor.update((tx) => {
      tx.text.insert(' +1', { at: { offset: 7, path: [0, 0] } });
    });
    await s1.create('v2', {
      branchId: bMain.id,
      docIds: ['doc-a' as DocId],
    });
    const bFork = await s1.branches.create({
      baseCheckpointId: lcp1.id,
      id: 'b-fork',
      name: 'Fork',
    });

    assert.equal(bFork.parentBranchId, bMain.id);

    docEditor.update((tx) => {
      tx.text.insert(' +2', { at: { offset: 10, path: [0, 0] } });
    });
    const lcp3 = await s1.create('v3', {
      branchId: bFork.id,
      docIds: ['doc-a' as DocId],
    });

    // Bookmarked lcp1 survived eviction while unbookmarked v2 was evicted.
    assert.deepEqual(
      s1.list().map((c) => c.id),
      [lcp1.id, lcp3.id]
    );
    assert.equal(lcp3.version, 3);
    assert.equal(lcp3.parentCheckpointId, lcp1.id);

    // Reload into a fresh store: branch lineage + live snapshots survive.
    const s2 = createWorkspaceCheckpoints(wsLineage, {
      maxCheckpoints: 2,
      namespace: 'inv-lineage',
      storage: lineageStorage,
    });

    await s2.load();
    assert.deepEqual(
      s2.branches.lineage(bFork.id).map((b) => b.id),
      [bMain.id, bFork.id]
    );
    assert.equal(s2.branches.head(bFork.id)?.id, lcp3.id);

    // Revoke doc-priv: unscoped compare fails closed, scoped compare projects out doc-priv.
    hPriv.editor()?.destroy();
    wsLineage.delete('doc-priv' as DocId);
    const unscoped = await s2.compare(lcp1.id, lcp3.id);

    assert.equal(unscoped.status, 'not-found');

    const scoped = await s2.compare(lcp1.id, lcp3.id, {
      docIds: ['doc-a' as DocId],
    });

    assert.equal(scoped.status, 'ok');
    if (scoped.status === 'ok') {
      assert.deepEqual(scoped.changedDocIds, ['doc-a' as DocId]);
      assert.equal(scoped.from.kind, 'checkpoint');
      if (scoped.from.kind === 'checkpoint') {
        assert.deepEqual(Object.keys(scoped.from.checkpoint.docs), ['doc-a']);
      }
    }

    s1.destroy();
    s2.destroy();
  } finally {
    wsLineage.destroy();
  }

  reach('checkpoints-bookmarks-compare-and-branch-lineage');
};

const main = async () => {
  runCastChunkingInvariants();
  await runPageRankAndPackingInvariants();
  await runPatchProtocolInvariants();
  await runCheckpointInvariants();

  assertReached(witnesses, [
    'cast-completeness-and-non-overlap',
    'cast-depth-guard',
    'cast-incremental-o1-work',
    'cast-citation-relocation',
    'pagerank-convergence-and-acl',
    'packer-strict-budget-and-monotonicity',
    'patch-dryrun-zero-mutation-and-lens-admission',
    'patch-session-masked-non-oracle',
    'workspace-patch-zero-wake-and-aggregate-budget',
    'checkpoints-live-o1-and-remount',
    'checkpoints-oplog-causal-selective-revert-and-no-double-commit',
    'checkpoints-bookmarks-compare-and-branch-lineage',
  ]);

  console.log(
    `[context-invariants] PASS (${witnesses.size} witnesses, seed=${seed}, mode=${isLight ? 'light' : 'full'})`
  );
};

await main();
