import assert from 'node:assert/strict';

import {
  applyStepsToValue,
  createEditor,
  createKit,
  type Descendant,
  type DocumentValue,
  isElementNode,
  isTextNode,
  sameValue,
  type Step,
} from '../../../packages/platejs/src/vnext/core/index';
import {
  HeadingPlugin,
  ParagraphPlugin,
} from '../../../packages/platejs/src/vnext/features/basic/index';
import {
  LOCK_CAPABILITY_ID,
  type LockController,
  LockPlugin,
} from '../../../packages/platejs/src/vnext/features/lock/index';
import {
  HISTORY_CAPABILITY_ID,
  type HistoryApi,
  HistoryPlugin,
} from '../../../packages/platejs/src/vnext/history/index';
import {
  type E2EECipher,
  SYNC_CAPABILITY_ID,
  type SyncControllerApi,
  SyncPlugin,
  transformStepLists,
  type WireEnvelopeV4,
} from '../../../packages/platejs/src/vnext/sync/index';
import { SyncServerRoom } from '../../../packages/platejs/src/vnext/sync/server/index';
import { makeRng, type SuiteCases } from './helpers';

const p = (text: string): Descendant => ({
  children: [{ text }],
  type: 'paragraph',
});
const bq = (children: Descendant[]): Descendant => ({
  children,
  type: 'blockquote',
});

function docText(doc: DocumentValue): string {
  const walk = (nodes: readonly Descendant[]): string =>
    nodes.map((n) => (isTextNode(n) ? n.text : walk(n.children))).join('|');
  return walk(doc.children);
}

function generateValidStructuralSteps(
  doc: DocumentValue,
  rng: ReturnType<typeof makeRng>,
  tag: string
): Step[] {
  const choices: Array<() => Step[]> = [];

  // 1. Top-level spliceChildren (insert / delete / replace)
  choices.push(() => {
    const len = doc.children.length;
    const idx = rng.int(len + 1);
    const maxRem = Math.min(2, len - idx);
    const remCount = maxRem > 0 && len > 1 ? rng.int(maxRem + 1) : 0;
    const insCount = remCount === 0 ? 1 : rng.int(2);
    if (remCount === 0 && insCount === 0) return [];
    const insert: Descendant[] = [];
    for (let i = 0; i < insCount; i += 1) insert.push(p(`${tag}_ins_${i}`));
    return [
      {
        index: idx,
        insert,
        kind: 'spliceChildren',
        path: [],
        removed: doc.children.slice(idx, idx + remCount),
      },
    ];
  });

  // 2. Top-level moveNode (including no-op / forward / backward)
  if (doc.children.length >= 2) {
    choices.push(() => {
      const fromIdx = rng.int(doc.children.length);
      const toIdx = rng.int(doc.children.length);
      return [{ from: [fromIdx], kind: 'moveNode', to: [toIdx] }];
    });
  }

  // 3. Container blockquote spliceChildren / moveNode / splitNode / joinNodes
  const bqIndices: number[] = [];
  for (let i = 0; i < doc.children.length; i += 1) {
    const c = doc.children[i];
    if (isElementNode(c) && c.type === 'blockquote') bqIndices.push(i);
  }
  if (bqIndices.length > 0) {
    const bi = bqIndices[rng.int(bqIndices.length)];
    const bqNode = doc.children[bi];
    if (isElementNode(bqNode)) {
      choices.push(() => {
        const len = bqNode.children.length;
        const idx = rng.int(len + 1);
        const maxRem = Math.min(1, len - idx);
        const remCount = maxRem > 0 && len > 1 ? rng.int(maxRem + 1) : 0;
        const insert = remCount === 0 || rng.bool() ? [p(`${tag}_bq`)] : [];
        if (remCount === 0 && insert.length === 0) return [];
        return [
          {
            index: idx,
            insert,
            kind: 'spliceChildren',
            path: [bi],
            removed: bqNode.children.slice(idx, idx + remCount),
          },
        ];
      });
      if (bqNode.children.length >= 2) {
        choices.push(() => {
          const pos = 1 + rng.int(bqNode.children.length - 1);
          return [{ kind: 'splitNode', path: [bi], position: pos }];
        });
      }
      if (bqNode.children.length >= 2) {
        choices.push(() => {
          const fromIdx = rng.int(bqNode.children.length);
          const toIdx = rng.int(bqNode.children.length);
          return [{ from: [bi, fromIdx], kind: 'moveNode', to: [bi, toIdx] }];
        });
      }
      // Move a child out of blockquote to top level
      if (bqNode.children.length >= 2) {
        choices.push(() => {
          const fromIdx = rng.int(bqNode.children.length);
          const toIdx = rng.int(doc.children.length + 1);
          return [{ from: [bi, fromIdx], kind: 'moveNode', to: [toIdx] }];
        });
      }
    }
  }

  // 4. Paragraph splitNode (text leaf + block split = 2-step Enter) or single-step split
  const paraIndices: number[] = [];
  for (let i = 0; i < doc.children.length; i += 1) {
    const c = doc.children[i];
    if (
      isElementNode(c) &&
      c.type === 'paragraph' &&
      isTextNode(c.children[0])
    ) {
      paraIndices.push(i);
    }
  }
  if (paraIndices.length > 0) {
    const pi = paraIndices[rng.int(paraIndices.length)];
    const para = doc.children[pi];
    if (isElementNode(para) && isTextNode(para.children[0])) {
      const txt = para.children[0].text;
      // Text splice
      choices.push(() => {
        const off = rng.int(txt.length + 1);
        const del =
          txt.length > off ? rng.int(Math.min(3, txt.length - off) + 1) : 0;
        return [
          {
            insert: rng.bool() ? tag : '',
            kind: 'spliceText',
            offset: off,
            path: [pi, 0],
            removed: txt.slice(off, off + del),
          },
        ];
      });
      // setProps on paragraph
      choices.push(() => [
        {
          kind: 'setProps',
          next: { align: tag },
          path: [pi],
          prev: { align: (para as Record<string, unknown>).align },
        },
      ]);
      // setLeafMarks on text
      choices.push(() => [
        {
          kind: 'setLeafMarks',
          next: { bold: true },
          path: [pi, 0],
          prev: { bold: (para.children[0] as Record<string, unknown>).bold },
        },
      ]);
      // Single-step text splitNode
      if (txt.length >= 2) {
        choices.push(() => [
          {
            kind: 'splitNode',
            path: [pi, 0],
            position: 1 + rng.int(txt.length - 1),
          },
        ]);
      }
    }
  }

  // 5. joinNodes between two adjacent paragraphs or two adjacent blockquotes
  for (let i = 1; i < doc.children.length; i += 1) {
    const prev = doc.children[i - 1];
    const cur = doc.children[i];
    if (isElementNode(prev) && isElementNode(cur) && prev.type === cur.type) {
      choices.push(() => [
        {
          kind: 'joinNodes',
          path: [i],
          position: prev.children.length,
          prevProps: { type: cur.type },
        },
      ]);
      break;
    }
  }

  // 6. Cross-root moveNode (side <-> main)
  const sideNodes = doc.roots?.side ?? [];
  if (sideNodes.length >= 1) {
    choices.push(() => [
      {
        from: [0],
        fromRoot: 'side',
        kind: 'moveNode',
        to: [rng.int(doc.children.length + 1)],
      },
    ]);
  }
  if (doc.children.length >= 2 && doc.roots?.side) {
    choices.push(() => [
      {
        from: [rng.int(doc.children.length)],
        kind: 'moveNode',
        to: [rng.int(sideNodes.length + 1)],
        toRoot: 'side',
      },
    ]);
  }

  const pick = choices[rng.int(choices.length)];
  return pick();
}

export const syncFuzzTests: SuiteCases = [
  [
    'Addendum Repro: public editor.applySteps cannot spoof sync:remote to bypass LockPlugin, SyncPlugin.readOnly, or HistoryPlugin; LockPlugin prunes deleted locked path',
    () => {
      const kit = createKit([
        ParagraphPlugin,
        HeadingPlugin,
        HistoryPlugin,
        LockPlugin,
        SyncPlugin.configure({ actorId: 'reader', readOnly: true }),
      ]);
      const ed = createEditor(kit, {
        children: [p('locked'), p('second')],
      });
      const lock1 = ed.getSession().capabilityInstances.get(LOCK_CAPABILITY_ID)
        ?.api as LockController;
      lock1.lockPath([0]);

      // Public editor.applySteps MUST NOT bypass SyncPlugin.readOnly or LockPlugin!
      const spoofReadOnly = ed.applySteps(
        [
          {
            insert: 'HACK',
            kind: 'spliceText',
            offset: 0,
            path: [1, 0],
            removed: '',
          },
        ],
        { origin: 'sync:remote' }
      );
      assert.equal(spoofReadOnly, null);
      assert.equal(docText(ed.getSession().valueRef), 'locked|second');

      // Now test writable editor with LockPlugin: public applySteps with origin sync:remote MUST be blocked on locked [0]
      const kit2 = createKit([
        ParagraphPlugin,
        HistoryPlugin,
        LockPlugin,
        SyncPlugin.configure({ actorId: 'writer' }),
      ]);
      const ed2 = createEditor(kit2, {
        children: [p('locked'), p('second')],
      });
      const lock2 = ed2.getSession().capabilityInstances.get(LOCK_CAPABILITY_ID)
        ?.api as LockController;
      const sync2 = ed2.getSession().capabilityInstances.get(SYNC_CAPABILITY_ID)
        ?.api as SyncControllerApi;
      const hist2 = ed2
        .getSession()
        .capabilityInstances.get(HISTORY_CAPABILITY_ID)?.api as HistoryApi;
      lock2.lockPath([0]);

      const spoofLock = ed2.applySteps(
        [
          {
            insert: 'HACK',
            kind: 'spliceText',
            offset: 0,
            path: [0, 0],
            removed: '',
          },
        ],
        { origin: 'sync:remote' }
      );
      assert.equal(spoofLock, null);
      assert.equal(docText(ed2.getSession().valueRef), 'locked|second');

      // Trusted remote delete of locked [0] MUST succeed AND prune lock so [0] ('second') is NOT locked!
      const env: WireEnvelopeV4 = {
        actorId: 'bob',
        baseRevision: 0,
        clientSeq: 1,
        revision: 1,
        steps: [
          {
            index: 0,
            insert: [],
            kind: 'spliceChildren',
            path: [],
            removed: [p('locked')],
          },
        ],
        timestamp: 1,
        version: 4,
      };
      const res = sync2.applyRemoteEnvelope(env);
      assert.ok(res !== null);
      assert.equal(docText(ed2.getSession().valueRef), 'second');
      const lock2State = ed2
        .getSession()
        .capabilityInstances.get(LOCK_CAPABILITY_ID)?.state as {
        readonly lockedPaths: readonly unknown[];
      };
      assert.deepEqual(lock2State.lockedPaths, []);

      // And local edit to now-unlocked [0] succeeds AND is undoable via HistoryPlugin!
      ed2.tx((tx) => tx.insertText([0, 0], 0, 'ok:'));
      assert.equal(docText(ed2.getSession().valueRef), 'ok:second');
      assert.equal(hist2.canUndo(), true);
    },
  ],
  [
    'Addendum Repro: SyncServerRoom enforces compacted-log floor, explicit field allowlist (ignores attacker bridgeDelta), and immutable clones',
    () => {
      const room = new SyncServerRoom(
        { children: [p('hello')] },
        { maxLogSize: 2 }
      );
      const r1 = room.admit({
        actorId: 'a',
        baseRevision: 0,
        bridgeDelta: [{ kind: 'pwn' }],
        clientSeq: 1,
        steps: [
          {
            insert: '1',
            kind: 'spliceText',
            offset: 5,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 1,
        version: 4,
      } as WireEnvelopeV4);
      assert.equal(r1.accepted, true);
      if (!r1.accepted) return;
      assert.equal('bridgeDelta' in r1.committed, false);

      // Mutating returned committed steps MUST NOT mutate internal room log!
      (r1.committed.steps as Step[]).length = 0;
      assert.equal(room.getPersistedState().log[0].steps.length, 1);

      const r2 = room.admit({
        actorId: 'a',
        baseRevision: 1,
        clientSeq: 2,
        steps: [
          {
            insert: '2',
            kind: 'spliceText',
            offset: 6,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 2,
        version: 4,
      });
      const r3 = room.admit({
        actorId: 'a',
        baseRevision: 2,
        clientSeq: 3,
        steps: [
          {
            insert: '3',
            kind: 'spliceText',
            offset: 7,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 3,
        version: 4,
      });
      assert.equal(r2.accepted, true);
      assert.equal(r3.accepted, true);
      // Log now holds only revisions [2, 3]; submitting baseRevision: 0 MUST fail with base-revision-compacted!
      const stale = room.admit({
        actorId: 'b',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: 'X',
            kind: 'spliceText',
            offset: 0,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 4,
        version: 4,
      });
      assert.equal(stale.accepted, false);
      assert.equal(stale.reason, 'base-revision-compacted');
    },
  ],
  [
    'Addendum Repro: SyncPlugin handles valid no-op remote commits, strict revision validation, subscriber throw/re-entry safety, single E2EE decrypt, and selectiveUndoForActor stability',
    () => {
      // 1. Valid no-op remote commit (e.g. moveNode([0],[0])) advances revision and drains buffered rev 2
      const kit = createKit([
        ParagraphPlugin,
        SyncPlugin.configure({ actorId: 'alice' }),
      ]);
      const ed = createEditor(kit, {
        children: [p('A'), p('B')],
      });
      const sync = ed.getSession().capabilityInstances.get(SYNC_CAPABILITY_ID)
        ?.api as SyncControllerApi;

      // Reject NaN / fractional / negative revisions without poisoning state.revision
      assert.throws(() =>
        sync.applyRemoteEnvelope({
          actorId: 'bob',
          baseRevision: 0,
          clientSeq: 1,
          revision: Number.NaN,
          steps: [],
          timestamp: 1,
          version: 4,
        })
      );
      assert.equal(sync.getRevision(), 0);
      assert.throws(() =>
        sync.applyRemoteEnvelope({
          actorId: 'bob',
          baseRevision: 0,
          clientSeq: 2,
          revision: 1.5,
          steps: [],
          timestamp: 1,
          version: 4,
        })
      );

      // Buffer rev 2 first
      sync.applyRemoteEnvelope({
        actorId: 'bob',
        baseRevision: 1,
        clientSeq: 2,
        revision: 2,
        steps: [
          {
            insert: '!',
            kind: 'spliceText',
            offset: 1,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 2,
        version: 4,
      });
      assert.equal(sync.getRevision(), 0);

      // Deliver no-op rev 1 -> advances revision to 1 AND immediately drains rev 2 to revision 2!
      sync.applyRemoteEnvelope({
        actorId: 'bob',
        baseRevision: 0,
        clientSeq: 1,
        revision: 1,
        steps: [{ from: [0], kind: 'moveNode', to: [0] }],
        timestamp: 1,
        version: 4,
      });
      assert.equal(sync.getRevision(), 2);
      assert.equal(docText(ed.getSession().valueRef), 'A!|B');

      // 2. Subscriber throw + re-entrant applyRemoteEnvelope MUST NOT leave revision stale or double-apply
      const edSub = createEditor(
        createKit([
          ParagraphPlugin,
          SyncPlugin.configure({ actorId: 'alice' }),
        ]),
        { children: [p('A')] }
      );
      const syncSub = edSub
        .getSession()
        .capabilityInstances.get(SYNC_CAPABILITY_ID)?.api as SyncControllerApi;
      let threwOnce = false;
      const env1: WireEnvelopeV4 = {
        actorId: 'bob',
        baseRevision: 0,
        clientSeq: 1,
        revision: 1,
        steps: [
          {
            insert: 'X',
            kind: 'spliceText',
            offset: 0,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 1,
        version: 4,
      };
      edSub.subscribe(() => {
        // Revision MUST ALREADY be 1 inside subscriber!
        assert.equal(syncSub.getRevision(), 1);
        // Re-entrant applyRemoteEnvelope(env1) MUST be ignored as already seen!
        syncSub.applyRemoteEnvelope(env1);
        if (!threwOnce) {
          threwOnce = true;
          throw new Error('subscriber boom');
        }
      });
      assert.throws(() => syncSub.applyRemoteEnvelope(env1), /subscriber boom/);
      assert.equal(syncSub.getRevision(), 1);
      assert.equal(docText(edSub.getSession().valueRef), 'XA');
      // Retrying env1 is an exact idempotent no-op (never 'XXA')
      syncSub.applyRemoteEnvelope(env1);
      assert.equal(docText(edSub.getSession().valueRef), 'XA');

      // 3. Single E2EE decrypt per remote envelope & pendingOutbound uses options.cipher (not remote override)
      let decryptCount = 0;
      const localCipher: E2EECipher = {
        decrypt: (ct) => {
          decryptCount += 1;
          assert.ok(ct.startsWith('k1:'));
          return new TextDecoder().decode(Buffer.from(ct.slice(3), 'base64'));
        },
        encrypt: (pt) => `k1:${Buffer.from(pt, 'utf-8').toString('base64')}`,
      };
      const remoteCipher: E2EECipher = {
        decrypt: (ct) => {
          assert.ok(ct.startsWith('k2:'));
          return new TextDecoder().decode(Buffer.from(ct.slice(3), 'base64'));
        },
        encrypt: (pt) => `k2:${Buffer.from(pt, 'utf-8').toString('base64')}`,
      };
      const edE2 = createEditor(
        createKit([
          ParagraphPlugin,
          SyncPlugin.configure({ actorId: 'alice', cipher: localCipher }),
        ]),
        { children: [p('Z')] }
      );
      const sE2 = edE2.getSession().capabilityInstances.get(SYNC_CAPABILITY_ID)
        ?.api as SyncControllerApi;
      edE2.tx((tx) => tx.insertText([0, 0], 1, 'A'));
      const remoteEnv: WireEnvelopeV4 = {
        actorId: 'bob',
        baseRevision: 0,
        clientSeq: 1,
        encryptedPayload: remoteCipher.encrypt(
          JSON.stringify([
            {
              insert: 'B',
              kind: 'spliceText',
              offset: 0,
              path: [0, 0],
              removed: '',
            },
          ])
        ),
        revision: 1,
        steps: [],
        timestamp: 1,
        version: 4,
      };
      decryptCount = 0;
      sE2.applyRemoteEnvelope(remoteEnv, remoteCipher);
      // Pending outbound re-encrypted with localCipher (1 decrypt of own pending + 0 double decrypt of remote!)
      assert.equal(decryptCount, 1);
      assert.ok(
        sE2.getPendingOutbound()[0].encryptedPayload?.startsWith('k1:')
      );

      // 4. selectiveUndoForActor never toggles redo on second undo & cross-actor undo stamps state.actorId
      const room = new SyncServerRoom({ children: [p('')] });
      const edU = createEditor(
        createKit([
          ParagraphPlugin,
          SyncPlugin.configure({ actorId: 'alice' }),
        ]),
        { children: [p('')] }
      );
      const sU = edU.getSession().capabilityInstances.get(SYNC_CAPABILITY_ID)
        ?.api as SyncControllerApi;
      edU.tx((tx) => tx.insertText([0, 0], 0, '1'));
      const a1 = room.admit(sU.getPendingOutbound()[0]);
      assert.equal(a1.accepted, true);
      if (a1.accepted && a1.committed) {
        sU.acknowledgeServerEnvelope(a1.committed);
      }

      edU.tx((tx) => tx.insertText([0, 0], 1, '2'));
      const a2 = room.admit(sU.getPendingOutbound()[0]);
      assert.equal(a2.accepted, true);
      if (a2.accepted && a2.committed) {
        sU.acknowledgeServerEnvelope(a2.committed);
      }
      assert.equal(docText(edU.getSession().valueRef), '12');

      // First undo removes '2' -> '1'
      sU.selectiveUndoForActor('alice');
      const u1 = room.admit(sU.getPendingOutbound()[0]);
      assert.equal(u1.accepted, true);
      if (u1.accepted && u1.committed) {
        sU.acknowledgeServerEnvelope(u1.committed);
      }
      assert.equal(docText(edU.getSession().valueRef), '1');

      // Second undo removes '1' -> '' (NEVER toggles redo back to '12'!)
      sU.selectiveUndoForActor('alice');
      const u2 = room.admit(sU.getPendingOutbound()[0]);
      assert.equal(u2.accepted, true);
      if (u2.accepted && u2.committed) {
        sU.acknowledgeServerEnvelope(u2.committed);
      }
      assert.equal(docText(edU.getSession().valueRef), '');
    },
  ],
  [
    'Seeded 2,500-case 4x4 Structural OT TP-1 Fuzzer (spliceChildren, moveNode, splitNode, joinNodes, setProps, setLeafMarks, cross-root moveNode, concurrent 2-step Enters)',
    () => {
      // Explicit concurrent 2-step Enter repro (offsets 2 and 4 on 'hello')
      {
        const base: DocumentValue = { children: [p('hello')] };
        const enterAt = (pos: number): Step[] => [
          { kind: 'splitNode', path: [0, 0], position: pos },
          { kind: 'splitNode', path: [0], position: 1 },
        ];
        const aSteps = enterAt(2);
        const bSteps = enterAt(4);
        const { aPrime, bPrime } = transformStepLists(aSteps, bSteps, true);
        const ab = applyStepsToValue(applyStepsToValue(base, aSteps), bPrime);
        const ba = applyStepsToValue(applyStepsToValue(base, bSteps), aPrime);
        assert.equal(sameValue(ab, ba), true);
      }

      // 2,500 randomized structural TP-1 trials
      const rng = makeRng(0x5e_ed_44_00);
      let checked = 0;
      for (let trial = 0; trial < 2500; trial += 1) {
        const base: DocumentValue = {
          children: [
            p('alpha'),
            bq([p('b0'), p('b1'), p('b2')]),
            p('gamma'),
            p('delta'),
            bq([p('c0'), p('c1')]),
          ],
          roots: {
            side: [p('s0'), p('s1')],
          },
        };
        const aSteps = generateValidStructuralSteps(base, rng, `A${trial}`);
        const bSteps = generateValidStructuralSteps(base, rng, `B${trial}`);
        if (aSteps.length === 0 || bSteps.length === 0) continue;

        const aWins = rng.bool();
        const { aPrime, bPrime } = transformStepLists(aSteps, bSteps, aWins);

        let ab: DocumentValue;
        let ba: DocumentValue;
        try {
          const afterA = applyStepsToValue(base, aSteps);
          const afterB = applyStepsToValue(base, bSteps);
          ab = applyStepsToValue(afterA, bPrime);
          ba = applyStepsToValue(afterB, aPrime);
        } catch (error) {
          throw new Error(
            `TP-1 throw on trial ${trial} (aWins=${aWins}): ${error instanceof Error ? error.message : String(error)}\nA=${JSON.stringify(aSteps)}\nB=${JSON.stringify(bSteps)}\nA'=${JSON.stringify(aPrime)}\nB'=${JSON.stringify(bPrime)}`,
            { cause: error }
          );
        }
        assert.equal(
          sameValue(ab, ba),
          true,
          `TP-1 divergence on trial ${trial} (aWins=${aWins}):\nA=${JSON.stringify(aSteps)}\nB=${JSON.stringify(bSteps)}\nAB=${JSON.stringify(ab)}\nBA=${JSON.stringify(ba)}`
        );
        checked += 1;
      }
      assert.ok(
        checked >= 2000,
        `Expected >=2000 structural TP-1 checks, got ${checked}`
      );
    },
  ],
];
