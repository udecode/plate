/**
 * Zero-baseline formal invariant checker for `plitejs/workspace` (Substrate #6).
 *
 * Run:
 *   pnpm check:workspace-invariants           (full bound)
 *   pnpm check:workspace-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  createEditor,
  defineLens,
  definePlugin,
  defineRecordSet,
  type EditorDocumentValue,
  property,
} from '../src';
import { history } from '../src/history';
import {
  createWorkspace,
  defineWorkspaceIndex,
  type DocId,
  formatDocUrl,
  isDocUrl,
  isValidDocId,
  parseDocId,
  parseDocUrl,
} from '../src/workspace';
import { createWorkspaceBranch } from '../src/workspace/history';
import {
  createWorkspaceSyncServer,
  loopbackWorkspaceTransport,
} from '../src/workspace/server';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_204;

const mustDocId = (raw: string): DocId => {
  const parsed = parseDocId(raw);

  assert.ok(parsed !== null, `Expected valid docId: ${raw}`);

  return parsed;
};

const mustDefined = <T>(value: T | null | undefined, label: string): T => {
  assert.ok(value !== null && value !== undefined, `Expected defined ${label}`);

  return value;
};

const makeBlocksDoc = (
  blocks: ReadonlyArray<
    Readonly<{ id: string; secret?: boolean; text: string }>
  >
): EditorDocumentValue => ({
  children: blocks.map((b) => ({
    children: [{ text: b.text }],
    id: b.id,
    ...(b.secret ? { secret: true } : {}),
    type: 'p',
  })),
});

const checkUrlGrammarRoundTrip = () => {
  const docIdArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,24}$/);
  const segmentArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,16}$/);

  fc.assert(
    fc.property(
      docIdArb,
      fc.option(segmentArb, { nil: undefined }),
      fc.option(segmentArb, { nil: undefined }),
      (rawId, root, blockId) => {
        const id = parseDocId(rawId);

        assert.ok(id !== null && isValidDocId(id));
        const url = formatDocUrl({
          id,
          ...(root !== undefined ? { root } : {}),
          ...(blockId !== undefined ? { blockId } : {}),
        });

        assert.equal(isDocUrl(url), true);
        assert.equal(formatDocUrl(url), url);
        const parsed = parseDocUrl(url);

        assert.deepEqual(parsed, {
          id,
          ...(root !== undefined ? { root } : {}),
          ...(blockId !== undefined ? { blockId } : {}),
        });
      }
    ),
    { numRuns: isLight ? 80 : 300, seed }
  );

  const malformed = [
    '',
    '../etc/passwd',
    '__proto__',
    'constructor',
    'prototype',
    'https://platejs.org/doc/a',
    'doc://',
    'doc://../a',
    'doc://a/b',
    'doc://a?other=1',
    'doc://a?root=main&extra=2',
    'doc://a#one#two',
    'doc://a\u0000b',
  ];

  for (const bad of malformed) {
    assert.equal(parseDocUrl(bad), null, `Must reject malformed URL: ${bad}`);
  }
  console.log('[workspace-invariants] PASS url-grammar-roundtrip');
};

const checkEarlyCutoffAndBucketScaling = () => {
  const docCount = isLight ? 300 : 1200;
  const ws = createWorkspace({
    createEditor: ({ docId, initialValue }) =>
      createEditor({
        id: docId,
        initialValue:
          initialValue ?? makeBlocksDoc([{ id: 'p-1', text: 'seed' }]),
      }),
    maxOpenDocs: 16,
  });

  const DocsByTag = defineWorkspaceIndex('inv-docs-by-tag', {
    from: 'docs',
    keys: (summary) => summary.tags,
  });
  const TagSummaryCount = defineWorkspaceIndex('inv-tag-count', {
    compute: (ctx, tag: string) => ctx.index(DocsByTag, tag).length,
    keyed: true,
  });

  for (let i = 0; i < docCount; i += 1) {
    ws.create({
      id: mustDocId(`scale-${i}`),
      initialValue: makeBlocksDoc([{ id: 'p-1', text: `body ${i}` }]),
      summary: {
        collection: 'note',
        tags: [`bucket-${i % 10}`],
        title: `Note ${i}`,
      },
    });
  }

  assert.equal(ws.readIndex(TagSummaryCount, 'bucket-0'), docCount / 10);

  const statsReader = (
    ws as unknown as {
      __workStats: () => Readonly<{
        graphRecomputes: number;
        indexComputes: number;
      }>;
    }
  ).__workStats;

  const targetId = mustDocId(`scale-${docCount - 1}`);
  const targetHandle = ws.doc(targetId);

  assert.equal(targetHandle.status(), 'ready');
  const targetEditor = mustDefined(targetHandle.editor(), 'targetEditor');
  const beforeProse = statsReader();

  let commitsDuringProse = 0;
  const stopSub = ws.subscribe(() => {
    commitsDuringProse += 1;
  });

  for (let i = 0; i < 20; i += 1) {
    targetEditor.update((tx) => {
      tx.text.insert(` x${i}`, { at: { offset: 0, path: [0, 0] } });
    });
  }
  stopSub();

  const afterProse = statsReader();

  assert.equal(
    commitsDuringProse,
    0,
    'Prose edits must emit 0 WorkspaceCommits'
  );
  assert.equal(
    afterProse.graphRecomputes,
    beforeProse.graphRecomputes,
    'Prose edits must trigger 0 graph recomputations'
  );
  assert.equal(
    afterProse.indexComputes,
    beforeProse.indexComputes,
    'Prose edits must trigger 0 summary-index recomputations'
  );

  // Add one new doc in bucket-1 and assert O(delta): 1 graph recompute, bucket-0 untouched!
  const beforeAdd = statsReader();

  ws.create({
    id: mustDocId('scale-extra'),
    initialValue: makeBlocksDoc([{ id: 'p-1', text: 'extra' }]),
    summary: { tags: ['bucket-1'], title: 'Extra' },
  });
  assert.equal(ws.readIndex(TagSummaryCount, 'bucket-0'), docCount / 10);
  assert.equal(ws.readIndex(TagSummaryCount, 'bucket-1'), docCount / 10 + 1);
  const afterAdd = statsReader();

  assert.equal(
    afterAdd.graphRecomputes - beforeAdd.graphRecomputes,
    1,
    'Single doc add must recompute exactly 1 doc in graph'
  );
  assert.equal(
    afterAdd.indexComputes - beforeAdd.indexComputes,
    1,
    'Only the affected bucket-1 keyed index should recompute (bucket-0 stays clean)'
  );

  ws.destroy();
  console.log('[workspace-invariants] PASS early-cutoff-and-bucket-scaling');
};

const checkCommitGroupAtomicity = () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z]{1,8}$/),
      fc.stringMatching(/^[a-z]{1,8}$/),
      fc.boolean(),
      (editA, editB, injectConflictOnB) => {
        const ws = createWorkspace({
          createEditor: ({ docId, initialValue }) =>
            createEditor({
              id: docId,
              initialValue:
                initialValue ?? makeBlocksDoc([{ id: 'p-1', text: 'base' }]),
              plugins: [history()],
            }),
        });
        const idA = mustDocId('cg-a');
        const idB = mustDocId('cg-b');
        const hA = ws.create({
          id: idA,
          initialValue: makeBlocksDoc([{ id: 'p-1', text: 'baseA' }]),
          summary: { title: 'A' },
        });
        const hB = ws.create({
          id: idB,
          initialValue: makeBlocksDoc([{ id: 'p-1', text: 'baseB' }]),
          summary: { title: 'B' },
        });

        const edA = mustDefined(hA.editor(), 'edA');
        const edB = mustDefined(hB.editor(), 'edB');
        const keyBeforeA = edA.key([0]);

        const wb = createWorkspaceBranch(ws);
        const sA = wb.doc(idA);
        const sB = wb.doc(idB);

        // StagedDoc must never expose direct settlement escapes.
        assert.equal('merge' in (sA as unknown as object), false);
        assert.equal('rebase' in (sA as unknown as object), false);

        sA.update((tx) => {
          tx.text.insert(editA, { at: { offset: 5, path: [0, 0] } });
        });
        sB.update((tx) => {
          tx.text.delete({
            at: {
              anchor: { offset: 0, path: [0, 0] },
              focus: { offset: 5, path: [0, 0] },
            },
          });
          tx.text.insert(`BR_${editB}`, { at: { offset: 0, path: [0, 0] } });
        });

        if (injectConflictOnB) {
          edB.update((tx) => {
            tx.text.delete({
              at: {
                anchor: { offset: 0, path: [0, 0] },
                focus: { offset: 5, path: [0, 0] },
              },
            });
            tx.text.insert('LIVE_CONFLICT', {
              at: { offset: 0, path: [0, 0] },
            });
          });

          const res = wb.merge();

          assert.equal(res.status, 'conflict');
          const textA = (
            edA.read.value().children[0] as { children: [{ text: string }] }
          ).children[0].text;

          assert.equal(
            textA,
            'baseA',
            'Doc A must stay completely untouched when Doc B conflicts'
          );
        } else {
          let sawTornState = false;

          edA.subscribeCommit(() => {
            const textA = (
              edA.read.value().children[0] as { children: [{ text: string }] }
            ).children[0].text;
            const textB = (
              edB.read.value().children[0] as { children: [{ text: string }] }
            ).children[0].text;

            if (textA !== `baseA${editA}` || textB !== `BR_${editB}`) {
              sawTornState = true;
            }
          });

          const res = wb.merge();

          assert.equal(res.status, 'merged');
          assert.equal(
            sawTornState,
            false,
            'Commit subscriber on Doc A must NEVER observe torn state (new A + old B)'
          );
        }
        assert.equal(edA.key([0]), keyBeforeA);

        wb.destroy();
        ws.destroy();
      }
    ),
    { numRuns: isLight ? 40 : 120, seed }
  );
  console.log(
    '[workspace-invariants] PASS commit-group-atomicity-and-zero-torn-state'
  );
};

const checkShapeAclAndLensWireNonInterference = async () => {
  const ItemsSet = defineRecordSet('items', {
    fields: {
      note: property.string(),
      secretScore: {
        acl: { scopeTags: ['admin'] },
        property: property.number(),
      },
    },
    mutable: true,
  });
  const ItemsPlugin = definePlugin('itemsPlugin', {
    schema: { records: { items: ItemsSet } },
  });

  const restrictedLens = defineLens({
    blocks: {
      where: (b) => (b as Readonly<{ secret?: boolean }>).secret !== true,
    },
    scopeTags: ['public'],
  });

  const docId = mustDocId('acl-doc-1');
  const secretDocId = mustDocId('acl-secret-2');

  const server = createWorkspaceSyncServer({
    authorize: (req) => ({
      access: (id) =>
        id === secretDocId && req.actor !== 'admin' ? 'none' : 'edit',
      actor: req.actor,
      lens: () => (req.actor === 'guest' ? restrictedLens : null),
      projectSummary: (summary) => {
        if (req.actor === 'admin') return summary;
        const { salary: _s, ...rest } = summary.properties;

        return { ...summary, properties: rest };
      },
      projectionKey: req.actor,
    }),
    createEditor: ({ docId: id, initialValue }) =>
      createEditor({
        id,
        initialValue:
          initialValue ?? makeBlocksDoc([{ id: 'p1', text: 'init' }]),
        plugins: [ItemsPlugin],
      }),
  });

  server.createDoc({
    id: docId,
    initialValue: {
      children: [
        { children: [{ text: 'Visible A' }], id: 'b-vis', type: 'p' },
        {
          children: [{ text: 'SECRET_TOKEN_XYZ' }],
          id: 'b-sec',
          secret: true,
          type: 'p',
        },
      ],
      records: {
        items: {
          r1: { note: 'v1', secretScore: 42 },
        },
      },
    },
    summary: {
      properties: { publicFlag: true, salary: 750_000 },
      title: 'Shared',
    },
  });

  server.createDoc({
    id: secretDocId,
    initialValue: makeBlocksDoc([{ id: 's1', text: 'Hidden doc' }]),
    summary: { properties: { publicFlag: true }, title: 'Hidden' },
  });

  const guestWs = createWorkspace({
    createEditor: ({ docId: id, initialValue }) =>
      createEditor({ id, initialValue, plugins: [ItemsPlugin] }),
    transport: loopbackWorkspaceTransport(server, { actor: 'guest' }),
  });

  // 1. Probing stripped summary field MUST match 0 docs.
  const probeSub = guestWs.subscribeShape({
    where: { field: 'properties.salary', op: 'gt', value: 1 },
  });

  await probeSub.whenLive();
  assert.equal(probeSub.docs().length, 0);

  // 2. General shape never returns unauthorized doc.
  const allSub = guestWs.subscribeShape({});

  await allSub.whenLive();
  assert.deepEqual(
    allSub.docs().map((d) => d.id),
    [docId]
  );

  // 3. Hydrated lens view never receives hidden block or hidden record field.
  const h = await guestWs.open(docId);

  assert.equal(h.status(), 'ready');
  const guestEditor = mustDefined(h.editor(), 'guestEditor');
  const guestJson = JSON.stringify(guestEditor.read.value());

  assert.equal(guestJson.includes('SECRET_TOKEN_XYZ'), false);
  assert.equal(guestJson.includes('secretScore'), false);

  // 4. Sequential mutable record patches from lens peer preserve hidden secretScore
  // and emit distinct writeIds (verifying lens-change-lift.ts fix!).
  guestEditor.update((tx) => {
    tx.records.patch(ItemsSet, 'r1', { set: { note: 'v2' } });
  });
  guestEditor.update((tx) => {
    tx.records.patch(ItemsSet, 'r1', { set: { note: 'v3' } });
  });

  const canonical = mustDefined(
    server.getDocument(docId),
    'canonicalDoc'
  ).document;
  const canonicalJson = JSON.stringify(canonical);

  assert.equal(canonicalJson.includes('SECRET_TOKEN_XYZ'), true);
  assert.equal(
    (
      canonical.records?.items as Record<
        string,
        { note: string; secretScore: number }
      >
    )?.r1?.note,
    'v3'
  );
  assert.equal(
    (
      canonical.records?.items as Record<
        string,
        { note: string; secretScore: number }
      >
    )?.r1?.secretScore,
    42
  );

  // 5. Revocation purges guest handle cleanly.
  const peerId = mustDefined(server.listPeerIds()[0], 'peerId');

  server.updateGrant(peerId, {
    access: () => 'none',
    actor: 'guest',
    projectionKey: 'revoked',
  });
  await allSub.whenLive();
  assert.equal(h.status(), 'unavailable');
  assert.equal(h.editor(), null);
  assert.equal(h.summary(), null);
  assert.equal(allSub.docs().length, 0);

  probeSub.close();
  allSub.close();
  guestWs.destroy();
  server.destroy();
  console.log(
    '[workspace-invariants] PASS shape-acl-and-lens-wire-non-interference'
  );
};

const checkLruRetentionSafety = () => {
  const ws = createWorkspace({
    createEditor: ({ docId, initialValue }) =>
      createEditor({
        id: docId,
        initialValue:
          initialValue ?? makeBlocksDoc([{ id: 'p-1', text: docId }]),
      }),
    maxOpenDocs: 3,
  });

  const ids = Array.from({ length: 12 }, (_, i) => mustDocId(`lru-${i}`));
  const pinnedReleases: Array<() => void> = [];

  for (let i = 0; i < ids.length; i += 1) {
    const id = mustDefined(ids[i], `lruId-${i}`);
    const h = ws.create({
      id,
      initialValue: makeBlocksDoc([{ id: 'p-1', text: `doc ${i}` }]),
      summary: { title: `LRU ${i}` },
    });

    if (i === 0 || i === 1) {
      pinnedReleases.push(h.retain());
    }
  }

  // Pinned handles 0 and 1 MUST stay ready; total hydrated handles <= maxOpenDocs (3).
  assert.equal(ws.doc(mustDefined(ids[0], 'id0')).status(), 'ready');
  assert.equal(ws.doc(mustDefined(ids[1], 'id1')).status(), 'ready');
  const readyCount = ids.filter((id) => ws.doc(id).status() === 'ready').length;

  assert.ok(readyCount <= 3, `Expected <= 3 ready handles, got ${readyCount}`);
  // All 12 summaries remain queryable in workspace.list() despite eviction.
  assert.equal(ws.list().length, 12);

  for (const rel of pinnedReleases) rel();
  ws.destroy();
  console.log('[workspace-invariants] PASS lru-eviction-and-retention-safety');
};

const checkAliasDeterminism = () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          id: fc.integer({ max: 99, min: 1 }).map((n) => `a-${n}`),
          title: fc.constantFrom('Alpha', 'alpha ', 'Beta', 'Γαμμα'),
        }),
        { maxLength: 10, minLength: 2 }
      ),
      (specs) => {
        const deduped = new Map<string, string>();

        for (const s of specs) deduped.set(s.id, s.title);
        const forward = [...deduped.entries()];
        const reverse = [...forward].reverse();

        const build = (entries: ReadonlyArray<[string, string]>) => {
          const ws = createWorkspace({
            createEditor: ({ docId, initialValue }) =>
              createEditor({
                id: docId,
                initialValue:
                  initialValue ?? makeBlocksDoc([{ id: 'p-1', text: '' }]),
              }),
          });

          for (const [id, title] of entries) {
            ws.create({
              id: mustDocId(id),
              initialValue: makeBlocksDoc([{ id: 'p-1', text: title }]),
              summary: { title },
            });
          }

          return ws;
        };

        const ws1 = build(forward);
        const ws2 = build(reverse);

        for (const q of ['alpha', 'ALPHA', 'Beta', 'Γαμμα', 'missing']) {
          assert.deepEqual(
            ws1.graph.resolveAlias(q),
            ws2.graph.resolveAlias(q),
            `Alias resolution for "${q}" must be insertion-order independent`
          );
        }

        ws1.destroy();
        ws2.destroy();
      }
    ),
    { numRuns: isLight ? 40 : 120, seed }
  );
  console.log(
    '[workspace-invariants] PASS alias-determinism-and-dynamic-unresolved'
  );
};

const checkOracleGapBoundaries = () => {
  // 1. Nested custom field filter (`shape-filter.ts:23,246`), mixed edge-kind filtering (`graph.ts:33`),
  //    exact cycle maxDepth (`graph.ts:632`), local shape removal notification (`workspace.ts:660`),
  //    and handle isRetained() transitions (`workspace.ts:1069`).
  const ws = createWorkspace({
    createEditor: ({ docId, initialValue }) =>
      createEditor({
        id: docId,
        initialValue:
          initialValue ?? makeBlocksDoc([{ id: 'p-1', text: docId }]),
      }),
  });

  const dA = mustDocId('doc-a');
  const dB = mustDocId('doc-b');
  const dC = mustDocId('doc-c');

  ws.create({
    id: dA,
    initialValue: makeBlocksDoc([{ id: 'p-a', text: 'A' }]),
    summary: {
      links: [
        { kind: 'link', resolved: true, targetId: dB },
        { kind: 'embed', resolved: true, targetId: dC },
      ],
      properties: { nested: { tier: 'gold' } },
      title: 'Doc A',
    },
  });
  ws.create({
    id: dB,
    initialValue: makeBlocksDoc([{ id: 'p-b', text: 'B' }]),
    summary: {
      links: [{ kind: 'link', resolved: true, targetId: dA }],
      properties: { nested: { tier: 'silver' } },
      title: 'Doc B',
    },
  });
  ws.create({
    id: dC,
    initialValue: makeBlocksDoc([{ id: 'p-c', text: 'C' }]),
    summary: {
      properties: { nested: { tier: 'gold' } },
      title: 'Doc C',
    },
  });

  // Edge kind filter (`graph.ts:33`)
  assert.deepEqual(
    ws.graph.outgoing(dA, { kind: 'embed' }).map((e) => e.to),
    [dC]
  );
  assert.deepEqual(
    ws.graph.outgoing(dA, { kind: 'link' }).map((e) => e.to),
    [dB]
  );

  // Exact cycle maxDepth boundary (`graph.ts:632`): A -> B -> A has depth 2
  assert.equal(ws.graph.hasCycle(dA, { kind: 'link', maxDepth: 1 }), false);
  assert.equal(ws.graph.hasCycle(dA, { kind: 'link', maxDepth: 2 }), true);

  // Local subscribeShape nested custom field match + delete notification (`shape-filter.ts:246`, `workspace.ts:660`)
  let shapeNotifications = 0;
  let lastMatchedIds: string[] = [];
  const sub = ws.subscribeShape({
    where: { field: 'properties.nested.tier', op: 'eq', value: 'gold' },
  });
  const unsub = sub.subscribe(() => {
    shapeNotifications += 1;
    lastMatchedIds = sub
      .docs()
      .map((d) => String(d.id))
      .sort();
  });

  assert.deepEqual(
    sub
      .docs()
      .map((d) => String(d.id))
      .sort(),
    ['doc-a', 'doc-c']
  );
  const beforeDeleteNotifications = shapeNotifications;

  const assertShapeDeleteNotified = (
    beforeCount: number,
    afterCount: number,
    matchedIds: readonly string[],
    expectedIds: readonly string[]
  ) => {
    if (
      afterCount <= beforeCount ||
      JSON.stringify(matchedIds) !== JSON.stringify(expectedIds)
    ) {
      throw new Error(
        `shape-notify: shape subscription missed document deletion (before=${beforeCount}, after=${afterCount}, matched=${JSON.stringify(matchedIds)})`
      );
    }
  };

  ws.delete(dC);
  assertShapeDeleteNotified(
    beforeDeleteNotifications,
    shapeNotifications,
    lastMatchedIds,
    ['doc-a']
  );
  unsub();
  sub.close();

  // Field path length 256 allowed vs 257 rejected (`shape-filter.ts:23`)
  const okField = `properties.${'a'.repeat(245)}`;
  const tooLongField = `properties.${'a'.repeat(246)}`;
  const okSub = ws.subscribeShape({
    where: { field: okField, op: 'exists' },
  });

  okSub.close();
  let tooLongRejected = false;

  try {
    ws.subscribeShape({
      where: { field: tooLongField, op: 'exists' },
    });
  } catch {
    tooLongRejected = true;
  }
  assert.equal(tooLongRejected, true);

  // Handle retain/release transitions (`workspace.ts:1069`)
  const handleA = ws.doc(dA);

  assert.equal(handleA.isRetained(), false);
  const release = handleA.retain();
  const retainedBeforeRelease = handleA.isRetained();

  assert.equal(retainedBeforeRelease, true);
  release();
  const retainedAfterRelease = handleA.isRetained();

  assert.equal(retainedAfterRelease, false);

  assertReached(
    'workspace-nested-filter-cycle-depth-and-retention',
    !ws.graph.hasCycle(dA, { kind: 'link', maxDepth: 1 }) &&
      ws.graph.hasCycle(dA, { kind: 'link', maxDepth: 2 }) &&
      shapeNotifications > beforeDeleteNotifications &&
      tooLongRejected &&
      retainedBeforeRelease &&
      !retainedAfterRelease
  );
  assertCalibration('workspace-shape-delete-notify', 'shape-notify', () => {
    assertShapeDeleteNotified(
      beforeDeleteNotifications,
      beforeDeleteNotifications,
      lastMatchedIds,
      ['doc-a']
    );
  });

  ws.destroy();
  console.log('[workspace-invariants] PASS oracle-gap-boundaries');
};

await (async () => {
  checkUrlGrammarRoundTrip();
  checkEarlyCutoffAndBucketScaling();
  checkCommitGroupAtomicity();
  await checkShapeAclAndLensWireNonInterference();
  checkLruRetentionSafety();
  checkAliasDeterminism();
  checkOracleGapBoundaries();
  console.log(
    `[workspace-invariants] ALL CHECKS PASSED (${isLight ? 'light' : 'full'})`
  );
})();
