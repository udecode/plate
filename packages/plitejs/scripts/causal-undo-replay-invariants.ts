/**
 * Zero-baseline formal invariant checker for Substrate #14
 * (`causal-selective-undo-and-replay`):
 * - `canonicalJsonString` & `canonicalDocumentDigest`
 * - `LocalOplog` Eg-walker causal replay, PLOP v2, descendant remint,
 *   shallow `#1` mutable-record convergence, checkout/diff/blame/revert
 * - Overlapping peer deletes (`t_7bdd9081`) & parent-liveness (`block`/`skip`)
 * - Scoped `HistoryPlugin` (`trackedOrigins`/`ignoredOrigins`, `(author, origin)`
 *   merge barrier, scoped redo preservation, interior undo/redo/revert)
 * - Shared-object & cross-root `NodeKey` uniqueness (`t_35e88697`)
 * - Ordered prefix/join review-tree parity & `#6 WorkspaceUndoManager`
 *   atomic rollback, evicted-doc replay, and incarnation fencing
 *
 * Run:
 *   pnpm check:causal-undo-replay-invariants           (full bound)
 *   pnpm check:causal-undo-replay-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import {
  canonicalDocumentDigest,
  canonicalJsonString,
  createEditor,
  createEditorView,
  defineEditorSchema,
  definePlugin,
  defineRecordSet,
  type Element,
  property,
  schema,
} from '../src';
import { authored } from '../src/authored';
import { history } from '../src/history';
import {
  createLocalOplog,
  memoryStorageAdapter,
  parsePeerId,
  type PeerId,
} from '../src/sync/local';
import { createWorkspace, parseDocId, type DocId } from '../src/workspace';
import {
  createWorkspaceBranch,
  createWorkspaceUndoManager,
} from '../src/workspace/history';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_205;

const p = (text: string, extra?: Record<string, unknown>): Element => ({
  children: [{ text }],
  type: 'paragraph',
  ...extra,
});

const mustPeerId = (raw: string): PeerId => {
  const parsed = parsePeerId(raw);

  assert.ok(parsed, `Expected valid PeerId "${raw}"`);

  return parsed;
};

const mustDocId = (raw: string): DocId => {
  const parsed = parseDocId(raw);

  assert.ok(parsed, `Expected valid DocId "${raw}"`);

  return parsed;
};

const textOfDoc = (nodes: readonly Element[]): string =>
  nodes
    .map((node) =>
      node.children.map((child) => ('text' in child ? child.text : '')).join('')
    )
    .join('\n');

const BaseSchema = defineEditorSchema('formal:causal-base', {
  elements: {
    callout: {
      content: schema.content.types(['paragraph'], {
        default: { type: 'paragraph' },
        min: 1,
      }),
    },
    paragraph: { content: schema.content.text() },
  },
  id: 'formal-causal-base',
  properties: [],
  root: schema.content.types(['paragraph', 'callout'], {
    default: { type: 'paragraph' },
    min: 1,
  }),
  version: 1,
});

const MultiRootSchema = defineEditorSchema('formal:causal-multi-root', {
  elements: {
    paragraph: { content: schema.content.text() },
  },
  id: 'formal-causal-multi-root',
  properties: [],
  root: schema.content.types(['paragraph'], {
    default: { type: 'paragraph' },
    min: 1,
  }),
  roots: {
    aside: schema.content.types(['paragraph'], {
      default: { type: 'paragraph' },
      min: 1,
    }),
  },
  version: 1,
});

const NotesSet = defineRecordSet('notes', {
  fields: {
    body: property.string(),
  },
});

const NotesRecordPlugin = definePlugin('formal:notes', {
  schema: {
    records: {
      notes: NotesSet,
    },
  },
});

const TwoSlotPrefixSchema = defineEditorSchema('formal:two-slot-prefix', {
  elements: {
    paragraph: { content: schema.content.text() },
    subtitle: { content: schema.content.text() },
    title: { content: schema.content.text() },
  },
  id: 'formal-two-slot-prefix',
  properties: [],
  root: schema.content.prefix(
    [{ element: 'title' }, { element: 'subtitle' }],
    schema.content.types(['paragraph', 'subtitle'], {
      default: { type: 'paragraph' },
      min: 1,
    })
  ),
  version: 1,
});

// Independent reference canonicalizer for Suite 1.
const referenceCanonical = (value: unknown): string => {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite');

    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => referenceCanonical(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];

    for (const key of keys) {
      const entry = record[key];

      if (entry === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${referenceCanonical(entry)}`);
    }

    return `{${parts.join(',')}}`;
  }
  throw new Error('unsupported');
};

const checkCanonicalDigestInvariants = () => {
  const numRuns = isLight ? 40 : 120;
  const jsonArb: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
    array: fc.array(tie('value'), { maxLength: 4 }),
    object: fc.dictionary(
      fc.string({ maxLength: 6, minLength: 1 }),
      tie('value'),
      { maxKeys: 5 }
    ),
    primitive: fc.oneof(
      fc.constant(null),
      fc.boolean(),
      fc.integer({ max: 100, min: -100 }),
      fc.constant(-0),
      fc.string({ maxLength: 8 })
    ),
    value: fc.oneof(
      { depthSize: 'small', maxDepth: 3 },
      tie('primitive'),
      tie('array'),
      tie('object')
    ),
  })).value;

  const assertCanonicalParity = (
    actual: string,
    expected: string,
    label: string
  ) => {
    if (actual !== expected) {
      throw new Error(`canonical-parity:${label}: ${actual} !== ${expected}`);
    }
  };

  let checked = 0;

  fc.assert(
    fc.property(jsonArb, (sample) => {
      const actual = canonicalJsonString(sample);
      const expected = referenceCanonical(sample);

      assertCanonicalParity(actual, expected, 'random');

      if (sample && typeof sample === 'object' && !Array.isArray(sample)) {
        const reversed = Object.fromEntries(
          Object.entries(sample as Record<string, unknown>).reverse()
        );
        const docA = {
          children: [p('doc', { data: sample, id: 'p0' })],
        };
        const docB = {
          children: [p('doc', { id: 'p0', data: reversed })],
        };

        assertCanonicalParity(
          canonicalDocumentDigest(docA),
          canonicalDocumentDigest(docB),
          'key-order'
        );
      }
      checked += 1;
    }),
    { numRuns, seed }
  );

  // Meta and null value sensitivity in canonicalDocumentDigest.
  const metaDocA = {
    children: [p('m', { id: 'p0', nullable: null })],
    meta: { b: 2, a: 1 },
  };
  const metaDocB = {
    children: [p('m', { nullable: null, id: 'p0' })],
    meta: { a: 1, b: 2 },
  };
  const metaDocDiff = {
    children: [p('m', { id: 'p0', nullable: null })],
    meta: { a: 1, b: 3 },
  };

  assertCanonicalParity(
    canonicalDocumentDigest(metaDocA),
    canonicalDocumentDigest(metaDocB),
    'meta-key-order'
  );
  assert.notEqual(
    canonicalDocumentDigest(metaDocA),
    canonicalDocumentDigest(metaDocDiff)
  );

  // DAG sharing succeeds; true cycle fails closed.
  const shared = { leaf: 1 };
  const dag = { a: shared, b: shared };

  assertCanonicalParity(
    canonicalJsonString(dag),
    referenceCanonical(dag),
    'dag'
  );

  const cyclic: Record<string, unknown> = {};

  cyclic.self = cyclic;
  assert.throws(() => canonicalJsonString(cyclic));
  assert.throws(() => canonicalJsonString(Number.NaN));

  assertReached('canonical-digest-checked', checked === numRuns);
  assertCalibration('canonical-digest-parity', 'canonical-parity', () => {
    assertCanonicalParity(
      canonicalJsonString(metaDocA),
      referenceCanonical(metaDocDiff),
      'calibration'
    );
  });
};

const checkLocalOplogEgWalkerInvariants = async () => {
  const initialDoc = {
    children: [p('root', { id: 'p0' })],
  };

  const makeEditor = () =>
    createEditor({
      initialValue: structuredClone(initialDoc),
      plugins: [BaseSchema, NotesRecordPlugin],
    });

  // 3 peers: Peer A & Peer B insert colliding block IDs (`dup-1`), then Peer A
  // appends a causal descendant text edit to `dup-1`, while Peer C updates `#1` record.
  const edA = makeEditor();
  const edB = makeEditor();
  const edC = makeEditor();

  const openOplog = (peer: string) =>
    createLocalOplog({
      createEditor: (iv) =>
        createEditor({
          initialValue: iv ?? structuredClone(initialDoc),
          plugins: [BaseSchema, NotesRecordPlugin],
        }),
      docId: 'formal-oplog',
      initialValue: structuredClone(initialDoc),
      peerId: mustPeerId(peer),
      storage: memoryStorageAdapter(),
    });

  const logA = openOplog('peer-a');
  const logB = openOplog('peer-b');
  const logC = openOplog('peer-c');

  const commitChanges = (ed: ReturnType<typeof makeEditor>) => {
    const last = ed.read.lastCommit();

    assert.ok(last);

    return last.changes;
  };

  edA.update((tx) => {
    tx.nodes.insert(p('from-A', { id: 'dup-1' }), { at: [1] });
  });
  const opA1 = logA.commit(commitChanges(edA), {
    author: 'alice',
    origin: 'user',
    txId: 'tx-a1',
  });

  edA.update((tx) => {
    tx.text.insert('!', { at: { offset: 6, path: [1, 0] } });
  });
  const opA2 = logA.commit(commitChanges(edA), {
    author: 'alice',
    origin: 'user',
    txId: 'tx-a2',
  });

  edB.update((tx) => {
    tx.nodes.insert(p('from-B', { id: 'dup-1' }), { at: [1] });
  });
  const opB1 = logB.commit(commitChanges(edB), {
    author: 'bob',
    origin: 'ai',
    txId: 'tx-b1',
  });

  edC.update((tx) => {
    tx.records.put(NotesSet, 'n1', { body: 'from-C' });
  });
  const opC1 = logC.commit(commitChanges(edC), {
    author: 'carol',
    origin: 'sync',
    txId: 'tx-c1',
  });

  assert.ok(opA1 && opA2 && opB1 && opC1);

  // Sync all 3 peers across different permutation orders -> identical canonical digest!
  const bytesA = await logA.export({ mode: 'update' });
  const bytesB = await logB.export({ mode: 'update' });
  const bytesC = await logC.export({ mode: 'update' });

  const replica1 = openOplog('rep-1');
  const replica2 = openOplog('rep-2');

  const r1a = await replica1.importBatch([bytesA]);
  const r1b = await replica1.importBatch([bytesB]);
  const r1c = await replica1.importBatch([bytesC]);

  assert.equal(r1a.status, 'imported');
  assert.equal(r1b.status, 'imported');
  assert.equal(r1c.status, 'imported');

  const r2c = await replica2.importBatch([bytesC]);
  const r2b = await replica2.importBatch([bytesB]);
  const r2a = await replica2.importBatch([bytesA]);

  assert.equal(r2c.status, 'imported');
  assert.equal(r2b.status, 'imported');
  assert.equal(r2a.status, 'imported');

  const assertDigestEqual = (left: string, right: string, label: string) => {
    if (left !== right) {
      throw new Error(`oplog-converge:${label}: ${left} !== ${right}`);
    }
  };

  assertDigestEqual(
    canonicalDocumentDigest(replica1.document()),
    canonicalDocumentDigest(replica2.document()),
    '3-peer-perm'
  );

  // Descendant remint check: `from-A!` MUST have received the `!` (not misrouted to `from-B`).
  const texts = textOfDoc(replica1.document().children);

  assert.ok(texts.includes('from-A!'), `Expected from-A! in ${texts}`);
  assert.ok(texts.includes('from-B'), `Expected from-B in ${texts}`);

  // Shallow checkpoint convergence on `#1` mutable records:
  const shallowBytes = await replica1.export({
    frontiers: replica1.frontiers(),
    mode: 'shallow-snapshot',
  });
  const shallowRep = openOplog('rep-shallow');
  const shallowImport = await shallowRep.importBatch([shallowBytes]);

  assert.equal(shallowImport.status, 'imported');
  assertDigestEqual(
    canonicalDocumentDigest(replica1.document()),
    canonicalDocumentDigest(shallowRep.document()),
    'shallow-checkpoint'
  );

  // Concurrent idempotent revert: both replica1 and replica2 revert Bob's op -> converge once.
  const rev1 = replica1.revert({ author: 'bob', kind: 'author' });
  const rev2 = replica2.revert({ author: 'bob', kind: 'author' });

  assert.equal(rev1.status, 'applied');
  assert.equal(rev2.status, 'applied');

  const revBytes1 = await replica1.export({ mode: 'update' });
  const revBytes2 = await replica2.export({ mode: 'update' });
  const revImport1 = await replica1.importBatch([revBytes2]);
  const revImport2 = await replica2.importBatch([revBytes1]);

  assert.equal(revImport1.status, 'imported');
  assert.equal(revImport2.status, 'imported');

  assertDigestEqual(
    canonicalDocumentDigest(replica1.document()),
    canonicalDocumentDigest(replica2.document()),
    'concurrent-revert'
  );

  // Post-merge edit on winning `dup-1` + un-revert + checkout(frontiers) parity + seeded permutations:
  const edWin = createEditor({
    initialValue: replica1.document(),
    plugins: [BaseSchema, NotesRecordPlugin],
  });

  edWin.update((tx) => {
    tx.text.insert('+win', { at: { offset: 7, path: [1, 0] } });
  });
  const winOp = replica1.commit(commitChanges(edWin), {
    author: 'alice',
    origin: 'user',
  });

  assert.ok(winOp);
  const revWin = replica1.revert({ kind: 'opIds', opIds: [winOp.id] });

  assert.equal(revWin.status, 'applied');
  const unrevWin = replica1.revert({ kind: 'opIds', opIds: [revWin.entry.id] });

  assert.equal(unrevWin.status, 'applied');

  await replica2.importBatch([await replica1.export({ mode: 'update' })]);
  assertDigestEqual(
    canonicalDocumentDigest(replica1.document()),
    canonicalDocumentDigest(replica2.document()),
    'post-merge-win-unrevert'
  );
  const co1 = replica1.checkout(replica1.frontiers());
  const co2 = replica2.checkout(replica2.frontiers());

  assert.equal(co1.status, 'ok');
  assert.equal(co2.status, 'ok');
  assertDigestEqual(
    canonicalDocumentDigest(replica1.document()),
    canonicalDocumentDigest(co1.document),
    'checkout-head-parity-1'
  );
  assertDigestEqual(
    canonicalDocumentDigest(replica2.document()),
    canonicalDocumentDigest(co2.document),
    'checkout-head-parity-2'
  );

  // Seeded fast-check delivery permutations across colliding peers + record patches:
  const permRuns = isLight ? 12 : 36;
  const payloads = [bytesA, bytesB, bytesC];
  let permVerified = 0;

  await fc.assert(
    fc.asyncProperty(
      fc.shuffledSubarray([0, 1, 2], { maxLength: 3, minLength: 3 }),
      async (order) => {
        const rep = openOplog(`perm-${order.join('')}`);

        for (const idx of order) {
          await rep.importBatch([payloads[idx]]);
        }
        const co = rep.checkout(rep.frontiers());

        assert.equal(co.status, 'ok');
        assertDigestEqual(
          canonicalDocumentDigest(rep.document()),
          canonicalDocumentDigest(co.document),
          `perm-checkout-${order.join('')}`
        );
        assertDigestEqual(
          canonicalDocumentDigest(rep.document()),
          canonicalDocumentDigest(shallowRep.document()),
          `perm-converge-${order.join('')}`
        );
        permVerified += 1;
        rep.destroy();
      }
    ),
    { numRuns: permRuns, seed }
  );

  // Checkout + blame + entries verification
  const entries = replica1.entries();

  assert.ok(entries.length >= 4);
  const blame = replica1.blame();

  assert.ok(blame.blocks.length >= 2);
  assert.ok(
    blame.blocks.some(
      (block) => block.author === 'alice' && block.origin === 'user'
    )
  );
  const checkedOut = replica1.checkout(replica1.frontiers());

  assert.equal(checkedOut.status, 'ok');
  assertDigestEqual(
    canonicalDocumentDigest(checkedOut.document),
    canonicalDocumentDigest(replica1.document()),
    'checkout-head'
  );

  // Tampering check on PLOP v2 wire bytes
  const tampered = new Uint8Array(bytesA);

  tampered[tampered.length - 1] ^= 0xff;
  const tamperRep = openOplog('rep-tamper');
  const tamperRes = await tamperRep.importBatch([tampered]);

  assert.equal(tamperRes.status, 'invalid');

  const convergedDoc = replica1.document();
  const corruptedDoc = structuredClone(convergedDoc);

  corruptedDoc.children.push(p('corrupted-drift', { id: 'drift-1' }));

  assertReached(
    'local-oplog-egwalker-converged',
    permVerified === permRuns &&
      texts.includes('from-A!') &&
      texts.includes('from-B') &&
      tamperRes.status === 'invalid',
    `perms=${permVerified}/${permRuns}, tamper=${tamperRes.status}`
  );
  assertCalibration('local-oplog-convergence', 'oplog-converge', () => {
    assertDigestEqual(
      canonicalDocumentDigest(convergedDoc),
      canonicalDocumentDigest(corruptedDoc),
      'calibration'
    );
  });
};

const checkOverlappingDeletesAndScopedHistory = () => {
  // Independent character-tombstone oracle for overlapping peer text deletes + Peer C insert:
  // Every base character has a unique ID; deleting a span tombstones those IDs for that peer.
  // Undoing both Peer A and Peer B restores every tombstoned character ONCE while preserving Peer C's insert!
  const numRuns = isLight ? 15 : 40;
  let verified = 0;
  let lastActual = '';
  let lastExpected = '';

  const assertOverlapOracle = (
    actual: string,
    expected: string,
    label: string
  ) => {
    if (actual !== expected) {
      throw new Error(`overlap-delete:${label}: "${actual}" !== "${expected}"`);
    }
  };

  fc.assert(
    fc.property(
      fc.integer({ max: 3, min: 1 }),
      fc.integer({ max: 3, min: 1 }),
      fc.integer({ max: 2, min: 1 }),
      fc.integer({ max: 1, min: 0 }),
      (startA, overlapLen, extraLen, mode) => {
        const base = 'ABCDEFGHIJKL';
        const endA = Math.min(base.length - 1, startA + overlapLen + extraLen);
        // mode === 0: partial overlap; mode === 1: contained overlap
        const startB = mode === 0 ? Math.max(1, startA + extraLen) : startA;
        const endB = Math.min(base.length - 1, endA + (mode === 0 ? 1 : -1));

        if (endA <= startA || endB <= startB) return;

        // Two-peer overlapping delete + Peer C insert:
        // Editor A deletes [startA, endA); Editor B deletes [startB, endB) on same base,
        // then syncs into Editor A, Peer C inserts 'Z' at offset 0, and both undo.
        const edA = createEditor({
          initialValue: [p(base, { id: 'p0' })],
          plugins: [BaseSchema, history()],
        });
        const edB = createEditor({
          initialValue: [p(base, { id: 'p0' })],
          plugins: [BaseSchema, history()],
        });

        edA.update({ author: 'alice', origin: 'user' }, (tx) => {
          tx.text.delete({
            at: {
              anchor: { offset: startA, path: [0, 0] },
              focus: { offset: endA, path: [0, 0] },
            },
          });
        });

        // Remaining portion of B's range after A deleted [startA, endA)
        const postAStartB =
          startB <= startA
            ? startB
            : Math.max(startA, startB - (endA - startA));
        const postAEndB =
          endB <= startA
            ? endB
            : endB <= endA
              ? startA
              : endB - (endA - startA);

        if (postAEndB > postAStartB) {
          edA.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
            tx.text.delete({
              at: {
                anchor: { offset: postAStartB, path: [0, 0] },
                focus: { offset: postAEndB, path: [0, 0] },
              },
            });
          });
        }

        // Peer B locally deleted [startB, endB) and restores [startB, endB)
        edB.update({ author: 'bob', origin: 'user' }, (tx) => {
          tx.text.delete({
            at: {
              anchor: { offset: startB, path: [0, 0] },
              focus: { offset: endB, path: [0, 0] },
            },
          });
        });

        // Peer C inserts 'Z' strictly before both deleted ranges (offset 0 < startA, startB)
        edA.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
          tx.text.insert('Z', { at: { offset: 0, path: [0, 0] } });
        });

        // Peer B's undo arrives as a remote restore inserting base.slice(startB, endB)
        const restoredByB = base.slice(startB, endB);

        edA.update(
          { history: 'skip', origin: 'history-undo', tags: ['collaboration'] },
          (tx) => {
            tx.text.insert(restoredByB, {
              at: { offset: 1 + Math.min(startA, startB), path: [0, 0] },
            });
          }
        );

        // Now Alice undoes her overlapping delete -> shared span must be deduplicated!
        assert.equal(edA.api.history.undo().status, 'applied');

        const actual = textOfDoc(edA.read.children());
        const expected = `Z${base}`;

        assertOverlapOracle(actual, expected, `mode-${mode}`);
        lastActual = actual;
        lastExpected = expected;
        verified += 1;
      }
    ),
    { numRuns, seed }
  );

  assertReached('overlapping-peer-deletes-verified', verified > 0);
  assertCalibration('overlapping-peer-deletes', 'overlap-delete', () => {
    const duplicatedChar = `${lastActual.slice(0, 3)}${lastActual[2]}${lastActual.slice(3)}`;

    assertOverlapOracle(duplicatedChar, lastExpected, 'calibration');
  });

  // Scoped HistoryPlugin + (author, origin) merge barrier + foreign redo preservation + parent-liveness
  const scoped = createEditor({
    initialValue: [
      p('keep', { id: 'p0' }),
      {
        children: [p('inner1', { id: 'cp1' }), p('inner2', { id: 'cp2' })],
        id: 'c1',
        type: 'callout',
      },
    ],
    plugins: [BaseSchema, history({ ignoredOrigins: ['autosave'] })],
  });

  scoped.update({ author: 'alice', origin: 'user' }, (tx) => {
    tx.nodes.remove({ at: [1, 1] });
  });
  scoped.update({ author: 'bob', origin: 'user' }, (tx) => {
    tx.nodes.remove({ at: [1] });
  });
  scoped.update({ author: 'system', origin: 'autosave' }, (tx) => {
    tx.text.insert('!', { at: { offset: 4, path: [0, 0] } });
  });
  assert.equal(scoped.read.history.entries('undo').length, 2);

  // Alice's buried undo targets dead parent c1 (deleted by Bob's tracked edit).
  const blocked = scoped.api.history.undo({
    authors: ['alice'],
    onMissingParent: 'block',
  });

  assert.equal(blocked.status, 'blocked');
  assert.ok(blocked.missingParents?.includes('c1'));
  // Blocked undo must NOT drop Alice's entry
  assert.equal(scoped.read.history.hasUndo({ authors: ['alice'] }), true);

  const skipped = scoped.api.history.undo({
    authors: ['alice'],
    onMissingParent: 'skip',
  });

  assert.equal(skipped.status, 'applied');
  assertReached(
    'scoped-history-liveness',
    blocked.status === 'blocked' &&
      Boolean(blocked.missingParents?.includes('c1')) &&
      skipped.status === 'applied' &&
      !scoped.read.history.hasUndo({ authors: ['alice'] }),
    `blocked=${blocked.status}, skipped=${skipped.status}`
  );

  const RevertRecordsPlugin = definePlugin('formal:revert-records', {
    schema: {
      records: {
        notes: {},
        retained: { history: 'retain' },
      },
    },
  });
  let revertVerified = 0;

  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          dir: fc.constantFrom('bksp', 'fwd', 'ins'),
          humanEdit: fc.boolean(),
          newBatch: fc.boolean(),
          putNote: fc.boolean(),
        }),
        { maxLength: 14, minLength: 6 }
      ),
      (actions) => {
        const origTarget = 'Roll out the editor to everyone on Friday.';
        const keepPrefixLen = 'Roll out the editor to everyone '.length;
        const ed = createEditor({
          initialValue: [
            p('Ship to 100%.', { id: 'p0' }),
            p(origTarget, { id: 'p1' }),
            p('Human notes.', { id: 'p2' }),
          ],
          plugins: [BaseSchema, RevertRecordsPlugin, history()],
        });

        ed.update({ author: 'agent', origin: 'user' }, (tx) => {
          tx.records.put('retained', 'r0', { kind: 'seed' });
          tx.text.insert(' 5% first.', { at: { offset: 13, path: [0, 0] } });
        });
        ed.update({ history: 'skip', tags: ['collaboration'] }, (tx) => {
          tx.records.put('retained', 'r1', { kind: 'accept' });
        });

        let expectedHuman = 'Human notes.';
        let noteSeq = 0;

        for (const [idx, act] of actions.entries()) {
          const text = textOfDoc(ed.read.children()).split('\n')[1] ?? '';

          if (act.dir === 'bksp' && text.length > keepPrefixLen) {
            ed.update({ author: 'agent', origin: 'user' }, (tx) => {
              if (act.newBatch) tx.history.newBatch();
              if (act.putNote) {
                noteSeq += 1;
                tx.records.put('notes', `n-${noteSeq}`, { idx });
              }
              tx.text.delete({
                at: {
                  anchor: { offset: text.length - 1, path: [1, 0] },
                  focus: { offset: text.length, path: [1, 0] },
                },
              });
            });
          } else if (act.dir === 'fwd' && text.length > keepPrefixLen) {
            ed.update({ author: 'agent', origin: 'user' }, (tx) => {
              if (act.newBatch) tx.history.newBatch();
              tx.text.delete({
                at: {
                  anchor: { offset: keepPrefixLen, path: [1, 0] },
                  focus: { offset: keepPrefixLen + 1, path: [1, 0] },
                },
              });
            });
          } else {
            ed.update({ author: 'agent', origin: 'user' }, (tx) => {
              if (act.newBatch) tx.history.newBatch();
              tx.text.insert('x', {
                at: { offset: text.length, path: [1, 0] },
              });
            });
          }

          if (act.humanEdit) {
            const suffix = ` h${idx}`;

            expectedHuman += suffix;
            ed.update({ author: 'human', origin: 'user' }, (tx) => {
              tx.history.newBatch();
              tx.text.insert(suffix, {
                at: {
                  offset: (textOfDoc(ed.read.children()).split('\n')[2] ?? '')
                    .length,
                  path: [2, 0],
                },
              });
            });
          }
        }

        const rev = ed.api.history.revert(
          { author: 'agent', kind: 'author' },
          { revertAuthor: 'human', revertOrigin: 'history-revert' }
        );

        assert.equal(rev.status, 'applied');
        const lines = textOfDoc(ed.read.children()).split('\n');

        assert.equal(lines[0], 'Ship to 100%.');
        assert.equal(lines[1], origTarget);
        assert.equal(lines[2], expectedHuman);
        assert.equal(ed.read.records.get('retained', 'r0')?.kind, 'seed');
        assert.equal(ed.read.records.get('retained', 'r1')?.kind, 'accept');
        for (let k = 1; k <= noteSeq; k += 1) {
          assert.equal(ed.read.records.get('notes', `n-${k}`), undefined);
        }
        revertVerified += 1;
      }
    ),
    { numRuns, seed }
  );
  assertReached('per-author-revert-with-records', revertVerified > 0);
};

const checkNodeKeyAndPrefixParity = () => {
  // t_35e88697: single-root & cross-root NodeKey uniqueness + older snapshot key immutability
  const ed = createEditor({
    initialValue: {
      children: [p('alpha', { id: 'a1' }), p('beta', { id: 'b1' })],
      roots: {
        aside: [p('side', { id: 's1' })],
      },
    },
    plugins: [MultiRootSchema, history()],
  });
  const snapBefore = ed.read.value();
  const alphaOrig = snapBefore.children[0];
  const alphaOrigKey = ed.key(alphaOrig);
  const asideRoot = snapBefore.roots?.aside;

  assert.ok(asideRoot);
  const asideOrigKey = ed.key(asideRoot[0]);

  ed.update((tx) => tx.nodes.remove({ at: [0] }));
  ed.update({ history: 'skip' }, (tx) => {
    tx.nodes.insert(structuredClone(alphaOrig), { at: [1] });
  });
  assert.equal(ed.api.history.undo().status, 'applied');

  const keys = [ed.key([0]), ed.key([1]), ed.key([2])];
  const asideView = createEditorView(ed, { root: 'aside' });
  const allKeys = [...keys, asideView.key([0])];

  const assertUniqueKeys = (list: readonly string[], label: string) => {
    if (new Set(list).size !== list.length) {
      throw new Error(
        `nodekey-unique:${label}: duplicate keys ${list.join(',')}`
      );
    }
  };

  assertUniqueKeys(allKeys, 't_35e88697');
  assert.equal(ed.key(alphaOrig), alphaOrigKey);
  assert.equal(asideView.key([0]), asideOrigKey);

  // Ordered join/removal review-tree prefix parity (remove-then-join vs join-then-remove)
  let prefixCasesVerified = 0;

  const checkPrefixOrder = (
    initial: readonly Element[],
    ops: (tx: Parameters<ReturnType<typeof createEditor>['update']>[0]) => void,
    label: string
  ) => {
    const editing = createEditor({
      initialValue: structuredClone(initial) as Element[],
      plugins: [TwoSlotPrefixSchema],
    });
    const suggesting = createEditor({
      initialValue: structuredClone(initial) as Element[],
      plugins: [TwoSlotPrefixSchema, authored({ authorId: 'alice' })],
    });
    const propose = createEditorView(suggesting, {
      authored: { intent: 'propose' },
      authorId: 'alice',
    });
    const preview = createEditorView(suggesting, {
      authored: { preview: 'proposed' },
    });

    editing.update(ops);
    propose.update(ops);

    const shapeOf = (nodes: readonly Element[]) =>
      nodes.map((n) => `${n.type}:${textOfDoc([n])}`).join('|');

    const editShape = shapeOf(editing.read.children());
    const prevShape = shapeOf(preview.read.children());

    if (prevShape !== editShape) {
      throw new Error(
        `prefix-parity:${label}:preview: ${prevShape} !== ${editShape}`
      );
    }
    suggesting.update.authored.decide({ action: 'accept', all: true });
    const accShape = shapeOf(suggesting.read.children());

    if (accShape !== editShape) {
      throw new Error(
        `prefix-parity:${label}:accept: ${accShape} !== ${editShape}`
      );
    }
    prefixCasesVerified += 1;
  };

  checkPrefixOrder(
    [
      { children: [{ text: 'T' }], type: 'title' },
      { children: [{ text: 'S' }], type: 'subtitle' },
      { children: [{ text: 'P' }], type: 'paragraph' },
      { children: [{ text: 'S2' }], type: 'subtitle' },
    ],
    (tx) => {
      tx.nodes.remove({ at: [2] });
      tx.nodes.merge({ at: [1] });
    },
    'remove-then-join'
  );
  checkPrefixOrder(
    [
      { children: [{ text: 'T' }], type: 'title' },
      { children: [{ text: 'S' }], type: 'subtitle' },
      { children: [{ text: 'S1' }], type: 'subtitle' },
      { children: [{ text: 'S2' }], type: 'subtitle' },
    ],
    (tx) => {
      tx.nodes.merge({ at: [1] });
      tx.nodes.remove({ at: [1] });
    },
    'join-then-remove'
  );

  assertReached(
    'nodekey-and-prefix-parity',
    allKeys.length === 4 &&
      ed.key(alphaOrig) === alphaOrigKey &&
      asideView.key([0]) === asideOrigKey &&
      prefixCasesVerified === 2,
    `keys=${allKeys.length}, prefixCases=${prefixCasesVerified}`
  );
  assertCalibration('nodekey-uniqueness', 'nodekey-unique', () => {
    assertUniqueKeys([...allKeys, allKeys[0]], 'calibration');
  });
};

const checkWorkspaceUndoInvariants = async () => {
  let refuseSecond = false;
  let calls = 0;
  const idA = mustDocId('w-a');
  const idB = mustDocId('w-b');
  const guardB = definePlugin('formal:guard-b', {
    corrections: [
      {
        correct: () => {
          if (!refuseSecond) return;
          calls += 1;
          if (calls >= 2) throw new Error('forced-live-refusal');
        },
        event: 'children',
        query: 'root',
      },
    ],
  });

  const ws = createWorkspace({
    createEditor: ({ docId, initialValue }) =>
      createEditor({
        initialValue: initialValue ?? { children: [p('init', { id: 'p0' })] },
        plugins:
          docId === idB
            ? [BaseSchema, history(), guardB]
            : [BaseSchema, history()],
      }),
  });
  const undoMgr = createWorkspaceUndoManager(ws, {
    ignoredOrigins: ['system-sync'],
  });

  const hA = ws.create({
    id: idA,
    initialValue: { children: [p('A0', { id: 'a0' })] },
  });
  const hB = ws.create({
    id: idB,
    initialValue: { children: [p('B0', { id: 'b0' })] },
  });
  const mustHandleEditor = (handle: typeof hA) => {
    const ed = handle.editor();

    assert.ok(ed);

    return ed;
  };

  // Ignored origin must not be recorded on the workspace undo stack.
  {
    const branch = createWorkspaceBranch(ws);

    try {
      branch.doc(idA).update((tx) => {
        tx.text.insert('!', { at: { offset: 2, path: [0, 0] } });
      });
      const res = branch.merge({
        author: 'bot',
        origin: 'system-sync',
        txid: 'ignored-tx',
      });

      if (res.status !== 'merged') {
        throw new Error(`Expected workspace branch merge, got ${res.status}`);
      }
    } finally {
      branch.destroy();
    }
  }
  assert.equal(undoMgr.entries('undo').length, 0);
  const docAUndoCountBeforeCohort =
    mustHandleEditor(hA).read.history.entries('undo').length;
  const docBUndoCountBeforeCohort =
    mustHandleEditor(hB).read.history.entries('undo').length;

  // 1. Atomic cross-doc cohort + eviction + zero double-recording
  {
    const branch = createWorkspaceBranch(ws);

    try {
      branch.doc(idA).update((tx) => {
        tx.nodes.insert(p('A1', { id: 'a1' }), { at: [1] });
      });
      branch.doc(idB).update((tx) => {
        tx.nodes.insert(p('B1', { id: 'b1' }), { at: [1] });
      });
      const res = branch.merge({
        author: 'alice',
        origin: 'cohort',
        txid: 'formal-tx-1',
      });

      if (res.status !== 'merged') {
        throw new Error(`Expected workspace branch merge, got ${res.status}`);
      }
    } finally {
      branch.destroy();
    }
  }

  const recordedEntries = undoMgr.entries('undo');

  assert.equal(recordedEntries.length, 1);
  assert.equal(recordedEntries[0]?.author, 'alice');
  assert.equal(recordedEntries[0]?.origin, 'cohort');
  const emptyOriginRes = await undoMgr.undo({
    origins: ['nonexistent-origin'],
  });

  assert.equal(emptyOriginRes.status, 'empty');
  const emptyRevertRes = await undoMgr.revert({
    kind: 'txid',
    txid: 'no-such-tx',
  });

  assert.equal(emptyRevertRes.status, 'empty');

  const assertZeroDoubleRecord = (hasPerDocUndo: boolean, label: string) => {
    if (hasPerDocUndo) {
      throw new Error(`workspace-double-record:${label}`);
    }
  };

  assertZeroDoubleRecord(
    mustHandleEditor(hA).read.history.entries('undo').length >
      docAUndoCountBeforeCohort,
    'docA'
  );
  assertZeroDoubleRecord(
    mustHandleEditor(hB).read.history.entries('undo').length >
      docBUndoCountBeforeCohort,
    'docB'
  );

  assert.equal(ws.evict(idB), true);
  const undoCohortRes = await undoMgr.undo({ origins: ['cohort'] });

  assert.equal(undoCohortRes.status, 'applied');
  assert.equal(textOfDoc(mustHandleEditor(hA).read.children()), 'A0!');
  const bAfterUndo = await ws.readDocument(idB);

  assert.ok(bAfterUndo);
  assert.equal(textOfDoc(bAfterUndo.children as Element[]), 'B0');
  const redoCohortRes = await undoMgr.redo({ origins: ['cohort'] });

  assert.equal(redoCohortRes.status, 'applied');

  // 2. Zero partial tear on later-editor live refusal
  const wb = createWorkspaceBranch(ws);

  wb.doc(idA).update((tx) => {
    tx.nodes.insert(p('A-torn', { id: 'a-torn' }), { at: [2] });
  });
  await wb.open(idB);
  wb.doc(idB).update((tx) => {
    tx.nodes.insert(p('B-torn', { id: 'b-torn' }), { at: [2] });
  });
  refuseSecond = true;
  const mergeRes = wb.merge();

  assert.equal(mergeRes.status, 'blocked');
  assert.equal(textOfDoc(mustHandleEditor(hA).read.children()), 'A0!\nA1');
  wb.destroy();

  // 2b. Multi-doc merge succeeds after live edits on an existing doc.
  refuseSecond = false;
  const wbLive = createWorkspaceBranch(ws);

  wbLive.doc(idA).update((tx) => {
    tx.text.insert(' +wbA', { at: { offset: 3, path: [0, 0] } });
  });
  await wbLive.open(idB);
  wbLive.doc(idB).update((tx) => {
    tx.text.insert(' +wbB', { at: { offset: 2, path: [0, 0] } });
  });
  mustHandleEditor(hA).update((tx) => {
    tx.text.insert('>> ', { at: { offset: 0, path: [0, 0] } });
  });
  const liveMergeRes = wbLive.merge();

  assert.equal(liveMergeRes.status, 'merged');
  wbLive.destroy();

  // 3. Incarnation fencing on delete + recreate same DocId
  refuseSecond = false;
  assert.equal(ws.delete(idB), true);
  ws.create({
    id: idB,
    initialValue: { children: [p('B-recreated', { id: 'b-rec' })] },
  });
  const fenced = await undoMgr.undo();

  assert.equal(fenced.status, 'blocked');
  assert.equal(fenced.blockedDocs[0]?.reason, 'incarnation-mismatch');
  assert.equal(
    textOfDoc(mustHandleEditor(hA).read.children()),
    '>> A0! +wbA\nA1'
  );

  const docAUndoCountAfterDirectEdit =
    mustHandleEditor(hA).read.history.entries('undo').length;

  undoMgr.destroy();
  const afterDestroyRes = await undoMgr.undo();

  assert.equal(afterDestroyRes.status, 'failed');
  ws.destroy();

  assertReached(
    'workspace-undo-invariants',
    undoCohortRes.status === 'applied' &&
      redoCohortRes.status === 'applied' &&
      mergeRes.status === 'blocked' &&
      liveMergeRes.status === 'merged' &&
      fenced.status === 'blocked' &&
      fenced.blockedDocs[0]?.reason === 'incarnation-mismatch' &&
      afterDestroyRes.status === 'failed',
    `undo=${undoCohortRes.status}, merge=${mergeRes.status}, liveMerge=${liveMergeRes.status}, fenced=${fenced.status}`
  );
  assertCalibration(
    'workspace-double-record',
    'workspace-double-record',
    () => {
      assertZeroDoubleRecord(
        docAUndoCountAfterDirectEdit > docAUndoCountBeforeCohort,
        'calibration'
      );
    }
  );
};

const run = async () => {
  checkCanonicalDigestInvariants();
  await checkLocalOplogEgWalkerInvariants();
  checkOverlappingDeletesAndScopedHistory();
  checkNodeKeyAndPrefixParity();
  await checkWorkspaceUndoInvariants();
  console.log(
    `causal-undo-replay-invariants passed (mode=${isLight ? 'light' : 'full'}, seed=${seed}): 5/5 invariant suites green.`
  );
};

await run();
