import assert from 'node:assert/strict';

import {
  applyStepsToValue,
  createDocumentSession,
  createEditor,
  createKit,
  definePlugin,
  type DocumentValue,
  type Step,
  transformTextSplice,
} from '../../../packages/platejs/src/vnext/core/index';
import { ParagraphPlugin } from '../../../packages/platejs/src/vnext/features/basic/index';
import {
  createLockCapability,
  LOCK_CAPABILITY_ID,
  type LockController,
} from '../../../packages/platejs/src/vnext/features/lock/index';
import {
  createHistoryCapability,
  HISTORY_CAPABILITY_ID,
} from '../../../packages/platejs/src/vnext/history/index';
import {
  createSyncCapability,
  type E2EECipher,
  type SyncControllerApi,
  transformStepLists,
  type WireEnvelopeV4,
} from '../../../packages/platejs/src/vnext/sync/index';
import { SyncServerRoom } from '../../../packages/platejs/src/vnext/sync/server/index';
import {
  makeClient,
  makeRng,
  must,
  p,
  type SuiteCases,
  textOf,
} from './helpers';

function assertTp1(
  label: string,
  init: DocumentValue,
  stepsA: readonly Step[],
  stepsB: readonly Step[]
): DocumentValue {
  let lastDoc: DocumentValue = init;
  for (const aWins of [true, false]) {
    const pair = transformStepLists(stepsA, stepsB, aWins);
    const docAB = applyStepsToValue(
      applyStepsToValue(init, stepsA),
      pair.bPrime
    );
    const docBA = applyStepsToValue(
      applyStepsToValue(init, stepsB),
      pair.aPrime
    );
    assert.deepEqual(
      docAB,
      docBA,
      `${label} (aWins=${aWins}) violated TP-1: AB=${JSON.stringify(docAB)} vs BA=${JSON.stringify(docBA)}`
    );
    lastDoc = docAB;
  }
  return lastDoc;
}

export const syncConvergenceTests: SuiteCases = [
  [
    'Text OT TP-1 across inserts, overlapping deletes, and replacements',
    () => {
      const pairs = [
        [
          { insert: 'A', offset: 0, remove: 0 },
          { insert: 'B', offset: 0, remove: 0 },
        ],
        [
          { insert: 'XY', offset: 2, remove: 3 },
          { insert: 'Z', offset: 3, remove: 3 },
        ],
        [
          { insert: '', offset: 1, remove: 4 },
          { insert: 'MID', offset: 2, remove: 0 },
        ],
      ] as const;
      for (const [opA, opB] of pairs) {
        const base = '0123456789';
        const applyText = (
          s: string,
          ops: ReadonlyArray<{ insert: string; offset: number; remove: number }>
        ) => {
          let out = s;
          for (const op of ops) {
            out =
              out.slice(0, op.offset) +
              op.insert +
              out.slice(op.offset + op.remove);
          }
          return out;
        };
        const a1 = transformTextSplice(opA, opB, true);
        const b1 = transformTextSplice(opB, opA, false);
        assert.equal(
          applyText(applyText(base, [opA]), b1),
          applyText(applyText(base, [opB]), a1)
        );
      }
    },
  ],
  [
    'Two-writer convergence under both A-first and B-first admission and ack-before-remote delivery',
    () => {
      const init: DocumentValue = { children: [p('Z')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertNodes([], 0, [p('A_HEAD')]));
      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'B'));

      const envA = must(alice.sync.flushOutbound()[0], 'envA');
      const envB = must(bob.sync.flushOutbound()[0], 'envB');

      const commitB = room.admit(envB);
      const commitA = room.admit(envA);
      assert.ok(
        commitB.accepted && commitB.committed && commitB.revision === 1
      );
      assert.ok(
        commitA.accepted && commitA.committed && commitA.revision === 2
      );

      // Deliver ack(A) rev 2 BEFORE remote(B) rev 1 to Alice
      alice.sync.acknowledgeServerEnvelope(commitA.committed);
      alice.sync.applyRemoteEnvelope(commitB.committed);

      bob.sync.acknowledgeServerEnvelope(commitB.committed);
      bob.sync.applyRemoteEnvelope(commitA.committed);

      const expected = textOf(room.getSnapshot().value);
      assert.equal(expected, 'A_HEAD\nBZ');
      assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
      assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
    },
  ],
  [
    'Full pairwise structural OT TP-1: moveNode, joinNodes, splitNode, spliceChildren, cycles, Enter splits, cross-root moves, setLeafMarks, rootOp',
    () => {
      const doc2a = assertTp1(
        'moveNode vs insert sibling',
        { children: [p('A'), p('B'), p('C')] },
        [{ from: [0], kind: 'moveNode', to: [2] }],
        [
          {
            index: 1,
            insert: [p('X')],
            kind: 'spliceChildren',
            path: [],
            removed: [],
          },
        ]
      );
      assert.equal(textOf(doc2a), 'X\nB\nC\nA');

      const doc2b = assertTp1(
        'moveNode vs remove moved node',
        { children: [p('A'), p('B'), p('C')] },
        [{ from: [0], kind: 'moveNode', to: [2] }],
        [
          {
            index: 0,
            insert: [],
            kind: 'spliceChildren',
            path: [],
            removed: [p('A')],
          },
        ]
      );
      assert.equal(textOf(doc2b), 'B\nC');

      const doc2c = assertTp1(
        'joinNodes vs insert middle sibling',
        { children: [p('one'), p('two')] },
        [
          {
            kind: 'joinNodes',
            path: [1],
            position: 1,
            prevProps: { type: 'paragraph' },
          },
        ],
        [
          {
            index: 1,
            insert: [p('MID')],
            kind: 'spliceChildren',
            path: [],
            removed: [],
          },
        ]
      );
      assert.equal(textOf(doc2c), 'onetwo\nMID');

      assertTp1(
        'splitNode vs container spliceChildren',
        { children: [{ children: [p('c0'), p('c1')], type: 'blockquote' }] },
        [
          {
            kind: 'splitNode',
            path: [0],
            position: 1,
            props: { type: 'blockquote' },
          },
        ],
        [
          {
            index: 0,
            insert: [p('pre')],
            kind: 'spliceChildren',
            path: [0],
            removed: [],
          },
        ]
      );

      assertTp1(
        'mutual moveNode 2-container cycle',
        {
          children: [
            { children: [p('a0')], type: 'blockquote' },
            { children: [p('b0')], type: 'blockquote' },
          ],
        },
        [{ from: [0], kind: 'moveNode', to: [0, 0] }],
        [{ from: [1], kind: 'moveNode', to: [0, 0] }]
      );

      const threeContainers: DocumentValue = {
        children: [
          { children: [p('a0')], type: 'blockquote' },
          { children: [p('mid')], type: 'blockquote' },
          { children: [p('c0')], type: 'blockquote' },
        ],
      };
      assertTp1(
        'nested non-cycle moveNode ([0]->[1,0] vs [1]->[0,0])',
        threeContainers,
        [{ from: [0], kind: 'moveNode', to: [1, 0] }],
        [{ from: [1], kind: 'moveNode', to: [0, 0] }]
      );

      // Third-eye Repro: normal Enter splitNode([0,0], 2) vs splitNode([0], 1)
      assertTp1(
        'normal Enter splitNode([0,0],2) vs splitNode([0],1)',
        { children: [p('hello')] },
        [{ kind: 'splitNode', path: [0, 0], position: 2, props: {} }],
        [
          {
            kind: 'splitNode',
            path: [0],
            position: 1,
            props: { type: 'paragraph' },
          },
        ]
      );

      // Third-eye Repro: cross-root moveNode(side:[0] -> main:[1]) vs spliceText(side:[0,0])
      assertTp1(
        'cross-root moveNode vs spliceText',
        {
          children: [p('main0')],
          roots: { side: [p('side0')] },
        },
        [{ from: [0], fromRoot: 'side', kind: 'moveNode', to: [1] }],
        [
          {
            insert: '!',
            kind: 'spliceText',
            offset: 5,
            path: [0, 0],
            removed: '',
            root: 'side',
          },
        ]
      );

      // Third-eye Repro: setLeafMarks vs joinNodes (element join & text leaf join)
      assertTp1(
        'setLeafMarks vs joinNodes on text leaves',
        {
          children: [
            { children: [{ text: 'aa' }, { text: 'bb' }], type: 'paragraph' },
          ],
        },
        [
          {
            kind: 'setLeafMarks',
            next: { bold: true },
            path: [0, 1],
            prev: {},
          },
        ],
        [{ kind: 'joinNodes', path: [0, 1], position: 2, prevProps: {} }]
      );

      // Third-eye Repro: rootOp(create) vs rootOp(delete) on same root
      assertTp1(
        'rootOp(create) vs rootOp(delete)',
        { children: [p('main')], roots: { notes: [p('old')] } },
        [{ kind: 'rootOp', next: [p('new')], op: 'create', root: 'notes' }],
        [{ kind: 'rootOp', op: 'delete', prev: [p('old')], root: 'notes' }]
      );
    },
  ],
  [
    "Third-eye Repro: in-order pipelined rebase (Bob B1 rev 1, offline Alice A1/A2, Alice receives B1 then flushes [A1', A2'])",
    () => {
      const init: DocumentValue = { children: [p('')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      // Offline Alice queues A1 and A2 at base 0
      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'AAA'));
      alice.editor.tx((tx) => tx.insertText([0, 0], 3, 'BBB'));
      const [eA1] = alice.sync.flushOutbound();

      // Bob commits B1 (rev 1)
      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'X'));
      const [eB1] = bob.sync.flushOutbound();
      const cB1 = room.admit(eB1);
      const cA1 = room.admit(eA1);
      assert.ok(cB1.accepted && cB1.committed && cB1.revision === 1);
      assert.ok(cA1.accepted && cA1.committed && cA1.revision === 2);

      // Alice receives B1 strictly in order (rebasing pendingOutbound to baseRevision: 1)
      alice.sync.applyRemoteEnvelope(cB1.committed);
      const flushed = alice.sync.flushOutbound();
      assert.equal(flushed.length, 2);
      assert.equal(flushed[0].baseRevision, 1);
      assert.equal(flushed[1].baseRevision, 1);

      // Server admits flushed [A1', A2'] cleanly (dedup A1', admit A2' at rev 3)
      const adm1 = room.admit(flushed[0]);
      const adm2 = room.admit(flushed[1]);
      assert.ok(adm1.accepted && adm1.revision === 2);
      assert.ok(
        adm2.accepted && adm2.committed && adm2.revision === 3,
        `In-order pipelined A2' rejected: ${adm2.reason}`
      );

      alice.sync.acknowledgeServerEnvelope(cA1.committed);
      alice.sync.acknowledgeServerEnvelope(adm2.committed);
      bob.sync.acknowledgeServerEnvelope(cB1.committed);
      bob.sync.applyRemoteEnvelope(cA1.committed);
      bob.sync.applyRemoteEnvelope(adm2.committed);

      assert.equal(textOf(room.getSnapshot().value), 'XAAABBB');
      assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
      assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
    },
  ],
  [
    'Third-eye Repro: cross-actor selectiveUndoForActor("bob") stamps Alice actorId and lands cleanly on server',
    () => {
      const init: DocumentValue = { children: [p('hi')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      bob.editor.tx((tx) => tx.insertText([0, 0], 2, '!'));
      const [envBob] = bob.sync.flushOutbound();
      const cBob = room.admit(envBob);
      assert.ok(cBob.accepted && cBob.committed);

      alice.sync.applyRemoteEnvelope(cBob.committed);
      assert.equal(textOf(alice.editor.read.value()), 'hi!');

      const ok = alice.sync.selectiveUndoForActor('bob');
      assert.equal(ok, true);
      assert.equal(textOf(alice.editor.read.value()), 'hi');

      const [undoEnv] = alice.sync.flushOutbound();
      assert.equal(undoEnv.actorId, 'alice');
      const cUndo = room.admit(undoEnv);
      assert.ok(cUndo.accepted && cUndo.revision === 2);
      assert.equal(textOf(room.getSnapshot().value), 'hi');
    },
  ],
  [
    'Selective undo succeeds cleanly after concurrent remote-before-ack',
    () => {
      const init: DocumentValue = { children: [p('Z')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'A'));
      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'BB'));

      const envA = must(alice.sync.flushOutbound()[0], 'envA');
      const envB = must(bob.sync.flushOutbound()[0], 'envB');

      const cB = room.admit(envB);
      const cA = room.admit(envA);
      assert.ok(cB.accepted && cB.committed && cA.accepted && cA.committed);

      alice.sync.applyRemoteEnvelope(cB.committed);
      alice.sync.acknowledgeServerEnvelope(cA.committed);
      assert.equal(textOf(alice.editor.read.value()), 'BBAZ');
      assert.equal(alice.sync.selectiveUndoForActor('alice'), true);
      assert.equal(textOf(alice.editor.read.value()), 'BBZ');
    },
  ],
  [
    'Third-eye Repro: wire validation rejects setSelection & hybrid splitNode.props, allows BasicFeature heading toggle',
    () => {
      const init: DocumentValue = { children: [p('hello')] };
      const room = new SyncServerRoom(init);

      // 1. setSelection on wire rejected
      const badSel = room.admit({
        actorId: 'evil',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            kind: 'setSelection',
            next: { anchor: null, focus: null, kind: 'text' },
            prev: null,
          } as unknown as Step,
        ],
        timestamp: 1,
        version: 4,
      });
      assert.equal(badSel.accepted, false);

      // 2. Hybrid Text+Element via splitNode.props rejected
      const badSplit = room.admit({
        actorId: 'evil',
        baseRevision: 0,
        clientSeq: 2,
        steps: [
          {
            kind: 'splitNode',
            path: [0, 0],
            position: 2,
            props: { children: [{ text: 'x' }], type: 'script' },
          },
        ],
        timestamp: 2,
        version: 4,
      });
      assert.equal(badSplit.accepted, false);

      // 3. Valid BasicFeature heading toggle accepted
      const goodHeading = room.admit({
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            kind: 'setProps',
            next: { level: 1, type: 'heading' },
            path: [0],
            prev: { type: 'paragraph' },
          },
        ],
        timestamp: 3,
        version: 4,
      });
      assert.ok(goodHeading.accepted && goodHeading.revision === 1);
      assert.equal(
        (room.getSnapshot().value.children[0] as { type: string }).type,
        'heading'
      );
    },
  ],
  [
    'Third-eye Repro: E2EE cleartext never leaks into persisted log, subscribe sees new revision and cannot bypass readOnly, plaintext room rejects encryptedPayload: null, internal log is immutable',
    () => {
      const xorCipher: E2EECipher = {
        decrypt: (ct) => Buffer.from(ct, 'base64').toString('utf-8'),
        encrypt: (pt) => Buffer.from(pt, 'utf-8').toString('base64'),
      };

      const init: DocumentValue = { children: [p('base')] };
      const encRoom = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice', cipher: xorCipher });
      const viewer = makeClient(init, {
        actorId: 'viewer',
        cipher: xorCipher,
        readOnly: true,
      });

      let observedRevInSub = -1;
      let txBypassedReadOnly = false;
      viewer.editor.subscribe(() => {
        observedRevInSub = viewer.sync.getRevision();
        const res = viewer.editor.tx((tx) => tx.insertText([0, 0], 0, 'HACK'));
        if (res !== null) txBypassedReadOnly = true;
      });

      alice.editor.tx((tx) => tx.insertText([0, 0], 4, '!'));
      const [encEnv] = alice.sync.flushOutbound();
      const adm = encRoom.admit(encEnv);
      assert.ok(adm.accepted && adm.committed);

      viewer.sync.applyRemoteEnvelope(adm.committed);
      assert.equal(observedRevInSub, 1);
      assert.equal(txBypassedReadOnly, false);
      assert.equal(textOf(viewer.editor.read.value()), 'base!');

      // Persisted state & committedLog must NOT leak decrypted cleartext steps
      const persisted = viewer.sync.getPersistedState();
      assert.equal(persisted.committedLog[0].steps.length, 0);
      assert.ok(typeof persisted.committedLog[0].encryptedPayload === 'string');

      // Plaintext room rejects { encryptedPayload: null } without poisoning room
      const plainRoom = new SyncServerRoom(init);
      const poison = plainRoom.admit({
        actorId: 'evil',
        baseRevision: 0,
        clientSeq: 1,
        encryptedPayload: null as unknown as string,
        steps: [],
        timestamp: 1,
        version: 4,
      });
      assert.equal(poison.accepted, false);

      const good = plainRoom.admit({
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: '!',
            kind: 'spliceText',
            offset: 4,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 2,
        version: 4,
      });
      assert.ok(good.accepted && good.committed);

      // Mutating returned committed envelope must not corrupt internal room log
      (good.committed.steps as Step[]).length = 0;
      const persistedPlain = plainRoom.getPersistedState();
      assert.equal(persistedPlain.log[0].steps.length, 1);
    },
  ],
  [
    'Third-eye Repro: swapSession isolates initialState, LockPlugin allows trusted sync:remote, HistoryPlugin undo works after remote block insert',
    () => {
      const cap = createSyncCapability({
        actorId: 'alice',
        initialState: {
          actorId: 'alice',
          clientSeq: 1,
          committedLog: [],
          pendingOutbound: [
            {
              actorId: 'alice',
              baseRevision: 0,
              clientSeq: 1,
              steps: [],
              timestamp: 1,
              version: 4,
            },
          ],
          revision: 1,
        },
      });
      const lockCap = createLockCapability();
      const histCap = createHistoryCapability();
      const ed = createEditor(
        createKit([
          ParagraphPlugin,
          definePlugin({
            capabilities: [cap, lockCap, histCap],
            key: 'sync-lock-hist',
          }),
        ]),
        { children: [p('docA')] }
      );
      const syncA = ed.getSession().capabilityInstances.get(cap.id)
        ?.api as SyncControllerApi;
      assert.equal(syncA.getPendingOutbound().length, 1);

      // Swap to unrelated docB -> must NOT inherit docA's initialState outbound queue
      const sessB = createDocumentSession({ children: [p('docB')] });
      ed.swapSession(sessB);
      const syncB = ed.getSession().capabilityInstances.get(cap.id)
        ?.api as SyncControllerApi;
      assert.equal(syncB.getPendingOutbound().length, 0);
      assert.equal(syncB.getRevision(), 0);

      // Lock [0] and verify trusted sync:remote still replicates while forged user tx is blocked
      const lockB = ed.getSession().capabilityInstances.get(LOCK_CAPABILITY_ID)
        ?.api as LockController;
      lockB.lockPath([0]);
      const forged = ed.tx((tx) => tx.insertText([0, 0], 4, 'X'), {
        origin: 'sync:remote',
      });
      assert.equal(forged, null);

      const remoteApplied = syncB.applyRemoteEnvelope({
        actorId: 'bob',
        baseRevision: 0,
        clientSeq: 1,
        revision: 1,
        steps: [
          {
            insert: '!',
            kind: 'spliceText',
            offset: 4,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 2,
        version: 4,
      });
      assert.ok(remoteApplied !== null);
      assert.equal(textOf(ed.read.value()), 'docB!');

      // Unlock and test HistoryPlugin.undo() after remote block insert at index 0
      lockB.unlockPath([0]);
      ed.tx((tx) => tx.insertText([0, 0], 5, '_local'));
      syncB.applyRemoteEnvelope({
        actorId: 'bob',
        baseRevision: 1,
        clientSeq: 2,
        revision: 2,
        steps: [
          {
            index: 0,
            insert: [p('HEADER')],
            kind: 'spliceChildren',
            path: [],
            removed: [],
          },
        ],
        timestamp: 3,
        version: 4,
      });
      assert.equal(textOf(ed.read.value()), 'HEADER\ndocB!_local');

      const histB = ed
        .getSession()
        .capabilityInstances.get(HISTORY_CAPABILITY_ID)?.api as {
        undo: () => boolean;
      };
      assert.equal(histB.undo(), true);
      assert.equal(textOf(ed.read.value()), 'HEADER\ndocB!');
    },
  ],
  [
    'Deterministic 40-seed two-writer randomized fuzz (text, block insert/delete, records, duplicates)',
    () => {
      for (let seed = 1; seed <= 40; seed += 1) {
        const rng = makeRng(seed * 7919);
        const init: DocumentValue = { children: [p('alpha'), p('beta')] };
        const room = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });
        const bob = makeClient(init, { actorId: 'bob' });

        const doEdit = (client: ReturnType<typeof makeClient>, tag: string) => {
          const val = client.editor.read.value();
          const n = val.children.length;
          const choice = rng.int(5);
          if (choice <= 1 && n > 0) {
            const bi = rng.int(n);
            const block = val.children[bi];
            if (
              block &&
              'children' in block &&
              block.children[0] &&
              'text' in block.children[0]
            ) {
              const t = block.children[0].text;
              const off = rng.int(t.length + 1);
              if (rng.bool() || t.length === 0) {
                client.editor.tx((tx) => tx.insertText([bi, 0], off, tag));
              } else {
                const len =
                  1 +
                  rng.int(Math.min(2, t.length - Math.min(off, t.length - 1)));
                const start = Math.min(off, t.length - len);
                client.editor.tx((tx) => tx.deleteText([bi, 0], start, len));
              }
            }
          } else if (choice === 2) {
            client.editor.tx((tx) =>
              tx.insertNodes([], rng.int(n + 1), [p(`${tag}${seed}`)])
            );
          } else if (choice === 3 && n > 1) {
            client.editor.tx((tx) => tx.removeNodes([], rng.int(n), 1));
          } else {
            client.editor.tx((tx) =>
              tx.setRecord('notes', rng.bool() ? 'shared' : `k_${tag}`, {
                by: tag,
                seed,
              })
            );
          }
        };

        for (let wave = 0; wave < 3; wave += 1) {
          for (let i = 0; i < 1 + rng.int(2); i += 1) {
            doEdit(alice, `A${wave}${i}`);
          }
          for (let i = 0; i < 1 + rng.int(2); i += 1) {
            doEdit(bob, `B${wave}${i}`);
          }
          const qA = alice.sync.flushOutbound();
          const qB = bob.sync.flushOutbound();
          let ia = 0;
          let ib = 0;
          const committed: WireEnvelopeV4[] = [];
          while (ia < qA.length || ib < qB.length) {
            const pickA = ia < qA.length && (ib >= qB.length || rng.bool());
            let env: WireEnvelopeV4;
            if (pickA) {
              env = qA[ia];
              ia += 1;
            } else {
              env = qB[ib];
              ib += 1;
            }
            const res = room.admit(env);
            assert.ok(
              res.accepted && res.committed,
              `seed=${seed}: ${res.reason}`
            );
            if (rng.bool()) {
              assert.equal(room.admit(env).revision, res.revision);
            }
            committed.push(res.committed);
          }
          for (const env of committed) {
            alice.sync.applyRemoteEnvelope(env);
            bob.sync.applyRemoteEnvelope(env);
          }
          const snap = room.getSnapshot().value;
          assert.deepEqual(alice.editor.read.value(), snap);
          assert.deepEqual(bob.editor.read.value(), snap);
        }
      }
    },
  ],
];
