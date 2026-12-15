#!/usr/bin/env bun
/**
 * Comprehensive Milestone M2 Proof Runner for Zero-Bridge platejs vNext.
 *
 * Runs 4 real, non-proxy suites:
 *   1. syncConvergence
 *   2. migrationsV54SpacePaper
 *   3. durableStorage
 *   4. causalE2eeInvariants
 *
 * Writes per-suite reports under .tmp/vnext-m2-reports/ and aggregate proof to .tmp/vnext-m2-proof.json.
 */

import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  applyStepsToValue,
  createEditor,
  createKit,
  definePlugin,
  type DocumentValue,
  type Step,
  transformTextSplice,
} from '../../packages/platejs/src/vnext/core/index';
import { ParagraphPlugin } from '../../packages/platejs/src/vnext/features/basic/index';
import {
  applyV4StepsToDocument,
  defineDocumentMigrations,
  extractLegacyCommentRanges,
  migrateDocument,
  migrateSyncLogV54ToVNext,
  migrateV54,
  migrateV54ToVNext,
  type V4Step,
} from '../../packages/platejs/src/vnext/migrations/index';
import {
  CloudflareSyncRoomAdapter,
  type DurableStorageLike,
} from '../../packages/platejs/src/vnext/sync/cloudflare/index';
import {
  createSyncCapability,
  type E2EECipher,
  type SyncControllerApi,
  SyncPlugin,
  transformStepLists,
  type WireEnvelopeV4,
} from '../../packages/platejs/src/vnext/sync/index';
import {
  buildRatchetTreeUpdate,
  computeMembersHash,
  createLocalSyncChannel,
  createMemoryLocalSyncStorage,
  decryptAeadPayload,
  encryptAeadPayload,
  type EpochMembershipOp,
  LocalSyncStore,
  type LocalSyncStorageAdapter,
  type RatchetEpochLike,
  type RatchetEpochMember,
  type RatchetMemberInput,
  type ReconstructedRatchetTree,
  resolveCausalAuthorityDag,
  sortMembershipOps,
  toBase64Url,
  unwrapRatchetEpochKey,
  verifyAndApplyRatchetTreeUpdate,
} from '../../packages/platejs/src/vnext/sync/local/index';
import { SyncMeshHub } from '../../packages/platejs/src/vnext/sync/mesh/index';
import {
  type PostgresQueryExecutor,
  PostgresSyncLogStore,
} from '../../packages/platejs/src/vnext/sync/postgres/index';
import { SyncServerRoom } from '../../packages/platejs/src/vnext/sync/server/index';

const CWD = process.cwd();
const REPORTS_DIR = resolve(CWD, '.tmp/vnext-m2-reports');
mkdirSync(REPORTS_DIR, { recursive: true });

interface TestCaseResult {
  readonly error?: string;
  readonly name: string;
  readonly passed: boolean;
}

interface SuiteReport {
  readonly cases: readonly TestCaseResult[];
  readonly executed: number;
  readonly expected: number;
  readonly failed: number;
  readonly passed: boolean;
  readonly reportPath: string;
  readonly skipped: number;
}

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) {
    throw new Error(`Expected non-null ${label}`);
  }
  return value;
}

function createRng(seed: number) {
  let state = seed >>> 0;
  return {
    bool: () => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return (state & 1) === 1;
    },
    int: (maxExclusive: number) => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return maxExclusive <= 1 ? 0 : state % maxExclusive;
    },
  };
}

const p = (text: string, props: Record<string, unknown> = {}) => ({
  children: [{ text }],
  type: 'paragraph',
  ...props,
});

function textOf(value: DocumentValue): string {
  return value.children
    .map((b) =>
      'children' in b
        ? b.children.map((c) => ('text' in c ? c.text : '')).join('')
        : ''
    )
    .join('\n');
}

function makeClient(
  initial: DocumentValue,
  opts: Parameters<typeof createSyncCapability>[0] = {}
) {
  const cap = createSyncCapability(opts);
  const kit = createKit([
    ParagraphPlugin,
    definePlugin({ capabilities: [cap], key: `sync-${Math.random()}` }),
  ]);
  const editor = createEditor(kit, initial);
  const inst = (
    editor.getSession() as unknown as {
      capabilityInstances: Map<symbol, { api: SyncControllerApi }>;
    }
  ).capabilityInstances.get(cap.id);
  if (!inst) throw new Error('Missing sync capability instance');
  return { editor, sync: inst.api };
}

function makeXorCipher(secret: number): E2EECipher {
  return {
    decrypt: (ciphertext: string) => {
      const raw = Buffer.from(ciphertext, 'base64');
      const dec = Buffer.from([...raw].map((b) => b ^ secret)).toString(
        'utf-8'
      );
      JSON.parse(dec);
      return dec;
    },
    encrypt: (plaintext: string) =>
      Buffer.from(
        [...Buffer.from(plaintext, 'utf-8')].map((b) => b ^ secret)
      ).toString('base64'),
  };
}

async function runSuite(
  suiteName: string,
  tests: ReadonlyArray<readonly [string, () => void | Promise<void>]>
): Promise<SuiteReport> {
  const cases: TestCaseResult[] = [];
  for (const [name, fn] of tests) {
    try {
      await fn();
      cases.push({ name, passed: true });
    } catch (error) {
      cases.push({
        error:
          error instanceof Error
            ? (error.stack ?? error.message)
            : String(error),
        name,
        passed: false,
      });
    }
  }
  const failed = cases.filter((c) => !c.passed).length;
  const relReportPath = `.tmp/vnext-m2-reports/${suiteName}.json`;
  const report: SuiteReport = {
    cases,
    executed: cases.length,
    expected: tests.length,
    failed,
    passed: failed === 0 && cases.length === tests.length,
    reportPath: relReportPath,
    skipped: 0,
  };
  writeFileSync(resolve(CWD, relReportPath), JSON.stringify(report, null, 2));
  const status = report.passed ? 'OK' : 'FAILED';
  console.log(
    `[M2 Suite ${status}] ${suiteName}: ${report.executed - report.failed}/${report.expected} passed`
  );
  if (!report.passed) {
    for (const c of cases.filter((x) => !x.passed)) {
      console.error(`  FAIL ${c.name}: ${c.error}`);
    }
  }
  return report;
}

// Suite 1: syncConvergence
const syncConvergenceTests: Array<
  readonly [string, () => void | Promise<void>]
> = [
  [
    'TP-1 text splice transform converges across 200 random overlap geometries',
    () => {
      const rng = createRng(0x1_01);
      for (let i = 0; i < 200; i += 1) {
        const base = 'abcdefghij'.slice(0, 1 + rng.int(10));
        const aOff = rng.int(base.length + 1);
        const aRem = rng.int(base.length - aOff + 1);
        const bOff = rng.int(base.length + 1);
        const bRem = rng.int(base.length - bOff + 1);
        const aIns = rng.bool() ? `A${i % 10}` : '';
        const bIns = rng.bool() ? `B${i % 10}` : '';
        const aStep: Step = {
          insert: aIns,
          kind: 'spliceText',
          offset: aOff,
          path: [0, 0],
          removed: base.slice(aOff, aOff + aRem),
        };
        const bStep: Step = {
          insert: bIns,
          kind: 'spliceText',
          offset: bOff,
          path: [0, 0],
          removed: base.slice(bOff, bOff + bRem),
        };
        for (const aWins of [true, false]) {
          const { aPrime, bPrime } = transformStepLists(
            [aStep],
            [bStep],
            aWins
          );
          const init: DocumentValue = { children: [p(base)] };
          const path1 = applyStepsToValue(
            applyStepsToValue(init, [bStep]),
            aPrime
          );
          const path2 = applyStepsToValue(
            applyStepsToValue(init, [aStep]),
            bPrime
          );
          assert.deepEqual(
            path1,
            path2,
            `TP-1 mismatch seed=${i} aWins=${aWins}`
          );
          const directA = transformTextSplice(
            { insert: aIns, offset: aOff, remove: aRem },
            { insert: bIns, offset: bOff, remove: bRem },
            aWins
          );
          assert.equal(directA.length, aPrime.length);
        }
      }
    },
  ],
  [
    'Two-writer simultaneous inserts/deletes converge under both A-first and B-first admission',
    () => {
      const init: DocumentValue = { children: [p('hello world')] };
      for (const order of ['AB', 'BA'] as const) {
        const room = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });
        const bob = makeClient(init, { actorId: 'bob' });

        alice.editor.tx((tx) => {
          tx.insertText([0, 0], 0, '[A]');
          tx.deleteText([0, 0], 8, 1);
        });
        bob.editor.tx((tx) => {
          tx.insertText([0, 0], 0, '[B]');
          tx.insertText([0, 0], 14, '!');
        });

        const [envA] = alice.sync.flushOutbound();
        const [envB] = bob.sync.flushOutbound();
        if (order === 'AB') {
          const admA = room.admit(envA);
          const admB = room.admit(envB);
          assert.ok(admA.accepted && admB.accepted);
          const cA = must(admA.committed, 'admA');
          const cB = must(admB.committed, 'admB');
          alice.sync.acknowledgeServerEnvelope(cA);
          alice.sync.applyRemoteEnvelope(cB);
          bob.sync.applyRemoteEnvelope(cA);
          bob.sync.acknowledgeServerEnvelope(cB);
        } else {
          const admB = room.admit(envB);
          const admA = room.admit(envA);
          assert.ok(admA.accepted && admB.accepted);
          const cA = must(admA.committed, 'admA');
          const cB = must(admB.committed, 'admB');
          alice.sync.applyRemoteEnvelope(cB);
          alice.sync.acknowledgeServerEnvelope(cA);
          bob.sync.acknowledgeServerEnvelope(cB);
          bob.sync.applyRemoteEnvelope(cA);
        }
        assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
        assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
      }
    },
  ],
  [
    'Concurrent spliceChildren (same index inserts, overlapping deletes, descendant edit inside removed block)',
    () => {
      const init: DocumentValue = { children: [p('zero'), p('one'), p('two')] };
      for (const bFirst of [false, true]) {
        const room = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });
        const bob = makeClient(init, { actorId: 'bob' });
        alice.editor.tx((tx) => tx.insertNodes([], 0, [p('A-head')]));
        bob.editor.tx((tx) => tx.insertNodes([], 0, [p('B-head')]));
        const [envA] = alice.sync.flushOutbound();
        const [envB] = bob.sync.flushOutbound();
        const first = bFirst ? room.admit(envB) : room.admit(envA);
        const second = bFirst ? room.admit(envA) : room.admit(envB);
        assert.ok(first.accepted && second.accepted);
        const c1 = must(first.committed, 'first');
        const c2 = must(second.committed, 'second');
        if (bFirst) {
          alice.sync.applyRemoteEnvelope(c1);
          alice.sync.acknowledgeServerEnvelope(c2);
          bob.sync.acknowledgeServerEnvelope(c1);
          bob.sync.applyRemoteEnvelope(c2);
        } else {
          alice.sync.acknowledgeServerEnvelope(c1);
          alice.sync.applyRemoteEnvelope(c2);
          bob.sync.applyRemoteEnvelope(c1);
          bob.sync.acknowledgeServerEnvelope(c2);
        }
        assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
        assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
        assert.equal(room.getSnapshot().value.children.length, 5);
      }

      for (const bobFirst of [false, true]) {
        const room = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });
        const bob = makeClient(init, { actorId: 'bob' });
        alice.editor.tx((tx) => tx.insertText([1, 0], 3, '_edited'));
        bob.editor.tx((tx) => tx.removeNodes([], 1, 1));
        const [envA] = alice.sync.flushOutbound();
        const [envB] = bob.sync.flushOutbound();
        const adm1 = bobFirst ? room.admit(envB) : room.admit(envA);
        const adm2 = bobFirst ? room.admit(envA) : room.admit(envB);
        assert.ok(
          adm1.accepted && adm2.accepted,
          `Rejected: ${adm1.reason}/${adm2.reason}`
        );
        const c1 = must(adm1.committed, 'adm1');
        const c2 = must(adm2.committed, 'adm2');
        if (bobFirst) {
          alice.sync.applyRemoteEnvelope(c1);
          alice.sync.acknowledgeServerEnvelope(c2);
          bob.sync.acknowledgeServerEnvelope(c1);
          bob.sync.applyRemoteEnvelope(c2);
        } else {
          alice.sync.acknowledgeServerEnvelope(c1);
          alice.sync.applyRemoteEnvelope(c2);
          bob.sync.applyRemoteEnvelope(c1);
          bob.sync.acknowledgeServerEnvelope(c2);
        }
        assert.equal(textOf(room.getSnapshot().value), 'zero\ntwo');
        assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
        assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
      }
    },
  ],
  [
    'Concurrent splitNode + spliceText (before, at, across, after split) and splitNode + splitNode',
    () => {
      const init: DocumentValue = { children: [p('abcdef')] };
      const split: Step = {
        kind: 'splitNode',
        path: [0, 0],
        position: 3,
        props: {},
      };
      const textOps: Step[] = [
        {
          insert: 'X',
          kind: 'spliceText',
          offset: 1,
          path: [0, 0],
          removed: '',
        },
        {
          insert: 'Y',
          kind: 'spliceText',
          offset: 3,
          path: [0, 0],
          removed: '',
        },
        {
          insert: 'Z',
          kind: 'spliceText',
          offset: 5,
          path: [0, 0],
          removed: '',
        },
        {
          insert: 'M',
          kind: 'spliceText',
          offset: 2,
          path: [0, 0],
          removed: 'cd',
        },
      ];
      for (const tOp of textOps) {
        for (const aWins of [true, false]) {
          const { aPrime, bPrime } = transformStepLists([tOp], [split], aWins);
          const s1 = applyStepsToValue(
            applyStepsToValue(init, [split]),
            aPrime
          );
          const s2 = applyStepsToValue(applyStepsToValue(init, [tOp]), bPrime);
          assert.deepEqual(s1, s2);
        }
      }
      for (const posB of [1, 3, 5]) {
        const splitB: Step = {
          kind: 'splitNode',
          path: [0, 0],
          position: posB,
          props: {},
        };
        for (const aWins of [true, false]) {
          const { aPrime, bPrime } = transformStepLists(
            [split],
            [splitB],
            aWins
          );
          const s1 = applyStepsToValue(
            applyStepsToValue(init, [splitB]),
            aPrime
          );
          const s2 = applyStepsToValue(
            applyStepsToValue(init, [split]),
            bPrime
          );
          assert.deepEqual(s1, s2);
        }
      }
    },
  ],
  [
    'Concurrent joinNodes + spliceText, joinNodes + joinNodes, and splitNode + joinNodes',
    () => {
      const init: DocumentValue = {
        children: [
          {
            children: [{ text: 'aa' }, { text: 'bb' }, { text: 'cc' }],
            type: 'paragraph',
          },
        ],
      };
      const join1: Step = {
        kind: 'joinNodes',
        path: [0, 1],
        position: 2,
        prevProps: {},
      };
      const join2: Step = {
        kind: 'joinNodes',
        path: [0, 2],
        position: 2,
        prevProps: {},
      };
      const insLeft: Step = {
        insert: 'L',
        kind: 'spliceText',
        offset: 1,
        path: [0, 0],
        removed: '',
      };
      const insRight: Step = {
        insert: 'R',
        kind: 'spliceText',
        offset: 1,
        path: [0, 1],
        removed: '',
      };
      const splitRight: Step = {
        kind: 'splitNode',
        path: [0, 1],
        position: 1,
        props: {},
      };
      const splitLeft: Step = {
        kind: 'splitNode',
        path: [0, 0],
        position: 1,
        props: {},
      };

      for (const [a, b] of [
        [join1, join1],
        [join1, join2],
        [join1, insLeft],
        [join1, insRight],
        [join1, splitRight],
        [join1, splitLeft],
      ] as const) {
        for (const aWins of [true, false]) {
          const { aPrime, bPrime } = transformStepLists([a], [b], aWins);
          const s1 = applyStepsToValue(applyStepsToValue(init, [b]), aPrime);
          const s2 = applyStepsToValue(applyStepsToValue(init, [a]), bPrime);
          assert.deepEqual(s1, s2);
        }
      }
    },
  ],
  [
    'Exhaustive moveNode vs moveNode convergence over all 256 (from, to) pairs on 4 blocks',
    () => {
      const init: DocumentValue = {
        children: [p('A'), p('B'), p('C'), p('D')],
      };
      let checked = 0;
      for (let fa = 0; fa < 4; fa += 1) {
        for (let ta = 0; ta < 4; ta += 1) {
          for (let fb = 0; fb < 4; fb += 1) {
            for (let tb = 0; tb < 4; tb += 1) {
              const a: Step = { from: [fa], kind: 'moveNode', to: [ta] };
              const b: Step = { from: [fb], kind: 'moveNode', to: [tb] };
              for (const aWins of [true, false]) {
                const { aPrime, bPrime } = transformStepLists([a], [b], aWins);
                const s1 = applyStepsToValue(
                  applyStepsToValue(init, [b]),
                  aPrime
                );
                const s2 = applyStepsToValue(
                  applyStepsToValue(init, [a]),
                  bPrime
                );
                assert.deepEqual(
                  s1,
                  s2,
                  `moveNode divergence a=[${fa}->${ta}] b=[${fb}->${tb}] aWins=${aWins}`
                );
                checked += 1;
              }
            }
          }
        }
      }
      assert.equal(checked, 512);
    },
  ],
  [
    'Concurrent recordOp (same & disjoint keys) converges with LWW semantics across peers',
    () => {
      const init: DocumentValue = { children: [p('doc')] };
      for (const bFirst of [false, true]) {
        const room = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });
        const bob = makeClient(init, { actorId: 'bob' });
        alice.editor.tx((tx) => {
          tx.setRecord('comments', 'shared', { text: 'alice-v' });
          tx.setRecord('comments', 'onlyA', { text: 'A' });
        });
        bob.editor.tx((tx) => {
          tx.setRecord('comments', 'shared', { text: 'bob-v' });
          tx.setRecord('comments', 'onlyB', { text: 'B' });
        });
        const [envA] = alice.sync.flushOutbound();
        const [envB] = bob.sync.flushOutbound();
        const adm1 = bFirst ? room.admit(envB) : room.admit(envA);
        const adm2 = bFirst ? room.admit(envA) : room.admit(envB);
        assert.ok(adm1.accepted && adm2.accepted);
        const c1 = must(adm1.committed, 'adm1');
        const c2 = must(adm2.committed, 'adm2');
        if (bFirst) {
          alice.sync.applyRemoteEnvelope(c1);
          alice.sync.acknowledgeServerEnvelope(c2);
          bob.sync.acknowledgeServerEnvelope(c1);
          bob.sync.applyRemoteEnvelope(c2);
        } else {
          alice.sync.acknowledgeServerEnvelope(c1);
          alice.sync.applyRemoteEnvelope(c2);
          bob.sync.applyRemoteEnvelope(c1);
          bob.sync.acknowledgeServerEnvelope(c2);
        }
        assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
        assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
        const expectedShared = bFirst ? 'alice-v' : 'bob-v';
        assert.equal(
          (alice.editor.read.record('comments', 'shared') as { text: string })
            .text,
          expectedShared
        );
      }
    },
  ],
  [
    'Concurrent setProps, setLeafMarks, and setMeta converge on disjoint and colliding keys',
    () => {
      const init: DocumentValue = { children: [p('styled')] };
      const pA: Step = {
        kind: 'setProps',
        next: { align: 'left', indent: 1 },
        path: [0],
        prev: {},
      };
      const pB: Step = {
        kind: 'setProps',
        next: { align: 'right', dir: 'rtl' },
        path: [0],
        prev: {},
      };
      const mA: Step = {
        kind: 'setLeafMarks',
        next: { bold: true, color: 'red' },
        path: [0, 0],
        prev: {},
      };
      const mB: Step = {
        kind: 'setLeafMarks',
        next: { color: 'blue', italic: true },
        path: [0, 0],
        prev: {},
      };
      const metaA: Step = {
        kind: 'setMeta',
        next: { k1: 1, shared: 'A' },
        prev: {},
      };
      const metaB: Step = {
        kind: 'setMeta',
        next: { k2: 2, shared: 'B' },
        prev: {},
      };

      for (const [a, b] of [
        [pA, pB],
        [mA, mB],
        [metaA, metaB],
      ] as const) {
        for (const aWins of [true, false]) {
          const { aPrime, bPrime } = transformStepLists([a], [b], aWins);
          const s1 = applyStepsToValue(applyStepsToValue(init, [b]), aPrime);
          const s2 = applyStepsToValue(applyStepsToValue(init, [a]), bPrime);
          assert.deepEqual(s1, s2);
        }
      }
    },
  ],
  [
    'Three-writer multi-envelope offline queues converge identically across server and all 3 clients',
    () => {
      const init: DocumentValue = { children: [p('base'), p('tail')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });
      const charlie = makeClient(init, { actorId: 'charlie' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'A1:'));
      alice.editor.tx((tx) => tx.insertText([1, 0], 4, ':A2'));

      bob.editor.tx((tx) => tx.insertNodes([], 0, [p('B1-head')]));
      bob.editor.tx((tx) => tx.setRecord('tags', 'b2', { ok: true }));

      charlie.editor.tx((tx) => tx.insertText([0, 0], 4, ':C1'));
      charlie.editor.tx((tx) => tx.insertText([1, 0], 0, 'C2:'));

      const outA = alice.sync.flushOutbound();
      const outB = bob.sync.flushOutbound();
      const outC = charlie.sync.flushOutbound();
      assert.equal(outA.length, 2);
      assert.equal(outB.length, 2);
      assert.equal(outC.length, 2);

      const committed: WireEnvelopeV4[] = [];
      for (const env of [
        outB[0],
        outA[0],
        outC[0],
        outA[1],
        outB[1],
        outC[1],
      ]) {
        const res = room.admit(env);
        assert.ok(
          res.accepted && res.committed,
          `Admission failed: ${res.reason}`
        );
        committed.push(res.committed);
      }
      assert.equal(room.getRevision(), 6);

      for (const client of [alice, bob, charlie]) {
        for (const env of committed) {
          client.sync.applyRemoteEnvelope(env);
        }
      }

      const snap = room.getSnapshot().value;
      assert.deepEqual(alice.editor.read.value(), snap);
      assert.deepEqual(bob.editor.read.value(), snap);
      assert.deepEqual(charlie.editor.read.value(), snap);
      assert.equal(alice.sync.flushOutbound().length, 0);
      assert.equal(bob.sync.flushOutbound().length, 0);
      assert.equal(charlie.sync.flushOutbound().length, 0);
    },
  ],
  [
    'Strictly idempotent duplicate delivery and self-echo handling on server and client',
    () => {
      const init: DocumentValue = { children: [p('Z')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'x'));
      const [env] = alice.sync.flushOutbound();
      const adm1 = room.admit(env);
      const adm2 = room.admit(env);
      assert.ok(
        adm1.accepted &&
          adm2.accepted &&
          adm1.revision === 1 &&
          adm2.revision === 1
      );
      const c1 = must(adm1.committed, 'adm1');

      assert.equal(alice.sync.applyRemoteEnvelope(c1), null);
      assert.equal(alice.sync.flushOutbound().length, 0);
      assert.equal(textOf(alice.editor.read.value()), 'xZ');

      assert.notEqual(bob.sync.applyRemoteEnvelope(c1), null);
      assert.equal(bob.sync.applyRemoteEnvelope(c1), null);
      assert.equal(bob.sync.applyRemoteEnvelope(c1), null);
      assert.equal(textOf(bob.editor.read.value()), 'xZ');
    },
  ],
  [
    'Default actorId is unique across 20 sessions (via createSyncCapability and SyncPlugin)',
    () => {
      const init: DocumentValue = { children: [p('base')] };
      const actorIds = new Set<string>();
      for (let i = 0; i < 10; i += 1) {
        const c = makeClient(init);
        c.editor.tx((tx) => tx.insertText([0, 0], 0, String(i)));
        const [env] = c.sync.flushOutbound();
        actorIds.add(env.actorId);
      }
      for (let i = 0; i < 10; i += 1) {
        const ed = createEditor(createKit([ParagraphPlugin, SyncPlugin]), init);
        ed.tx((tx) => tx.insertText([0, 0], 0, String(i)));
        const [env] = ed.use(SyncPlugin).api.flushOutbound();
        actorIds.add(env.actorId);
      }
      assert.equal(
        actorIds.size,
        20,
        `Actor ID collision detected: ${actorIds.size}/20`
      );
    },
  ],
  [
    'Atomic cipher/encoder failure rolls back doc, version, nextClientSeq, and pendingOutbound',
    () => {
      let shouldThrow = true;
      const flakyCipher: E2EECipher = {
        decrypt: (s) => s,
        encrypt: (s) => {
          if (shouldThrow) throw new Error('hsm-locked');
          return s;
        },
      };
      const init: DocumentValue = { children: [p('intact')] };
      const alice = makeClient(init, { actorId: 'alice', cipher: flakyCipher });
      const beforeVer = alice.editor.read.version();

      assert.throws(
        () => alice.editor.tx((tx) => tx.insertText([0, 0], 6, '_BROKEN')),
        /hsm-locked/
      );
      assert.equal(textOf(alice.editor.read.value()), 'intact');
      assert.equal(alice.editor.read.version(), beforeVer);
      assert.equal(alice.sync.flushOutbound().length, 0);
      assert.equal(alice.sync.getPersistedState().nextClientSeq, 1);

      shouldThrow = false;
      alice.editor.tx((tx) => tx.insertText([0, 0], 6, '_OK'));
      const out = alice.sync.flushOutbound();
      assert.equal(out.length, 1);
      assert.equal(out[0].clientSeq, 1);
      assert.equal(textOf(alice.editor.read.value()), 'intact_OK');
    },
  ],
  [
    'Unforgeable readOnly blocks forged sync:remote while permitting trusted applyRemoteEnvelope',
    () => {
      const init: DocumentValue = { children: [p('locked')] };
      const room = new SyncServerRoom(init);
      const writer = makeClient(init, { actorId: 'writer' });
      const reader = makeClient(init, { actorId: 'reader', readOnly: true });

      assert.equal(
        reader.editor.tx((tx) => tx.insertText([0, 0], 6, 'HACK'), {
          origin: 'sync:remote',
        }),
        null
      );
      assert.equal(textOf(reader.editor.read.value()), 'locked');

      writer.editor.tx((tx) => tx.insertText([0, 0], 6, '_real'));
      const [env] = writer.sync.flushOutbound();
      const adm = room.admit(env);
      assert.ok(adm.accepted && adm.committed);
      assert.notEqual(reader.sync.applyRemoteEnvelope(adm.committed), null);
      assert.equal(textOf(reader.editor.read.value()), 'locked_real');
    },
  ],
  [
    'E2EE enforces CAS, rejects plaintext & wrong keys, and supports client-side rebase retry',
    () => {
      const good = makeXorCipher(0x5a);
      const wrong = makeXorCipher(0x33);
      const init: DocumentValue = { children: [p('Z')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice', cipher: good });
      const bob = makeClient(init, { actorId: 'bob', cipher: good });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'A'));
      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'B'));
      const [envA] = alice.sync.flushOutbound();
      const [envB] = bob.sync.flushOutbound();

      const admA = room.admit(envA);
      assert.ok(admA.accepted && admA.committed);
      const committedA = admA.committed;
      const staleB = room.admit(envB);
      assert.ok(!staleB.accepted && staleB.reason === 'e2ee-revision-conflict');

      assert.throws(() => bob.sync.applyRemoteEnvelope(committedA, wrong));
      assert.equal(textOf(bob.editor.read.value()), 'BZ');

      bob.sync.applyRemoteEnvelope(committedA);
      assert.equal(textOf(bob.editor.read.value()), 'ABZ');
      const [rebasedB] = bob.sync.flushOutbound();
      assert.equal(rebasedB.baseRevision, 1);

      const admB = room.admit(rebasedB);
      assert.ok(admB.accepted && admB.committed && admB.revision === 2);
      const committedB = admB.committed;
      alice.sync.acknowledgeServerEnvelope(committedA);
      alice.sync.applyRemoteEnvelope(committedB);
      bob.sync.acknowledgeServerEnvelope(committedB);
      assert.equal(textOf(alice.editor.read.value()), 'ABZ');
      assert.equal(textOf(bob.editor.read.value()), 'ABZ');
    },
  ],
  [
    'Selective undo reverses only target actor edits across interleaved peer commits',
    () => {
      const init: DocumentValue = { children: [p('hello')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 5, ' world'));
      const [eA] = alice.sync.flushOutbound();
      const admA = room.admit(eA);
      assert.ok(admA.accepted && admA.committed);
      alice.sync.acknowledgeServerEnvelope(admA.committed);
      bob.sync.applyRemoteEnvelope(admA.committed);

      bob.editor.tx((tx) => tx.insertText([0, 0], 11, '!!!'));
      const [eB] = bob.sync.flushOutbound();
      const admB = room.admit(eB);
      assert.ok(admB.accepted && admB.committed);
      bob.sync.acknowledgeServerEnvelope(admB.committed);
      alice.sync.applyRemoteEnvelope(admB.committed);

      assert.equal(textOf(alice.editor.read.value()), 'hello world!!!');
      assert.equal(alice.sync.selectiveUndoForActor('alice'), true);
      assert.equal(textOf(alice.editor.read.value()), 'hello!!!');
    },
  ],
  [
    '100-seed randomized two-writer distributed simulation converges bit-identically',
    () => {
      for (let seed = 1; seed <= 100; seed += 1) {
        const rng = createRng(seed * 977 + 13);
        const init: DocumentValue = {
          children: [p('alpha'), p('beta'), p('gamma')],
        };
        const room = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });
        const bob = makeClient(init, { actorId: 'bob' });

        const doRandomEdit = (
          client: ReturnType<typeof makeClient>,
          tag: string
        ) => {
          const val = client.editor.read.value();
          const blockCount = val.children.length;
          const choice = rng.int(5);
          if (choice <= 1) {
            const bi = rng.int(blockCount);
            const block = val.children[bi];
            if (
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
            const idx = rng.int(blockCount + 1);
            client.editor.tx((tx) =>
              tx.insertNodes([], idx, [p(`${tag}${seed}`)])
            );
          } else if (choice === 3 && blockCount > 1) {
            const idx = rng.int(blockCount);
            client.editor.tx((tx) => tx.removeNodes([], idx, 1));
          } else {
            const key = rng.bool() ? 'shared' : `k_${tag}`;
            client.editor.tx((tx) =>
              tx.setRecord('notes', key, { by: tag, seed })
            );
          }
        };

        for (let wave = 0; wave < 3; wave += 1) {
          const aCount = 1 + rng.int(2);
          const bCount = 1 + rng.int(2);
          for (let i = 0; i < aCount; i += 1) {
            doRandomEdit(alice, `A${wave}${i}`);
          }
          for (let i = 0; i < bCount; i += 1) doRandomEdit(bob, `B${wave}${i}`);

          const qA = alice.sync.flushOutbound();
          const qB = bob.sync.flushOutbound();
          let ia = 0;
          let ib = 0;
          const newlyCommitted: WireEnvelopeV4[] = [];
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
              `seed=${seed} wave=${wave} admit failed: ${res.reason}`
            );
            if (rng.bool()) {
              const dup = room.admit(env);
              assert.ok(dup.accepted && dup.revision === res.revision);
            }
            newlyCommitted.push(res.committed);
          }

          for (const env of newlyCommitted) {
            alice.sync.applyRemoteEnvelope(env);
            bob.sync.applyRemoteEnvelope(env);
            if (rng.bool()) {
              alice.sync.applyRemoteEnvelope(env);
              bob.sync.applyRemoteEnvelope(env);
            }
          }

          const snap = room.getSnapshot().value;
          assert.deepEqual(
            alice.editor.read.value(),
            snap,
            `seed=${seed} wave=${wave} Alice diverged from server`
          );
          assert.deepEqual(
            bob.editor.read.value(),
            snap,
            `seed=${seed} wave=${wave} Bob diverged from server`
          );
        }
      }
    },
  ],
  [
    'Adversarial #1: ack-before-remote under B-first admission buffers rev 2 until rev 1 arrives and converges identically',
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

      alice.sync.acknowledgeServerEnvelope(commitA.committed);
      alice.sync.applyRemoteEnvelope(commitB.committed);

      bob.sync.acknowledgeServerEnvelope(commitB.committed);
      bob.sync.applyRemoteEnvelope(commitA.committed);

      const expected = textOf(room.getSnapshot().value);
      assert.equal(expected, 'A_HEAD\nBZ');
      assert.equal(textOf(alice.editor.read.value()), expected);
      assert.equal(textOf(bob.editor.read.value()), expected);
      assert.deepEqual(alice.editor.read.value(), room.getSnapshot().value);
      assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
    },
  ],
  [
    'Adversarial #2: full pairwise structural OT TP-1 across moveNode/joinNodes/splitNode vs spliceChildren and mutual moveNode cycles',
    () => {
      const assertTp1 = (
        label: string,
        init: DocumentValue,
        stepsA: readonly Step[],
        stepsB: readonly Step[]
      ) => {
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
      };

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

      const containerInit: DocumentValue = {
        children: [
          {
            children: [p('c0'), p('c1')],
            type: 'blockquote',
          },
        ],
      };
      assertTp1(
        'splitNode vs container spliceChildren',
        containerInit,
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

      // 2e: mutual moveNode cycles (2-container and 3-container, post-removal coordinates)
      const cycleInit2: DocumentValue = {
        children: [
          { children: [p('a0')], type: 'blockquote' },
          { children: [p('b0')], type: 'blockquote' },
        ],
      };
      assertTp1(
        'mutual moveNode 2-container cycle',
        cycleInit2,
        [{ from: [0], kind: 'moveNode', to: [0, 0] }],
        [{ from: [1], kind: 'moveNode', to: [0, 0] }]
      );

      const cycleInit3: DocumentValue = {
        children: [
          { children: [p('a0')], type: 'blockquote' },
          { children: [p('mid')], type: 'blockquote' },
          { children: [p('c0')], type: 'blockquote' },
        ],
      };
      assertTp1(
        'mutual moveNode 3-container cycle',
        cycleInit3,
        [{ from: [0], kind: 'moveNode', to: [1, 0] }],
        [{ from: [2], kind: 'moveNode', to: [0, 0] }]
      );
      assertTp1(
        'nested non-cycle moveNode ([0]->[1,0] vs [1]->[0,0])',
        cycleInit3,
        [{ from: [0], kind: 'moveNode', to: [1, 0] }],
        [{ from: [1], kind: 'moveNode', to: [0, 0] }]
      );
    },
  ],
  [
    'Adversarial #4: selectiveUndoForActor succeeds cleanly after concurrent remote-before-ack',
    () => {
      const init: DocumentValue = { children: [p('Z')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'A'));
      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'BB'));

      const envA = must(alice.sync.flushOutbound()[0], 'envA');
      const envB = must(bob.sync.flushOutbound()[0], 'envB');

      const commitB = room.admit(envB);
      const commitA = room.admit(envA);
      assert.ok(commitB.accepted && commitB.committed);
      assert.ok(commitA.accepted && commitA.committed);

      alice.sync.applyRemoteEnvelope(commitB.committed);
      alice.sync.acknowledgeServerEnvelope(commitA.committed);
      assert.equal(textOf(alice.editor.read.value()), 'BBAZ');

      const undone = alice.sync.selectiveUndoForActor('alice');
      assert.equal(undone, true);
      assert.equal(textOf(alice.editor.read.value()), 'BBZ');
    },
  ],
];

// Suite 2: migrationsV54SpacePaper
const migrationsTests: Array<readonly [string, () => void | Promise<void>]> = [
  [
    'v4 replay: insert_text, delete_text, and format_text by node ID',
    () => {
      const doc: DocumentValue = {
        children: [
          { children: [{ text: 'Hello' }], id: 'b1', type: 'p' },
          { children: [{ text: 'World' }], id: 'b2', type: 'p' },
        ],
      };
      const steps: V4Step[] = [
        {
          marks: { italic: true },
          offset: 5,
          op: 'insert_text',
          target: 'b2',
          text: '!!!',
        },
        { length: 2, offset: 6, op: 'delete_text', target: 'b2' },
        {
          length: 5,
          offset: 0,
          op: 'format_text',
          set: { bold: true },
          target: 'b1',
        },
        {
          length: 2,
          offset: 0,
          op: 'format_text',
          target: 'b1',
          unset: ['bold'],
        },
      ];
      const out = applyV4StepsToDocument(doc, steps);
      assert.deepEqual(out.children[0], {
        children: [{ text: 'He' }, { bold: true, text: 'llo' }],
        id: 'b1',
        type: 'p',
      });
      assert.deepEqual(out.children[1], {
        children: [{ text: 'World' }, { italic: true, text: '!' }],
        id: 'b2',
        type: 'p',
      });
    },
  ],
  [
    'v4 replay: insert_node across all 3 V4Place forms (root/index, id/index, id/offset)',
    () => {
      const doc: DocumentValue = {
        children: [
          { children: [{ text: 'Hello world' }], id: 'p1', type: 'p' },
          {
            children: [{ children: [{ text: 'item1' }], id: 'c1', type: 'p' }],
            id: 'box',
            type: 'blockquote',
          },
        ],
      };
      const out = applyV4StepsToDocument(doc, [
        {
          node: { children: [{ text: 'root-added' }], id: 'p2', type: 'p' },
          op: 'insert_node',
          to: { index: 2, root: 'main' },
        },
        {
          node: { children: [{ text: 'item2' }], id: 'c2', type: 'p' },
          op: 'insert_node',
          to: { id: 'box', index: 1 },
        },
        {
          node: { children: [{ text: '@alice' }], id: 'm1', type: 'mention' },
          op: 'insert_node',
          to: { id: 'p1', offset: 6 },
        },
      ]);
      assert.equal(out.children.length, 3);
      assert.equal(
        (out.children[1] as { children: unknown[] }).children.length,
        2
      );
      const p1Kids = (
        out.children[0] as { children: Array<Record<string, unknown>> }
      ).children;
      assert.equal(p1Kids[0].text, 'Hello ');
      assert.equal(p1Kids[1].id, 'm1');
      assert.equal(p1Kids[2].text, 'world');
    },
  ],
  [
    'v4 replay: remove_node (block, nested child, inline element)',
    () => {
      const doc: DocumentValue = {
        children: [
          {
            children: [
              { text: 'hi ' },
              { children: [{ text: '@bob' }], id: 'm1', type: 'mention' },
              { text: '!' },
            ],
            id: 'p1',
            type: 'p',
          },
          { children: [{ text: 'remove-me' }], id: 'p2', type: 'p' },
        ],
      };
      const out = applyV4StepsToDocument(doc, [
        { id: 'm1', op: 'remove_node' },
        { id: 'p2', op: 'remove_node' },
      ]);
      assert.equal(out.children.length, 1);
      assert.deepEqual((out.children[0] as { children: unknown[] }).children, [
        { text: 'hi !' },
      ]);
    },
  ],
  [
    'v4 replay: move_node (same root, cross-root, and cycle rejection)',
    () => {
      const doc: DocumentValue = {
        children: [
          { children: [{ text: 'A' }], id: 'b1', type: 'p' },
          {
            children: [{ children: [{ text: 'inner' }], id: 'in1', type: 'p' }],
            id: 'box',
            type: 'blockquote',
          },
        ],
        roots: { sidebar: [] },
      };
      const out = applyV4StepsToDocument(doc, [
        { id: 'b1', op: 'move_node', to: { index: 0, root: 'sidebar' } },
      ]);
      assert.equal(out.children.length, 1);
      const sidebar = must(out.roots?.sidebar, 'sidebar root');
      assert.equal(sidebar.length, 1);
      assert.equal((sidebar[0] as { id: string }).id, 'b1');

      assert.throws(
        () =>
          applyV4StepsToDocument(doc, [
            { id: 'box', op: 'move_node', to: { id: 'in1', index: 0 } },
          ]),
        /Cycle/
      );
    },
  ],
  [
    'v4 replay: split_node and join_nodes on both text-bearing and container elements',
    () => {
      const doc: DocumentValue = {
        children: [
          { children: [{ text: 'HelloWorld' }], id: 'p1', type: 'p' },
          {
            children: [
              { children: [{ text: 'row1' }], id: 'r1', type: 'p' },
              { children: [{ text: 'row2' }], id: 'r2', type: 'p' },
            ],
            id: 'grp1',
            type: 'blockquote',
          },
        ],
      };
      const splitDoc = applyV4StepsToDocument(doc, [
        {
          at: 5,
          id: 'p1',
          newId: 'p1b',
          op: 'split_node',
          props: { align: 'right' },
        },
        { at: 1, id: 'grp1', newId: 'grp2', op: 'split_node' },
      ]);
      assert.equal(splitDoc.children.length, 4);
      assert.deepEqual(splitDoc.children[0], {
        children: [{ text: 'Hello' }],
        id: 'p1',
        type: 'p',
      });
      assert.deepEqual(splitDoc.children[1], {
        align: 'right',
        children: [{ text: 'World' }],
        id: 'p1b',
        type: 'p',
      });
      assert.equal(
        (splitDoc.children[2] as { children: unknown[] }).children.length,
        1
      );
      assert.equal(
        (splitDoc.children[3] as { children: unknown[] }).children.length,
        1
      );

      const rejoined = applyV4StepsToDocument(splitDoc, [
        { op: 'join_nodes', source: 'p1b', target: 'p1' },
        { op: 'join_nodes', source: 'grp2', target: 'grp1' },
      ]);
      assert.equal(rejoined.children.length, 2);
      assert.deepEqual(rejoined.children[0], {
        children: [{ text: 'HelloWorld' }],
        id: 'p1',
        type: 'p',
      });
      assert.equal(
        (rejoined.children[1] as { children: unknown[] }).children.length,
        2
      );
    },
  ],
  [
    'v4 replay: set_props (set/unset/add/remove) + immutable id & unsafe key protection',
    () => {
      const doc: DocumentValue = {
        children: [
          {
            align: 'left',
            children: [{ text: 'x' }],
            id: 'b1',
            tags: ['a', 'b'],
            type: 'p',
          },
        ],
      };
      const out = applyV4StepsToDocument(doc, [
        {
          add: { tags: ['c', 'a'] },
          id: 'b1',
          op: 'set_props',
          remove: { tags: ['b'] },
          set: { indent: 2 },
          unset: ['align'],
        },
      ]);
      const b1 = out.children[0] as Record<string, unknown>;
      assert.equal(b1.align, undefined);
      assert.equal(b1.indent, 2);
      assert.deepEqual(b1.tags, ['a', 'c']);

      assert.throws(() =>
        applyV4StepsToDocument(doc, [
          { id: 'b1', op: 'set_props', set: { id: 'evil' } },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(doc, [
          {
            id: 'b1',
            op: 'set_props',
            set: JSON.parse('{"__proto__":{}}') as Record<string, unknown>,
          },
        ])
      );
    },
  ],
  [
    'v4 replay: wrap_inline and unwrap_inline round-trip preserving marks and text',
    () => {
      const doc: DocumentValue = {
        children: [
          { children: [{ text: 'visit plate now' }], id: 'p1', type: 'p' },
        ],
      };
      const wrapped = applyV4StepsToDocument(doc, [
        {
          length: 5,
          node: {
            children: [{ text: '' }],
            id: 'lnk1',
            type: 'a',
            url: 'https://platejs.org',
          },
          offset: 6,
          op: 'wrap_inline',
          target: 'p1',
        },
      ]);
      const kids = (
        wrapped.children[0] as { children: Array<Record<string, unknown>> }
      ).children;
      assert.equal(kids[0].text, 'visit ');
      assert.equal(kids[1].id, 'lnk1');
      assert.deepEqual(kids[1].children, [{ text: 'plate' }]);
      assert.equal(kids[2].text, ' now');

      const unwrapped = applyV4StepsToDocument(wrapped, [
        { id: 'lnk1', op: 'unwrap_inline', parent: 'p1' },
      ]);
      assert.deepEqual(
        (unwrapped.children[0] as { children: unknown[] }).children,
        [{ text: 'visit plate now' }]
      );
    },
  ],
  [
    'v4 replay: create_root and delete_root (+ main root protection)',
    () => {
      const doc: DocumentValue = { children: [p('main')] };
      const withRoot = applyV4StepsToDocument(doc, [
        { op: 'create_root', root: 'board' },
        {
          node: { children: [{ text: 'card 1' }], id: 'card1', type: 'p' },
          op: 'insert_node',
          to: { index: 0, root: 'board' },
        },
      ]);
      assert.equal(withRoot.roots?.board?.length, 1);

      const deleted = applyV4StepsToDocument(withRoot, [
        { op: 'delete_root', root: 'board' },
      ]);
      assert.equal(deleted.roots, undefined);

      assert.throws(() =>
        applyV4StepsToDocument(doc, [{ op: 'create_root', root: 'main' }])
      );
      assert.throws(() =>
        applyV4StepsToDocument(doc, [{ op: 'delete_root', root: 'main' }])
      );
    },
  ],
  [
    'v4 replay: patch_record (put, patch with set/unset/add/remove/increment, drop)',
    () => {
      const doc: DocumentValue = { children: [p('main')] };
      const out = applyV4StepsToDocument(doc, [
        {
          action: 'put',
          id: 'c1',
          op: 'patch_record',
          record: { body: 'hello', likes: 1, tags: ['x'] },
          recordSet: 'comments',
          writeId: 'w1',
        },
        {
          action: 'patch',
          delta: {
            add: { tags: ['y'] },
            increment: { likes: 2 },
            set: { resolved: true },
          },
          id: 'c1',
          op: 'patch_record',
          recordSet: 'comments',
          writeId: 'w2',
        },
        {
          action: 'put',
          id: 'c2',
          op: 'patch_record',
          record: { body: 'temp' },
          recordSet: 'comments',
          writeId: 'w3',
        },
        {
          action: 'drop',
          id: 'c2',
          op: 'patch_record',
          recordSet: 'comments',
          writeId: 'w4',
        },
      ]);
      assert.deepEqual(out.records?.comments?.c1, {
        body: 'hello',
        likes: 3,
        resolved: true,
        tags: ['x', 'y'],
      });
      assert.equal(out.records?.comments?.c2, undefined);
    },
  ],
  [
    'migrateV54 replays pendingChanges and normalizes v53 element types & retired marks',
    () => {
      const res = migrateV54({
        document: {
          children: [
            {
              children: [{ ai: true, rawHtml: '<b>x</b>', text: 'Title' }],
              id: 'h1',
              type: 'h2',
            },
            { children: [{ text: 'Body' }], id: 'b1', type: 'p' },
            {
              children: [
                {
                  children: [
                    { children: [{ text: 'Head' }], id: 'th1', type: 'th' },
                  ],
                  id: 'tr1',
                  type: 'tr',
                },
              ],
              id: 't1',
              type: 'table',
            },
          ],
        },
        pendingChanges: [
          {
            steps: [
              { offset: 4, op: 'insert_text', target: 'b1', text: ' updated' },
              {
                node: {
                  children: [{ text: 'const x = 1;' }],
                  id: 'cb1',
                  type: 'code_block',
                },
                op: 'insert_node',
                to: { index: 3, root: 'main' },
              },
            ],
            version: 4,
          },
        ],
      });
      const kids = res.document.children as Array<Record<string, unknown>>;
      assert.equal(kids[0].type, 'heading');
      assert.equal(kids[0].level, 2);
      assert.deepEqual(kids[0].children, [{ text: 'Title' }]);
      assert.equal(kids[1].type, 'paragraph');
      assert.deepEqual(kids[1].children, [{ text: 'Body updated' }]);
      const tr = (kids[2].children as Array<Record<string, unknown>>)[0];
      assert.equal(tr.type, 'tableRow');
      const th = (tr.children as Array<Record<string, unknown>>)[0];
      assert.equal(th.type, 'tableCell');
      assert.equal(th.header, true);
      assert.equal(kids[3].type, 'code-block');
    },
  ],
  [
    'Space historical SPACE_MIGRATION_STEPS (54..65) runs sequentially on v53 doc with footnotes, ink records, and image wrap',
    () => {
      const identity = ({ document }: { document: DocumentValue }) => ({
        document,
      });
      const dropInkAndFootnotes = ({
        document,
      }: {
        document: DocumentValue;
      }) => {
        const keptRecords = document.records
          ? Object.fromEntries(
              Object.entries(document.records).filter(
                ([k]) => !k.startsWith('ink-')
              )
            )
          : undefined;
        return {
          document: {
            ...document,
            children: document.children.filter(
              (n) => !('type' in n && n.type === 'footnoteDefinition')
            ),
            ...(keptRecords && Object.keys(keptRecords).length > 0
              ? { records: keptRecords }
              : { records: undefined }),
          },
        };
      };
      const migrateImageWrap = ({ document }: { document: DocumentValue }) => ({
        document: {
          ...document,
          children: document.children.map((n) => {
            if ('type' in n && n.type === 'image' && 'wrapMode' in n) {
              const { wrapMode: _, ...rest } = n as Record<string, unknown>;
              return {
                ...rest,
                wrap: 'left',
              } as unknown as DocumentValue['children'][number];
            }
            return n;
          }),
        },
      });
      const spaceMigrations = defineDocumentMigrations({
        schema: { id: 'space', version: 65 },
        steps: {
          54: migrateV54,
          55: identity,
          56: dropInkAndFootnotes,
          57: identity,
          58: identity,
          59: identity,
          60: migrateImageWrap,
          61: identity,
          62: identity,
          63: identity,
          64: identity,
          65: identity,
        },
      });

      const stored = {
        document: {
          children: [
            { children: [{ text: 'Space page' }], id: 'b1', type: 'p' },
            {
              children: [{ text: 'fn' }],
              id: 'fn1',
              type: 'footnoteDefinition',
            },
            {
              children: [{ text: '' }],
              id: 'img1',
              type: 'img',
              url: 'https://cdn.example/a.png',
              wrapMode: 'wrap',
            },
          ],
          records: {
            comments: { c1: { body: 'keep' } },
            'ink-marks': { m1: { stroke: [] } },
          },
        },
        schema: { id: 'space', version: 53 },
      };

      const res = migrateDocument(stored, { migrations: spaceMigrations });
      assert.deepEqual(
        res.applied,
        [54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65]
      );
      assert.equal(res.output.schema?.kind, 'named');
      assert.equal(res.output.schema?.id, 'space');
      assert.equal(res.output.schema?.version, 65);
      const kids = res.output.document.children as Array<
        Record<string, unknown>
      >;
      assert.equal(kids.length, 2);
      assert.equal(kids[0].type, 'paragraph');
      assert.equal(kids[1].type, 'image');
      assert.equal(kids[1].wrap, 'left');
      assert.equal(kids[1].wrapMode, undefined);
      assert.deepEqual(res.output.document.records?.comments, {
        c1: { body: 'keep' },
      });
      assert.equal(res.output.document.records?.['ink-marks'], undefined);
    },
  ],
  [
    'Paper historical PAPER_DOCUMENT_MIGRATION_STEPS (2..12) supports source: "current" and envelope upgrades',
    () => {
      const identity = ({ document }: { document: DocumentValue }) => ({
        document,
      });
      const migrateWrap = ({ document }: { document: DocumentValue }) => ({
        document: {
          ...document,
          children: document.children.map((n) =>
            'type' in n && n.type === 'image' && 'wrapMode' in n
              ? {
                  ...n,
                  wrap: 'right',
                  wrapMode: undefined,
                }
              : n
          ),
        },
      });
      const paperMigrations = defineDocumentMigrations({
        schema: { id: 'paper', version: 12 },
        steps: {
          2: identity,
          3: identity,
          4: identity,
          5: identity,
          6: migrateWrap,
          7: identity,
          8: identity,
          9: identity,
          10: identity,
          11: identity,
          12: identity,
        },
      });

      const rawRes = migrateDocument(
        {
          children: [
            { children: [{ text: 'Paper current' }], type: 'paragraph' },
          ],
        },
        { migrations: paperMigrations, source: 'current' }
      );
      assert.deepEqual(rawRes.applied, []);
      assert.equal(rawRes.output.schema?.kind, 'named');
      assert.equal(rawRes.output.schema?.id, 'paper');
      assert.equal(rawRes.output.schema?.version, 12);
      assert.equal(textOf(rawRes.output.document), 'Paper current');

      const envRes = migrateDocument(
        {
          document: {
            children: [
              {
                children: [{ text: '' }],
                type: 'image',
                url: 'x.png',
                wrapMode: 'wrap',
              },
            ],
          },
          schema: { id: 'paper', version: 2 },
        },
        { migrations: paperMigrations }
      );
      assert.deepEqual(envRes.applied, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
      assert.equal(
        (envRes.output.document.children[0] as { wrap?: string }).wrap,
        'right'
      );
    },
  ],
  [
    'Migration validation rejects schema id mismatch, version gaps, and newer source versions',
    () => {
      assert.throws(
        () =>
          defineDocumentMigrations({
            steps: { 54: migrateV54, 56: ({ document }) => ({ document }) },
          }),
        /gap/i
      );
      const plan = defineDocumentMigrations({
        schema: { id: 'space', version: 55 },
        steps: { 54: migrateV54, 55: ({ document }) => ({ document }) },
      });
      assert.throws(
        () =>
          migrateDocument(
            {
              document: { children: [p('x')] },
              schema: { id: 'paper', version: 54 },
            },
            { migrations: plan }
          ),
        /mismatch/i
      );
      assert.throws(
        () =>
          migrateDocument(
            {
              document: { children: [p('x')] },
              schema: { id: 'space', version: 99 },
            },
            { migrations: plan }
          ),
        /newer/i
      );
      assert.throws(
        () => migrateDocument({ children: [p('x')] }, { migrations: plan }),
        /source/i
      );
    },
  ],
  [
    'migrateV54ToVNext preserves multi-root documents and stamps schemaFormat',
    () => {
      const migrated = migrateV54ToVNext({
        children: [{ children: [{ text: 'main' }], type: 'p' }],
        records: { comments: { c1: { text: 'hi' } } },
        roots: {
          footer: [{ children: [{ text: 'foot' }], type: 'p' }],
        },
      });
      assert.equal(
        (migrated.children[0] as { type: string }).type,
        'paragraph'
      );
      const footer = must(migrated.roots?.footer, 'footer root');
      assert.equal((footer[0] as { type: string }).type, 'paragraph');
      assert.equal(migrated.meta?.schemaFormat, 'platejs-vnext');
      assert.deepEqual(migrated.records?.comments?.c1, { text: 'hi' });
    },
  ],
  [
    'migrateSyncLogV54ToVNext lowers real ID-addressed v4 ops accurately using baseDoc (never guessing [0,0])',
    () => {
      const baseDoc: DocumentValue = {
        children: [
          { children: [{ text: 'First' }], id: 'b1', type: 'paragraph' },
          { children: [{ text: 'Second' }], id: 'b2', type: 'paragraph' },
        ],
      };
      const steps = migrateSyncLogV54ToVNext(
        [
          { offset: 6, op: 'insert_text', target: 'b2', text: '!' },
          { id: 'b1', op: 'set_props', set: { align: 'center' } },
          {
            node: { children: [{ text: 'Third' }], id: 'b3', type: 'p' },
            op: 'insert_node',
            to: { index: 2, root: 'main' },
          },
          {
            action: 'put',
            id: 'r1',
            op: 'patch_record',
            record: { status: 'open' },
            recordSet: 'tasks',
            writeId: 'w1',
          },
        ],
        baseDoc
      );
      const after = applyStepsToValue(baseDoc, steps);
      assert.equal(textOf(after), 'First\nSecond!\nThird');
      assert.equal((after.children[0] as { align?: string }).align, 'center');
      assert.deepEqual(after.records?.tasks?.r1, { status: 'open' });

      assert.throws(() =>
        migrateSyncLogV54ToVNext([
          { offset: 0, op: 'insert_text', target: 'b2', text: '!' },
        ])
      );
    },
  ],
  [
    'Positional 3-arg migrateDocument(doc, version, plan) remains compatible and populates .output',
    () => {
      const plan = defineDocumentMigrations([
        {
          fromVersion: 1,
          migrate: (doc) => ({
            ...doc,
            children: [...doc.children, p('v2')],
          }),
          toVersion: 2,
        },
      ]);
      const res = migrateDocument({ children: [p('v1')] }, 1, plan);
      assert.equal(res.migrated, true);
      assert.equal(res.version, 2);
      assert.equal(textOf(res.output.document), 'v1\nv2');
    },
  ],
  [
    'Adversarial #5: migrateSyncLogV54ToVNext lowers ALL 14 real v4 ops faithfully including multi-leaf delete_text, set_props add/remove, inline insert_node, and rejects unknown ops',
    () => {
      const baseDoc: DocumentValue = {
        children: [
          {
            children: [{ text: 'Hello ' }, { bold: true, text: 'World' }],
            id: 'p1',
            tags: ['a', 'b'],
            type: 'paragraph',
          },
          {
            children: [{ text: 'Second block' }],
            id: 'p2',
            type: 'paragraph',
          },
          {
            children: [{ text: 'Third block' }],
            id: 'p3',
            type: 'paragraph',
          },
        ],
      };

      const v4Steps: V4Step[] = [
        { length: 4, offset: 4, op: 'delete_text', target: 'p1' },
        { offset: 4, op: 'insert_text', target: 'p1', text: 'o ' },
        {
          marks: { italic: true },
          offset: 0,
          op: 'insert_text',
          target: 'p2',
          text: '>>',
        },
        {
          length: 4,
          offset: 0,
          op: 'format_text',
          set: { underline: true },
          target: 'p1',
        },
        {
          add: { tags: ['c'] },
          id: 'p1',
          op: 'set_props',
          remove: { tags: ['a'] },
          set: { align: 'right' },
        },
        {
          node: {
            children: [{ text: '@alice' }],
            id: 'm1',
            type: 'mention',
          },
          op: 'insert_node',
          to: { id: 'p2', offset: 2 },
        },
        {
          length: 6,
          node: {
            children: [],
            id: 'lnk1',
            type: 'link',
            url: 'https://platejs.org',
          },
          offset: 3,
          op: 'wrap_inline',
          target: 'p2',
        },
        { id: 'lnk1', op: 'unwrap_inline', parent: 'p2' },
        { at: 5, id: 'p3', newId: 'p3b', op: 'split_node' },
        { op: 'join_nodes', source: 'p3b', target: 'p3' },
        { id: 'p3', op: 'move_node', to: { index: 0, root: 'main' } },
        {
          node: { children: [{ text: 'Temp' }], id: 'tmp1', type: 'paragraph' },
          op: 'insert_node',
          to: { index: 3, root: 'main' },
        },
        { id: 'tmp1', op: 'remove_node' },
        { op: 'create_root', root: 'footnotes' },
        { op: 'delete_root', root: 'footnotes' },
        {
          action: 'put',
          id: 'c1',
          op: 'patch_record',
          record: { body: 'ok' },
          recordSet: 'comments',
          writeId: 'w1',
        },
      ];

      const expected = applyV4StepsToDocument(baseDoc, v4Steps);
      const lowered = migrateSyncLogV54ToVNext(v4Steps, baseDoc);
      const actual = applyStepsToValue(baseDoc, lowered);

      assert.deepEqual(actual, expected);
      assert.equal(textOf({ children: [actual.children[1]] }), 'Hello rld');

      assert.throws(() =>
        migrateSyncLogV54ToVNext([{ op: 'bogus_v4_op' }], baseDoc)
      );
    },
  ],
  [
    'Adversarial #6: v4-replay plain insert_text uses {} marks, rejects unsafe mark keys, and enforces reserved recordSet guards',
    () => {
      const boldDoc: DocumentValue = {
        children: [
          { children: [{ bold: true, text: 'Hi' }], id: 'p1', type: 'p' },
        ],
      };
      const out = applyV4StepsToDocument(boldDoc, [
        { offset: 2, op: 'insert_text', target: 'p1', text: '!' },
      ]);
      const p1 = out.children[0] as {
        children: Array<Record<string, unknown>>;
      };
      assert.deepEqual(p1.children, [
        { bold: true, text: 'Hi' },
        { text: '!' },
      ]);

      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            marks: { text: 'hack' },
            offset: 2,
            op: 'insert_text',
            target: 'p1',
            text: 'x',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            marks: JSON.parse('{"__proto__":true}'),
            offset: 2,
            op: 'insert_text',
            target: 'p1',
            text: 'x',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'put',
            id: 'r1',
            op: 'patch_record',
            record: { a: 1 },
            recordSet: 'record-meta',
            writeId: 'w1',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'put',
            id: 'r1',
            op: 'patch_record',
            record: { a: 1 },
            recordSet: 'authored-alice',
            writeId: 'w1',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'patch',
            delta: { set: { value: 1 } },
            id: 'r1',
            op: 'patch_record',
            recordSet: 'shared-state',
            writeId: 'w1',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'put',
            id: 'r1',
            op: 'patch_record',
            record: { extra: 1, value: 2 },
            recordSet: 'shared-state',
            writeId: 'w1',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'put',
            id: 'r1',
            op: 'patch_record',
            record: { a: 1 },
            recordSet: 'comments',
            writeId: 'bad\u0000id',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'patch',
            delta: { increment: { count: 0 } },
            id: 'r1',
            op: 'patch_record',
            recordSet: 'comments',
            writeId: 'w1',
          },
        ])
      );
      assert.throws(() =>
        applyV4StepsToDocument(boldDoc, [
          {
            action: 'patch',
            delta: { set: { x: 1 }, unset: ['x'] },
            id: 'r1',
            op: 'patch_record',
            recordSet: 'comments',
            writeId: 'w1',
          },
        ])
      );
    },
  ],
  [
    'Adversarial #7: Space/Paper loader compatibility (schema.kind="named", plugins/version check, extractLegacyCommentRanges, mention/codeBlock/footnoteReference/roots)',
    () => {
      assert.throws(
        () =>
          defineDocumentMigrations({
            schema: { id: 'space', version: 60 },
            steps: { 54: migrateV54, 55: ({ document }) => ({ document }) },
          }),
        /version/i
      );

      const CodeBlockPlugin = definePlugin({ key: 'codeBlock' });
      const plan = defineDocumentMigrations({
        plugins: [ParagraphPlugin, CodeBlockPlugin],
        schema: { id: 'space', version: 55 },
        steps: {
          54: migrateV54,
          55: ({ document }) => ({ document }),
        },
      });

      const spaceDoc = {
        document: {
          children: [
            {
              children: [
                { text: 'Hi ' },
                {
                  children: [{ text: '' }],
                  key: 'user:42',
                  type: 'mention',
                  value: 'Alice',
                },
                {
                  comment: true,
                  comment_c1: true,
                  text: ' commented text',
                },
              ],
              id: 'b1',
              type: 'p',
            },
            {
              children: [{ text: 'const x = 1;' }],
              id: 'cb1',
              type: 'code_block',
            },
          ],
          roots: {
            footnotes: [
              {
                children: [
                  {
                    children: [{ text: '1' }],
                    type: 'footnoteReference',
                  },
                ],
                id: 'fn1',
                type: 'p',
              },
            ],
          },
        },
        schema: { id: 'space', version: 53 },
      };

      const res = migrateDocument(spaceDoc, { migrations: plan });
      assert.equal(res.output.schema?.kind, 'named');
      assert.equal(res.output.schema?.id, 'space');
      assert.equal(res.output.schema?.version, 55);

      const kids = res.output.document.children as Array<
        Record<string, unknown>
      >;
      assert.equal(kids[0].type, 'paragraph');
      const p1Children = kids[0].children as Array<Record<string, unknown>>;
      assert.equal(p1Children[1].type, 'mention');
      assert.equal(p1Children[1].label, 'Alice');
      assert.equal(p1Children[1].ref, 'user:42');
      assert.equal(p1Children[1].value, undefined);
      assert.equal(p1Children[1].key, undefined);
      assert.equal(kids[1].type, 'codeBlock');

      const fnRoot = res.output.document.roots?.footnotes as Array<
        Record<string, unknown>
      >;
      assert.equal(fnRoot[0].type, 'paragraph');

      const extracted = extractLegacyCommentRanges(
        res.output.document.children
      );
      assert.ok(extracted.ranges.c1);
      assert.deepEqual(extracted.ranges.c1.anchor, { offset: 0, path: [0, 2] });
      assert.deepEqual(extracted.ranges.c1.focus, { offset: 15, path: [0, 2] });
      assert.equal(extracted.report.length, 0);
      const cleanLeaves = (
        extracted.document[0] as {
          children: Array<Record<string, unknown>>;
        }
      ).children;
      assert.equal(cleanLeaves[2].comment, undefined);
      assert.equal(cleanLeaves[2].comment_c1, undefined);
    },
  ],
];

// Suite 3: durableStorage
function createSqlitePostgresExecutor(db: Database): PostgresQueryExecutor {
  db.run(`
    CREATE TABLE IF NOT EXISTS editor_sync_envelopes (
      room_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      actor_id TEXT NOT NULL,
      payload TEXT NOT NULL
    );
  `);
  db.run(`
    CREATE TABLE IF NOT EXISTS editor_sync_snapshots (
      room_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL,
      snapshot TEXT NOT NULL
    );
  `);
  return {
    query: (sql, params = []) => {
      const sqliteSql = sql.replace(/\$\d+/g, '?');
      const trimmed = sqliteSql.trim().toUpperCase();
      if (trimmed.startsWith('SELECT')) {
        const rows = db.query(sqliteSql).all(...(params as never[])) as Array<
          Record<string, unknown>
        >;
        return Promise.resolve({ rows });
      }
      db.query(sqliteSql).run(...(params as never[]));
      return Promise.resolve({ rows: [] });
    },
  };
}

function createSqliteLocalKv(db: Database): LocalSyncStorageAdapter {
  db.run(
    `CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);`
  );
  return {
    delete: (key) => {
      db.query('DELETE FROM kv WHERE k = ?').run(key);
      return Promise.resolve();
    },
    get: (key) => {
      const row = db.query('SELECT v FROM kv WHERE k = ?').get(key) as {
        v: string;
      } | null;
      return Promise.resolve(row ? row.v : null);
    },
    put: (key, value) => {
      db.query(
        'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'
      ).run(key, value);
      return Promise.resolve();
    },
  };
}

const durableStorageTests: Array<
  readonly [string, () => void | Promise<void>]
> = [
  [
    'SyncServerRoom exact snapshot + log JSON round-trip preserves revision, value, and dedup',
    () => {
      const init: DocumentValue = { children: [p('doc')] };
      const room1 = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      alice.editor.tx((tx) => tx.insertText([0, 0], 3, '_v1'));
      const [env1] = alice.sync.flushOutbound();
      assert.ok(room1.admit(env1).accepted);

      const persisted = JSON.parse(JSON.stringify(room1.getPersistedState()));
      const room2 = new SyncServerRoom(persisted.value, {
        initialLog: persisted.log,
        initialRevision: persisted.revision,
      });
      assert.equal(room2.getRevision(), 1);
      assert.equal(textOf(room2.getSnapshot().value), 'doc_v1');
      const dup = room2.admit(env1);
      assert.ok(
        dup.accepted && dup.revision === 1 && room2.getRevision() === 1
      );
      assert.equal(textOf(room2.getSnapshot().value), 'doc_v1');
    },
  ],
  [
    'SyncServerRoom crash recovery replays WAL tail entries written after an older snapshot checkpoint',
    () => {
      const init: DocumentValue = { children: [p('start')] };
      const live = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 5, '_1'));
      const [e1] = alice.sync.flushOutbound();
      const adm1 = live.admit(e1);
      assert.ok(adm1.accepted && adm1.committed);
      alice.sync.acknowledgeServerEnvelope(adm1.committed);
      const checkpointAt1 = live.getSnapshot();

      alice.editor.tx((tx) => tx.insertText([0, 0], 7, '_2'));
      const [e2] = alice.sync.flushOutbound();
      const adm2 = live.admit(e2);
      assert.ok(adm2.accepted && adm2.committed);
      alice.sync.acknowledgeServerEnvelope(adm2.committed);

      alice.editor.tx((tx) => tx.insertText([0, 0], 9, '_3'));
      const [e3] = alice.sync.flushOutbound();
      const adm3 = live.admit(e3);
      assert.ok(adm3.accepted && adm3.committed);

      const recovered = new SyncServerRoom(checkpointAt1.value, {
        initialLog: live.getPersistedState().log,
        initialRevision: checkpointAt1.revision,
      });
      assert.equal(recovered.getRevision(), 3);
      assert.equal(textOf(recovered.getSnapshot().value), 'start_1_2_3');
      assert.equal(recovered.admit(e1).revision, 1);
      assert.equal(recovered.admit(e3).revision, 3);
      assert.equal(recovered.getRevision(), 3);
    },
  ],
  [
    'SyncServerRoom E2EE snapshot + log recovery preserves CAS and dedup across restart',
    () => {
      const cipher = makeXorCipher(0x42);
      const init: DocumentValue = { children: [p('enc')] };
      const room1 = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice', cipher });
      alice.editor.tx((tx) => tx.insertText([0, 0], 3, '!'));
      const [e1] = alice.sync.flushOutbound();
      assert.ok(room1.admit(e1).accepted);

      const saved = JSON.parse(JSON.stringify(room1.getPersistedState()));
      const room2 = new SyncServerRoom(saved.value, {
        initialLog: saved.log,
        initialRevision: saved.revision,
      });
      assert.equal(room2.getRevision(), 1);
      assert.equal(room2.admit(e1).revision, 1);
      const stale = room2.admit({
        ...e1,
        actorId: 'bob',
        baseRevision: 0,
        clientSeq: 1,
      });
      assert.equal(stale.accepted, false);
    },
  ],
  [
    'CloudflareSyncRoomAdapter serializes concurrent admits and recovers cleanly after hibernation reset',
    async () => {
      const map = new Map<string, unknown>();
      const storage: DurableStorageLike = {
        get: <T>(k: string) => Promise.resolve(map.get(k) as T | undefined),
        put: (k: string, v: unknown) => {
          map.set(k, JSON.parse(JSON.stringify(v)));
          return Promise.resolve();
        },
      };
      const init: DocumentValue = { children: [p('Z')] };
      const cf = new CloudflareSyncRoomAdapter(storage, 'room:1');
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'A'));
      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'B'));
      const [eA] = alice.sync.flushOutbound();
      const [eB] = bob.sync.flushOutbound();

      const [rA, rB] = await Promise.all([
        cf.admit(init, eA),
        cf.admit(init, eB),
      ]);
      assert.ok(rA.accepted && rB.accepted);

      cf.resetCache();
      const snap = await cf.getSnapshot(init);
      assert.equal(snap.revision, 2);
      assert.equal(textOf(snap.value), 'ABZ');
      const replay = await cf.admit(init, eA);
      assert.equal(replay.revision, 1);
      const afterReplay = await cf.getSnapshot(init);
      assert.equal(afterReplay.revision, 2);
    },
  ],
  [
    'CloudflareSyncRoomAdapter crash on storage.put failure invalidates cache without phantom state',
    async () => {
      const map = new Map<string, unknown>();
      let failNextPut = false;
      const storage: DurableStorageLike = {
        get: <T>(k: string) => Promise.resolve(map.get(k) as T | undefined),
        put: (k: string, v: unknown) => {
          if (failNextPut) {
            failNextPut = false;
            return Promise.reject(new Error('do-storage-quota-exceeded'));
          }
          map.set(k, JSON.parse(JSON.stringify(v)));
          return Promise.resolve();
        },
      };
      const init: DocumentValue = { children: [p('safe')] };
      const cf = new CloudflareSyncRoomAdapter(storage, 'room:crash');
      const alice = makeClient(init, { actorId: 'alice' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 4, '_1'));
      const [e1] = alice.sync.flushOutbound();
      const r1 = await cf.admit(init, e1);
      assert.ok(r1.accepted && r1.committed);
      alice.sync.acknowledgeServerEnvelope(r1.committed);

      alice.editor.tx((tx) => tx.insertText([0, 0], 6, '_LOST'));
      const [e2] = alice.sync.flushOutbound();
      failNextPut = true;
      await assert.rejects(
        () => cf.admit(init, e2),
        /do-storage-quota-exceeded/
      );

      const snap = await cf.getSnapshot(init);
      assert.equal(snap.revision, 1);
      assert.equal(textOf(snap.value), 'safe_1');

      const r2 = await cf.admit(init, e2);
      assert.ok(r2.accepted && r2.revision === 2);
      const afterR2 = await cf.getSnapshot(init);
      assert.equal(textOf(afterR2.value), 'safe_1_LOST');
    },
  ],
  [
    'PostgresSyncLogStore backed by real bun:sqlite recovers snapshot + WAL tail after crash',
    async () => {
      const db = new Database(':memory:');
      try {
        const exec = createSqlitePostgresExecutor(db);
        const pg = new PostgresSyncLogStore(exec);
        const init: DocumentValue = { children: [p('pg')] };
        const live = new SyncServerRoom(init);
        const alice = makeClient(init, { actorId: 'alice' });

        alice.editor.tx((tx) => tx.insertText([0, 0], 2, '_r1'));
        const [e1] = alice.sync.flushOutbound();
        const a1 = live.admit(e1);
        assert.ok(a1.accepted && a1.committed);
        alice.sync.acknowledgeServerEnvelope(a1.committed);
        await pg.append('doc-1', a1.committed);
        await pg.saveSnapshot('doc-1', live.getSnapshot());

        alice.editor.tx((tx) => tx.insertText([0, 0], 5, '_r2'));
        const [e2] = alice.sync.flushOutbound();
        const a2 = live.admit(e2);
        assert.ok(a2.accepted && a2.committed);
        alice.sync.acknowledgeServerEnvelope(a2.committed);
        await pg.append('doc-1', a2.committed);

        alice.editor.tx((tx) => tx.insertText([0, 0], 8, '_r3'));
        const [e3] = alice.sync.flushOutbound();
        const a3 = live.admit(e3);
        assert.ok(a3.accepted && a3.committed);
        await pg.append('doc-1', a3.committed);

        const recovered = await pg.recoverRoom('doc-1', init);
        assert.equal(recovered.getRevision(), 3);
        assert.equal(textOf(recovered.getSnapshot().value), 'pg_r1_r2_r3');
        assert.equal(recovered.admit(e1).revision, 1);
        assert.equal(recovered.admit(e3).revision, 3);
        const since1 = await pg.listSince('doc-1', 1);
        assert.equal(since1.length, 2);
      } finally {
        db.close();
      }
    },
  ],
  [
    'PostgresSyncLogStore rejects unsafe SQL table identifiers',
    () => {
      const noop: PostgresQueryExecutor = {
        query: () => Promise.resolve({ rows: [] }),
      };
      assert.throws(
        () => new PostgresSyncLogStore(noop, 'envelopes; DROP TABLE users')
      );
      assert.throws(
        () => new PostgresSyncLogStore(noop, 'ok_table', 'bad; --')
      );
    },
  ],
  [
    'LocalSyncStore (real bun:sqlite KV) recovers offline client pending outbound queue & converges with server',
    async () => {
      const db = new Database(':memory:');
      try {
        const store = new LocalSyncStore(createSqliteLocalKv(db));
        const init: DocumentValue = { children: [p('shared')] };
        const room = new SyncServerRoom(init);

        const alice1 = makeClient(init, { actorId: 'alice' });
        alice1.editor.tx((tx) => tx.insertText([0, 0], 6, '_fromA'));
        await store.save(
          'doc-x',
          alice1.editor.read.value(),
          alice1.sync.getPersistedState()
        );

        const bob = makeClient(init, { actorId: 'bob' });
        bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'fromB_'));
        const [envB] = bob.sync.flushOutbound();
        const admB = room.admit(envB);
        assert.ok(admB.accepted && admB.committed);
        bob.sync.acknowledgeServerEnvelope(admB.committed);

        const loaded = await store.load('doc-x');
        assert.ok(loaded !== null);
        const alice2 = makeClient(loaded.value, {
          initialState: loaded.syncState,
        });
        assert.equal(alice2.sync.flushOutbound().length, 1);
        assert.equal(alice2.sync.getPersistedState().nextClientSeq, 2);

        alice2.sync.applyRemoteEnvelope(admB.committed);
        const [rebasedA] = alice2.sync.flushOutbound();
        const admA = room.admit(rebasedA);
        assert.ok(admA.accepted && admA.committed);
        alice2.sync.acknowledgeServerEnvelope(admA.committed);
        bob.sync.applyRemoteEnvelope(admA.committed);

        assert.equal(textOf(room.getSnapshot().value), 'fromB_shared_fromA');
        assert.deepEqual(alice2.editor.read.value(), room.getSnapshot().value);
        assert.deepEqual(bob.editor.read.value(), room.getSnapshot().value);
      } finally {
        db.close();
      }
    },
  ],
  [
    'Client crash recovery preserves deduplication seenKeys so redelivery never produces xxZ',
    async () => {
      const store = new LocalSyncStore(createMemoryLocalSyncStorage());
      const init: DocumentValue = { children: [p('Z')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob1 = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'x'));
      const [env] = alice.sync.flushOutbound();
      const adm = room.admit(env);
      assert.ok(adm.accepted && adm.committed);

      bob1.sync.applyRemoteEnvelope(adm.committed);
      await store.save(
        'doc-dedup',
        bob1.editor.read.value(),
        bob1.sync.getPersistedState()
      );

      const loaded = await store.load('doc-dedup');
      assert.ok(loaded !== null);
      const bob2 = makeClient(loaded.value, {
        initialState: loaded.syncState,
      });
      assert.equal(bob2.sync.applyRemoteEnvelope(adm.committed), null);
      assert.equal(textOf(bob2.editor.read.value()), 'xZ');
    },
  ],
  [
    'LocalSyncStore rejects corrupt persisted payloads fail-closed',
    async () => {
      const kv = createMemoryLocalSyncStorage();
      const store = new LocalSyncStore(kv);
      await kv.put('editor:sync:local:bad', JSON.stringify({ version: 999 }));
      await assert.rejects(
        () => store.load('bad'),
        /Corrupt local sync record/
      );
      await store.remove('bad');
      assert.equal(await store.load('bad'), null);
    },
  ],
  [
    'SyncMeshHub deduplicates broadcasts and delivers to all peers except sender',
    () => {
      const hub = new SyncMeshHub();
      const recvA: WireEnvelopeV4[] = [];
      const recvB: WireEnvelopeV4[] = [];
      const leaveA = hub.join({ id: 'a', receive: (e) => recvA.push(e) });
      const leaveB = hub.join({ id: 'b', receive: (e) => recvB.push(e) });
      const env: WireEnvelopeV4 = {
        actorId: 'a',
        baseRevision: 0,
        clientSeq: 1,
        steps: [],
        timestamp: 1,
        version: 4,
      };
      hub.broadcast('a', env);
      hub.broadcast('a', env);
      assert.equal(recvA.length, 0);
      assert.equal(recvB.length, 1);
      leaveA();
      leaveB();
    },
  ],
  [
    'createLocalSyncChannel routes envelopes between tabs and cleans up on close',
    () => {
      const c1 = createLocalSyncChannel('room-local-test');
      const c2 = createLocalSyncChannel('room-local-test');
      const got1: WireEnvelopeV4[] = [];
      const got2: WireEnvelopeV4[] = [];
      c1.subscribe((e) => got1.push(e));
      c2.subscribe((e) => got2.push(e));
      const env: WireEnvelopeV4 = {
        actorId: 'a',
        baseRevision: 0,
        clientSeq: 1,
        steps: [],
        timestamp: 1,
        version: 4,
      };
      c1.post(env);
      assert.equal(got1.length, 0);
      assert.equal(got2.length, 1);
      c1.close();
      c2.close();
    },
  ],
  [
    'Adversarial #3: SyncServerRoom crash/hibernation recovery preserves actorBridges for pipelined offline queues',
    () => {
      const init: DocumentValue = { children: [p('')] };
      const room1 = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'AAA'));
      alice.editor.tx((tx) => tx.insertText([0, 0], 3, 'BBB'));
      const [eA1, eA2] = alice.sync.flushOutbound();
      assert.ok(eA1 && eA2);

      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'X'));
      const eB1 = must(bob.sync.flushOutbound()[0], 'eB1');

      const cB1 = room1.admit(eB1);
      const cA1 = room1.admit(eA1);
      assert.ok(cB1.accepted && cB1.revision === 1);
      assert.ok(cA1.accepted && cA1.revision === 2);

      const persisted = room1.getSnapshot();
      const persistedLog = room1.getEnvelopesSince(0);
      const room2 = new SyncServerRoom(persisted.value, {
        initialLog: persistedLog,
        initialRevision: persisted.revision,
      });

      const cA2 = room2.admit(eA2);
      assert.ok(
        cA2.accepted && cA2.committed && cA2.revision === 3,
        `Restarted room failed to admit pipelined eA2: ${cA2.reason}`
      );

      for (const env of room2.getEnvelopesSince(0)) {
        alice.sync.applyRemoteEnvelope(env);
        bob.sync.applyRemoteEnvelope(env);
      }
      const finalSnap = room2.getSnapshot().value;
      assert.equal(textOf(finalSnap), 'XAAABBB');
      assert.deepEqual(alice.editor.read.value(), finalSnap);
      assert.deepEqual(bob.editor.read.value(), finalSnap);
    },
  ],
];

// Suite 4: causalE2eeInvariants
interface SimDevice {
  readonly agreementKeyPair: CryptoKeyPair;
  readonly agreementPublicKey: string;
  readonly deviceId: string;
  readonly signingPublicKey: string;
}

async function makeSimDevice(deviceId: string): Promise<SimDevice> {
  const agreementKeyPair = await crypto.subtle.generateKey('X25519', false, [
    'deriveBits',
  ]);
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey('raw', agreementKeyPair.publicKey)
  );
  const sig = new Uint8Array(32);
  crypto.getRandomValues(sig);
  return {
    agreementKeyPair,
    agreementPublicKey: toBase64Url(rawPub),
    deviceId,
    signingPublicKey: toBase64Url(sig),
  };
}

async function epochKeyFingerprint(epochKey: CryptoKey): Promise<string> {
  const aes = await crypto.subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: new TextEncoder().encode('fp'),
      name: 'HKDF',
      salt: new Uint8Array(16),
    },
    epochKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt']
  );
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { iv: new Uint8Array(12), name: 'AES-GCM' },
      aes,
      new TextEncoder().encode('probe')
    )
  );
  return toBase64Url(ct);
}

async function sha256Str(s: string): Promise<string> {
  const d = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  );
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function createSignedEpoch(params: {
  readonly depth: number;
  readonly docId?: string;
  readonly members: readonly RatchetEpochMember[];
  readonly ops: readonly EpochMembershipOp[];
  readonly parentEpochIds: readonly string[];
  readonly parentTrees: readonly ReconstructedRatchetTree[];
  readonly revokedDeviceIds?: readonly string[];
  readonly signer: SimDevice;
  readonly spaceId?: string;
}): Promise<{
  readonly epoch: RatchetEpochLike;
  readonly epochKey: CryptoKey;
  readonly tree: ReconstructedRatchetTree;
}> {
  const spaceId = params.spaceId ?? 'space-m2';
  const docId = params.docId ?? 'doc-m2';
  const revoked = params.revokedDeviceIds ?? [];
  const membersHash = await computeMembersHash(params.members);
  const built = await buildRatchetTreeUpdate({
    depth: params.depth,
    docId,
    members: params.members,
    parentEpochIds: params.parentEpochIds,
    parentTrees: params.parentTrees,
    revokedOrExcludedDeviceIds: revoked,
    signerDeviceId: params.signer.deviceId,
    spaceId,
  });
  const sortedOps = sortMembershipOps(params.ops);
  const epochId = await sha256Str(
    JSON.stringify({
      depth: params.depth,
      docId,
      membersHash,
      ops: sortedOps,
      parentEpochIds: params.parentEpochIds.slice().sort(),
      signerDeviceId: params.signer.deviceId,
      spaceId,
      treeHash: built.update.treeHash,
    })
  );
  const epoch: RatchetEpochLike = {
    depth: params.depth,
    docId,
    epochId,
    membersHash,
    ops: sortedOps,
    parentEpochIds: params.parentEpochIds,
    revokedDeviceIds: revoked,
    signerDeviceId: params.signer.deviceId,
    spaceId,
    tree: built.update,
  };
  const verified = await verifyAndApplyRatchetTreeUpdate({
    epoch,
    members: params.members,
    parentTrees: params.parentTrees,
    revokedOrExcludedDeviceIds: revoked,
  });
  assert.equal(verified.ok, true, verified.ok ? '' : verified.message);
  return {
    epoch,
    epochKey: built.epochKey,
    tree: verified.ok ? verified.tree : built.tree,
  };
}

function makeMockDagEpoch(params: {
  readonly depth: number;
  readonly id: string;
  readonly ops: readonly EpochMembershipOp[];
  readonly parents: readonly string[];
  readonly signer: string;
}): RatchetEpochLike {
  return {
    depth: params.depth,
    docId: 'doc-dag',
    epochId: params.id,
    membersHash: 'mh',
    ops: params.ops,
    parentEpochIds: params.parents,
    revokedDeviceIds: [],
    signerDeviceId: params.signer,
    spaceId: 'space-dag',
    tree: {
      activeRootIndex: 0,
      capacity: 1,
      path: [],
      senderLeafIndex: 0,
      treeHash: 'th',
    },
  };
}

const mkMember = (
  id: string,
  role: 'admin' | 'edit' | 'read' = 'admin'
): RatchetMemberInput => ({
  agreementPublicKey: `pk-${id}`,
  deviceId: id,
  role,
  signingPublicKey: `sk-${id}`,
});

const causalE2eeTests: Array<readonly [string, () => void | Promise<void>]> = [
  [
    'BeeKEM power-of-two ratchet tree verify & unwrap parity across sizes 1, 2, 3, 5, 7, 8, 9, 32, 64',
    async () => {
      for (const size of [1, 2, 3, 5, 7, 8, 9, 32, 64]) {
        const devices = await Promise.all(
          Array.from({ length: size }, (_, i) => makeSimDevice(`dev-${i}`))
        );
        const members: RatchetEpochMember[] = devices.map((d, idx) => ({
          agreementPublicKey: d.agreementPublicKey,
          deviceId: d.deviceId,
          leafIndex: idx,
          role: idx === 0 ? 'admin' : 'edit',
          signingPublicKey: d.signingPublicKey,
        }));
        const gen = await createSignedEpoch({
          depth: 0,
          members,
          ops: members.map((m) => ({ kind: 'add', member: m })),
          parentEpochIds: [],
          parentTrees: [],
          signer: devices[0],
        });
        const expectedFp = await epochKeyFingerprint(gen.epochKey);
        const checkIndices =
          size <= 9
            ? devices.map((_, i) => i)
            : [0, 1, Math.floor(size / 2), size - 2, size - 1];
        for (const idx of checkIndices) {
          const d = devices[idx];
          const unwrapped = await unwrapRatchetEpochKey({
            agreementPrivateKey: d.agreementKeyPair.privateKey,
            deviceId: d.deviceId,
            epoch: gen.epoch,
            tree: gen.tree,
          });
          assert.equal(
            await epochKeyFingerprint(unwrapped),
            expectedFp,
            `Unwrap mismatch for size=${size} dev=${d.deviceId}`
          );
        }
      }
    },
  ],
  [
    'Tampered ratchet treeHash and secretCommit fail closed',
    async () => {
      const [a, b] = await Promise.all([
        makeSimDevice('a'),
        makeSimDevice('b'),
      ]);
      const members: RatchetEpochMember[] = [
        { ...a, leafIndex: 0, role: 'admin' },
        { ...b, leafIndex: 1, role: 'edit' },
      ];
      const gen = await createSignedEpoch({
        depth: 0,
        members,
        ops: members.map((m) => ({ kind: 'add', member: m })),
        parentEpochIds: [],
        parentTrees: [],
        signer: a,
      });

      const badHashEpoch: RatchetEpochLike = {
        ...gen.epoch,
        tree: { ...gen.epoch.tree, treeHash: '0'.repeat(64) },
      };
      const ver = await verifyAndApplyRatchetTreeUpdate({
        epoch: badHashEpoch,
        members,
        parentTrees: [],
        revokedOrExcludedDeviceIds: [],
      });
      assert.equal(ver.ok, false);

      const badCommitEpoch: RatchetEpochLike = {
        ...gen.epoch,
        tree: {
          ...gen.epoch.tree,
          path: gen.epoch.tree.path.map((entry) => ({
            ...entry,
            secretCommit: 'f'.repeat(64),
          })),
        },
      };
      await assert.rejects(
        () =>
          unwrapRatchetEpochKey({
            agreementPrivateKey: b.agreementKeyPair.privateKey,
            deviceId: b.deviceId,
            epoch: badCommitEpoch,
            tree: gen.tree,
          }),
        /secretCommit/
      );
    },
  ],
  [
    'Revoked genesis-creator confidentiality WITH full pre-removal key state retained',
    async () => {
      const [founder, junior, member] = await Promise.all([
        makeSimDevice('founder'),
        makeSimDevice('junior'),
        makeSimDevice('member'),
      ]);
      const m0: RatchetEpochMember[] = [
        { ...founder, leafIndex: 0, role: 'admin' },
        { ...junior, leafIndex: 1, role: 'admin' },
        { ...member, leafIndex: 2, role: 'edit' },
      ];
      const ep0 = await createSignedEpoch({
        depth: 0,
        members: m0,
        ops: m0.map((m) => ({ kind: 'add', member: m })),
        parentEpochIds: [],
        parentTrees: [],
        signer: founder,
      });

      const m1: RatchetEpochMember[] = [
        { ...junior, leafIndex: 1, role: 'admin' },
        { ...member, leafIndex: 2, role: 'edit' },
      ];
      const ep1 = await createSignedEpoch({
        depth: 1,
        members: m1,
        ops: [{ deviceId: 'founder', kind: 'revoke' }],
        parentEpochIds: [ep0.epoch.epochId],
        parentTrees: [ep0.tree],
        revokedDeviceIds: ['founder'],
        signer: junior,
      });

      const fp1 = await epochKeyFingerprint(ep1.epochKey);
      const juniorKey = await unwrapRatchetEpochKey({
        agreementPrivateKey: junior.agreementKeyPair.privateKey,
        deviceId: 'junior',
        epoch: ep1.epoch,
        tree: ep1.tree,
      });
      const memberKey = await unwrapRatchetEpochKey({
        agreementPrivateKey: member.agreementKeyPair.privateKey,
        deviceId: 'member',
        epoch: ep1.epoch,
        tree: ep1.tree,
      });
      assert.equal(await epochKeyFingerprint(juniorKey), fp1);
      assert.equal(await epochKeyFingerprint(memberKey), fp1);

      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: founder.agreementKeyPair.privateKey,
          deviceId: 'founder',
          epoch: ep1.epoch,
          tree: ep1.tree,
        })
      );
      const forgedTree: ReconstructedRatchetTree = {
        ...ep1.tree,
        leavesByDeviceId: new Map([
          ...ep1.tree.leavesByDeviceId,
          ['founder', m0[0]],
        ]),
        leavesByIndex: new Map([...ep1.tree.leavesByIndex, [0, m0[0]]]),
      };
      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: founder.agreementKeyPair.privateKey,
          deviceId: 'founder',
          epoch: ep1.epoch,
          tree: forgedTree,
        })
      );
    },
  ],
  [
    'WebCrypto AES-256-GCM AAD-bound envelope encrypt/decrypt rejects tampering, wrong AAD, and wrong epoch key',
    async () => {
      const [a, b] = await Promise.all([
        makeSimDevice('a'),
        makeSimDevice('b'),
      ]);
      const m: RatchetEpochMember[] = [
        { ...a, leafIndex: 0, role: 'admin' },
        { ...b, leafIndex: 1, role: 'edit' },
      ];
      const ep1 = await createSignedEpoch({
        depth: 0,
        members: m,
        ops: m.map((x) => ({ kind: 'add', member: x })),
        parentEpochIds: [],
        parentTrees: [],
        signer: a,
      });
      const ep2 = await createSignedEpoch({
        depth: 1,
        members: m,
        ops: [],
        parentEpochIds: [ep1.epoch.epochId],
        parentTrees: [ep1.tree],
        signer: a,
      });

      const aad = 'space-1|doc-1|epoch-1';
      const encrypted = await encryptAeadPayload(
        ep1.epochKey,
        aad,
        '{"secret":42}'
      );
      const decrypted = await decryptAeadPayload(ep1.epochKey, aad, encrypted);
      assert.equal(decrypted, '{"secret":42}');

      await assert.rejects(() =>
        decryptAeadPayload(ep1.epochKey, 'space-1|doc-2|epoch-1', encrypted)
      );
      await assert.rejects(() =>
        decryptAeadPayload(ep2.epochKey, aad, encrypted)
      );
      const tampered = {
        ...encrypted,
        ciphertext:
          encrypted.ciphertext.slice(0, -2) +
          (encrypted.ciphertext.endsWith('AA') ? 'BB' : 'AA'),
      };
      await assert.rejects(() =>
        decryptAeadPayload(ep1.epochKey, aad, tampered)
      );
    },
  ],
  [
    'Causal Authority DAG: permutation invariance across all orderings of concurrent branches',
    () => {
      const g = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [
          { kind: 'add', member: mkMember('A', 'admin') },
          { kind: 'add', member: mkMember('B', 'admin') },
        ],
        parents: [],
        signer: 'A',
      });
      const e1 = makeMockDagEpoch({
        depth: 1,
        id: 'e1',
        ops: [{ kind: 'add', member: mkMember('C', 'edit') }],
        parents: ['e0'],
        signer: 'A',
      });
      const e2 = makeMockDagEpoch({
        depth: 1,
        id: 'e2',
        ops: [{ kind: 'add', member: mkMember('D', 'edit') }],
        parents: ['e0'],
        signer: 'B',
      });
      const e3 = makeMockDagEpoch({
        depth: 1,
        id: 'e3',
        ops: [{ kind: 'add', member: mkMember('E', 'read') }],
        parents: ['e0'],
        signer: 'B',
      });

      const all = [g, e1, e2, e3];
      const perms = [
        ['e1', 'e2', 'e3'],
        ['e1', 'e3', 'e2'],
        ['e2', 'e1', 'e3'],
        ['e2', 'e3', 'e1'],
        ['e3', 'e1', 'e2'],
        ['e3', 'e2', 'e1'],
      ];
      let baseline: string | null = null;
      for (const tips of perms) {
        const map = new Map(all.map((e) => [e.epochId, e]));
        const res = resolveCausalAuthorityDag({
          epochsById: map,
          tipEpochIds: tips,
        });
        const serialized = JSON.stringify(res.members);
        if (baseline === null) baseline = serialized;
        else assert.equal(serialized, baseline);
      }
    },
  ],
  [
    'Causal Authority DAG: unilateral stolen-founder-laptop revocation excludes founder concurrent add',
    () => {
      const e0 = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [
          { kind: 'add', member: mkMember('founder', 'admin') },
          { kind: 'add', member: mkMember('junior', 'admin') },
        ],
        parents: [],
        signer: 'founder',
      });
      const eAttack = makeMockDagEpoch({
        depth: 1,
        id: 'eAttack',
        ops: [{ kind: 'add', member: mkMember('attacker', 'admin') }],
        parents: ['e0'],
        signer: 'founder',
      });
      const eRevoke = makeMockDagEpoch({
        depth: 1,
        id: 'eRevoke',
        ops: [{ deviceId: 'founder', kind: 'revoke' }],
        parents: ['e0'],
        signer: 'junior',
      });
      const map = new Map([e0, eAttack, eRevoke].map((e) => [e.epochId, e]));
      const res = resolveCausalAuthorityDag({
        epochsById: map,
        tipEpochIds: ['eAttack', 'eRevoke'],
      });
      const ids = res.members.map((m) => m.deviceId);
      assert.deepEqual(ids, ['junior']);
      assert.ok(res.excludedEpochIds.has('eAttack'));
    },
  ],
  [
    'Causal Authority DAG: mutual admin revocation uses pre-fork seniority so >= 1 admin survives',
    () => {
      const e0 = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [{ kind: 'add', member: mkMember('senior', 'admin') }],
        parents: [],
        signer: 'senior',
      });
      const e1 = makeMockDagEpoch({
        depth: 1,
        id: 'e1',
        ops: [{ kind: 'add', member: mkMember('junior', 'admin') }],
        parents: ['e0'],
        signer: 'senior',
      });
      const eRevJ = makeMockDagEpoch({
        depth: 2,
        id: 'eRevJ',
        ops: [{ deviceId: 'junior', kind: 'revoke' }],
        parents: ['e1'],
        signer: 'senior',
      });
      const eRevS = makeMockDagEpoch({
        depth: 2,
        id: 'eRevS',
        ops: [{ deviceId: 'senior', kind: 'revoke' }],
        parents: ['e1'],
        signer: 'junior',
      });
      const map = new Map([e0, e1, eRevJ, eRevS].map((e) => [e.epochId, e]));
      const res = resolveCausalAuthorityDag({
        epochsById: map,
        tipEpochIds: ['eRevJ', 'eRevS'],
      });
      assert.deepEqual(
        res.members.map((m) => m.deviceId),
        ['senior']
      );
      assert.ok(res.members.some((m) => m.role === 'admin'));
    },
  ],
  [
    'Causal Authority DAG: 3-admin cycle (A->B->C->A) + merge associativity',
    () => {
      const e0 = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [{ kind: 'add', member: mkMember('A', 'admin') }],
        parents: [],
        signer: 'A',
      });
      const e1 = makeMockDagEpoch({
        depth: 1,
        id: 'e1',
        ops: [{ kind: 'add', member: mkMember('B', 'admin') }],
        parents: ['e0'],
        signer: 'A',
      });
      const e2 = makeMockDagEpoch({
        depth: 2,
        id: 'e2',
        ops: [{ kind: 'add', member: mkMember('C', 'admin') }],
        parents: ['e1'],
        signer: 'B',
      });
      const rAB = makeMockDagEpoch({
        depth: 3,
        id: 'rAB',
        ops: [{ deviceId: 'B', kind: 'revoke' }],
        parents: ['e2'],
        signer: 'A',
      });
      const rBC = makeMockDagEpoch({
        depth: 3,
        id: 'rBC',
        ops: [{ deviceId: 'C', kind: 'revoke' }],
        parents: ['e2'],
        signer: 'B',
      });
      const rCA = makeMockDagEpoch({
        depth: 3,
        id: 'rCA',
        ops: [{ deviceId: 'A', kind: 'revoke' }],
        parents: ['e2'],
        signer: 'C',
      });

      const baseMap = new Map(
        [e0, e1, e2, rAB, rBC, rCA].map((e) => [e.epochId, e])
      );
      const all3 = resolveCausalAuthorityDag({
        epochsById: baseMap,
        tipEpochIds: ['rAB', 'rBC', 'rCA'],
      });
      assert.ok(
        all3.members.some((m) => m.deviceId === 'A' && m.role === 'admin')
      );

      const mLeft = makeMockDagEpoch({
        depth: 4,
        id: 'mLeft',
        ops: [],
        parents: ['rAB', 'rBC'],
        signer: 'A',
      });
      const mRight = makeMockDagEpoch({
        depth: 4,
        id: 'mRight',
        ops: [],
        parents: ['rBC', 'rCA'],
        signer: 'C',
      });
      const leftMap = new Map([...baseMap, ['mLeft', mLeft]]);
      const rightMap = new Map([...baseMap, ['mRight', mRight]]);
      const resL = resolveCausalAuthorityDag({
        epochsById: leftMap,
        tipEpochIds: ['mLeft', 'rCA'],
      });
      const resR = resolveCausalAuthorityDag({
        epochsById: rightMap,
        tipEpochIds: ['rAB', 'mRight'],
      });
      assert.deepEqual(resL.members, resR.members);
      assert.deepEqual(resL.members, all3.members);
    },
  ],
  [
    'Causal Authority DAG: transitive exclusion of compromised-admin accomplices (A -> M -> E)',
    () => {
      const e0 = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [
          { kind: 'add', member: mkMember('A', 'admin') },
          { kind: 'add', member: mkMember('B', 'admin') },
        ],
        parents: [],
        signer: 'A',
      });
      const eAM = makeMockDagEpoch({
        depth: 1,
        id: 'eAM',
        ops: [{ kind: 'add', member: mkMember('M', 'admin') }],
        parents: ['e0'],
        signer: 'A',
      });
      const eME = makeMockDagEpoch({
        depth: 2,
        id: 'eME',
        ops: [{ kind: 'add', member: mkMember('E', 'edit') }],
        parents: ['eAM'],
        signer: 'M',
      });
      const eRevA = makeMockDagEpoch({
        depth: 1,
        id: 'eRevA',
        ops: [{ deviceId: 'A', kind: 'revoke' }],
        parents: ['e0'],
        signer: 'B',
      });
      const map = new Map([e0, eAM, eME, eRevA].map((e) => [e.epochId, e]));
      const res = resolveCausalAuthorityDag({
        epochsById: map,
        tipEpochIds: ['eME', 'eRevA'],
      });
      assert.deepEqual(
        res.members.map((m) => m.deviceId),
        ['B']
      );
      assert.ok(res.excludedEpochIds.has('eAM'));
      assert.ok(res.excludedEpochIds.has('eME'));
    },
  ],
  [
    'Causal Authority DAG: concurrent add leaf-slot collision deterministically relocates to distinct slots',
    () => {
      const e0 = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [
          { kind: 'add', member: mkMember('A', 'admin') },
          { kind: 'add', member: mkMember('B', 'admin') },
        ],
        parents: [],
        signer: 'A',
      });
      const eAddC = makeMockDagEpoch({
        depth: 1,
        id: 'eAddC',
        ops: [{ kind: 'add', member: mkMember('C', 'edit') }],
        parents: ['e0'],
        signer: 'A',
      });
      const eAddD = makeMockDagEpoch({
        depth: 1,
        id: 'eAddD',
        ops: [{ kind: 'add', member: mkMember('D', 'edit') }],
        parents: ['e0'],
        signer: 'B',
      });
      const map = new Map([e0, eAddC, eAddD].map((e) => [e.epochId, e]));
      const res = resolveCausalAuthorityDag({
        epochsById: map,
        tipEpochIds: ['eAddC', 'eAddD'],
      });
      assert.equal(res.members.length, 4);
      const leafSlots = new Set(res.members.map((m) => m.leafIndex));
      assert.equal(leafSlots.size, 4);
    },
  ],
  [
    'Causal Authority DAG: revoke beats concurrent add & role downgrade wins',
    () => {
      const e0 = makeMockDagEpoch({
        depth: 0,
        id: 'e0',
        ops: [
          { kind: 'add', member: mkMember('A', 'admin') },
          { kind: 'add', member: mkMember('B', 'admin') },
          { kind: 'add', member: mkMember('U', 'edit') },
        ],
        parents: [],
        signer: 'A',
      });
      const eUp = makeMockDagEpoch({
        depth: 1,
        id: 'eUp',
        ops: [{ deviceId: 'U', kind: 'set-role', role: 'admin' }],
        parents: ['e0'],
        signer: 'A',
      });
      const eDown = makeMockDagEpoch({
        depth: 1,
        id: 'eDown',
        ops: [{ deviceId: 'U', kind: 'set-role', role: 'read' }],
        parents: ['e0'],
        signer: 'B',
      });
      const map = new Map([e0, eUp, eDown].map((e) => [e.epochId, e]));
      const res = resolveCausalAuthorityDag({
        epochsById: map,
        tipEpochIds: ['eUp', 'eDown'],
      });
      const u = res.members.find((m) => m.deviceId === 'U');
      assert.equal(u?.role, 'read');
    },
  ],
  [
    '50-seed random multi-admin offline partition fuzzing converges with full ratchet unwrap parity',
    async () => {
      const pool = await Promise.all(
        ['A', 'B', 'C', 'D', 'E', 'F'].map((id) => makeSimDevice(id))
      );
      const byId = new Map(pool.map((d) => [d.deviceId, d]));

      for (let seed = 1; seed <= 50; seed += 1) {
        const rng = createRng(seed * 4099 + 7);
        const epochs = new Map<string, RatchetEpochLike>();
        const genesis = makeMockDagEpoch({
          depth: 0,
          id: 'g0',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: pool[0].agreementPublicKey,
                deviceId: 'A',
                role: 'admin',
                signingPublicKey: pool[0].signingPublicKey,
              },
            },
            {
              kind: 'add',
              member: {
                agreementPublicKey: pool[1].agreementPublicKey,
                deviceId: 'B',
                role: 'admin',
                signingPublicKey: pool[1].signingPublicKey,
              },
            },
            {
              kind: 'add',
              member: {
                agreementPublicKey: pool[2].agreementPublicKey,
                deviceId: 'C',
                role: 'admin',
                signingPublicKey: pool[2].signingPublicKey,
              },
            },
          ],
          parents: [],
          signer: 'A',
        });
        epochs.set('g0', genesis);

        const tips: string[] = [];
        const admins = ['A', 'B', 'C'];
        for (let br = 0; br < 3; br += 1) {
          const signer = admins[br];
          const ops: EpochMembershipOp[] = [];
          const action = rng.int(3);
          if (action === 0) {
            const target = pool[3 + br];
            ops.push({
              kind: 'add',
              member: {
                agreementPublicKey: target.agreementPublicKey,
                deviceId: target.deviceId,
                role: rng.bool() ? 'edit' : 'read',
                signingPublicKey: target.signingPublicKey,
              },
            });
          } else if (action === 1) {
            const victim = admins[(br + 1 + rng.int(2)) % 3];
            ops.push({ deviceId: victim, kind: 'revoke' });
          } else {
            const target = pool[3 + (br % 3)];
            ops.push({
              kind: 'add',
              member: {
                agreementPublicKey: target.agreementPublicKey,
                deviceId: target.deviceId,
                role: 'edit',
                signingPublicKey: target.signingPublicKey,
              },
            });
          }
          const id = `b_${seed}_${br}`;
          epochs.set(
            id,
            makeMockDagEpoch({ depth: 1, id, ops, parents: ['g0'], signer })
          );
          tips.push(id);
        }

        const resFwd = resolveCausalAuthorityDag({
          epochsById: epochs,
          tipEpochIds: tips,
        });
        const resRev = resolveCausalAuthorityDag({
          epochsById: epochs,
          tipEpochIds: [...tips].reverse(),
        });
        assert.deepEqual(resFwd.members, resRev.members);
        assert.ok(
          resFwd.members.some((m) => m.role === 'admin'),
          `seed=${seed}: zero admins survived!`
        );

        const survivingAdmin = must(
          resFwd.members.find((m) => m.role === 'admin'),
          'surviving admin'
        );
        const mergeEp = await createSignedEpoch({
          depth: 2,
          members: resFwd.members,
          ops: [],
          parentEpochIds: tips,
          parentTrees: [],
          revokedDeviceIds: resFwd.revokedDeviceIds,
          signer: must(byId.get(survivingAdmin.deviceId), 'admin device'),
        });
        const expectedFp = await epochKeyFingerprint(mergeEp.epochKey);
        for (const m of resFwd.members) {
          const dev = must(byId.get(m.deviceId), 'member device');
          const k = await unwrapRatchetEpochKey({
            agreementPrivateKey: dev.agreementKeyPair.privateKey,
            deviceId: dev.deviceId,
            epoch: mergeEp.epoch,
            tree: mergeEp.tree,
          });
          assert.equal(await epochKeyFingerprint(k), expectedFp);
        }
        for (const revId of resFwd.revokedDeviceIds) {
          const revDev = byId.get(revId);
          if (!revDev) continue;
          await assert.rejects(() =>
            unwrapRatchetEpochKey({
              agreementPrivateKey: revDev.agreementKeyPair.privateKey,
              deviceId: revId,
              epoch: mergeEp.epoch,
              tree: mergeEp.tree,
            })
          );
        }
      }
    },
  ],
  [
    'Adversarial #8a: 4-device multi-epoch unwrap succeeds when a different admin signs ep1 over surviving internal node',
    async () => {
      const [devA, devB, devC, devD] = await Promise.all([
        makeSimDevice('A'),
        makeSimDevice('B'),
        makeSimDevice('C'),
        makeSimDevice('D'),
      ]);
      const members0: RatchetEpochMember[] = [
        {
          agreementPublicKey: devA.agreementPublicKey,
          deviceId: 'A',
          leafIndex: 0,
          role: 'admin',
          signingPublicKey: devA.signingPublicKey,
        },
        {
          agreementPublicKey: devB.agreementPublicKey,
          deviceId: 'B',
          leafIndex: 1,
          role: 'edit',
          signingPublicKey: devB.signingPublicKey,
        },
        {
          agreementPublicKey: devC.agreementPublicKey,
          deviceId: 'C',
          leafIndex: 2,
          role: 'admin',
          signingPublicKey: devC.signingPublicKey,
        },
        {
          agreementPublicKey: devD.agreementPublicKey,
          deviceId: 'D',
          leafIndex: 3,
          role: 'edit',
          signingPublicKey: devD.signingPublicKey,
        },
      ];

      const ep0 = await createSignedEpoch({
        depth: 0,
        members: members0,
        ops: members0.map((m) => ({ kind: 'add', member: m })),
        parentEpochIds: [],
        parentTrees: [],
        signer: devA,
      });

      const members1 = members0.filter((m) => m.deviceId !== 'D');
      const ep1 = await createSignedEpoch({
        depth: 1,
        members: members1,
        ops: [{ deviceId: 'D', kind: 'revoke' }],
        parentEpochIds: [ep0.epoch.epochId],
        parentTrees: [ep0.tree],
        revokedDeviceIds: ['D'],
        signer: devC,
      });

      const expectedFp1 = await epochKeyFingerprint(ep1.epochKey);
      const epochsById = new Map<string, RatchetEpochLike>([
        [ep0.epoch.epochId, ep0.epoch],
        [ep1.epoch.epochId, ep1.epoch],
      ]);
      const treesByEpochId = new Map<string, ReconstructedRatchetTree>([
        [ep0.epoch.epochId, ep0.tree],
        [ep1.epoch.epochId, ep1.tree],
      ]);

      for (const dev of [devA, devB, devC]) {
        const secrets = new Map<string, Uint8Array>();
        await unwrapRatchetEpochKey({
          agreementPrivateKey: dev.agreementKeyPair.privateKey,
          deviceId: dev.deviceId,
          epoch: ep0.epoch,
          outNodeSecrets: secrets,
          tree: ep0.tree,
        });
        const k1 = await unwrapRatchetEpochKey({
          agreementPrivateKey: dev.agreementKeyPair.privateKey,
          deviceId: dev.deviceId,
          epoch: ep1.epoch,
          outNodeSecrets: secrets,
          priorNodeSecrets: secrets,
          tree: ep1.tree,
        });
        assert.equal(
          await epochKeyFingerprint(k1),
          expectedFp1,
          `Stateful multi-epoch unwrap mismatch for ${dev.deviceId}`
        );

        const k1Stateless = await unwrapRatchetEpochKey({
          agreementPrivateKey: dev.agreementKeyPair.privateKey,
          deviceId: dev.deviceId,
          epoch: ep1.epoch,
          epochsById,
          tree: ep1.tree,
          treesByEpochId,
        });
        assert.equal(
          await epochKeyFingerprint(k1Stateless),
          expectedFp1,
          `Stateless multi-epoch unwrap mismatch for ${dev.deviceId}`
        );
      }

      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: devD.agreementKeyPair.privateKey,
          deviceId: 'D',
          epoch: ep1.epoch,
          epochsById,
          tree: ep1.tree,
          treesByEpochId,
        })
      );
    },
  ],
  [
    'Adversarial #8b: 64-device warm Merkle digest gate (<=30) + 500-device churn+merge O(log N) work-count gate (<=48 wraps)',
    async () => {
      const measureDigestsAndEncrypts = async <T>(
        fn: () => Promise<T>
      ): Promise<{
        readonly digests: number;
        readonly encrypts: number;
        readonly result: T;
      }> => {
        const { subtle } = crypto;
        const origDigest = subtle.digest.bind(subtle);
        const origEncrypt = subtle.encrypt.bind(subtle);
        let digests = 0;
        let encrypts = 0;
        subtle.digest = (...args: Parameters<SubtleCrypto['digest']>) => {
          digests += 1;
          return origDigest(...args);
        };
        subtle.encrypt = (...args: Parameters<SubtleCrypto['encrypt']>) => {
          encrypts += 1;
          return origEncrypt(...args);
        };
        try {
          const result = await fn();
          return { digests, encrypts, result };
        } finally {
          subtle.digest = origDigest;
          subtle.encrypt = origEncrypt;
        }
      };

      const makeDevicePool = async (n: number): Promise<SimDevice[]> => {
        const out: SimDevice[] = [];
        for (let i = 0; i < n; i += 1) {
          out.push(await makeSimDevice(`dev-${String(i).padStart(4, '0')}`));
        }
        return out;
      };

      {
        const devs64 = await makeDevicePool(64);
        const members64: RatchetEpochMember[] = devs64.map((d, i) => ({
          agreementPublicKey: d.agreementPublicKey,
          deviceId: d.deviceId,
          leafIndex: i,
          role: i < 2 ? 'admin' : 'edit',
          signingPublicKey: d.signingPublicKey,
        }));
        const hashCache = new Map<string, string>();
        const built0 = await buildRatchetTreeUpdate({
          depth: 0,
          docId: 'doc-64',
          epochId: 'ep0-64',
          hashCache,
          members: members64,
          parentEpochIds: [],
          parentTrees: [],
          revokedOrExcludedDeviceIds: [],
          signerDeviceId: devs64[0].deviceId,
          spaceId: 'space-64',
        });
        const ep0: RatchetEpochLike = {
          depth: 0,
          docId: 'doc-64',
          epochId: 'ep0-64',
          membersHash: await computeMembersHash(members64),
          ops: [],
          parentEpochIds: [],
          revokedDeviceIds: [],
          signerDeviceId: devs64[0].deviceId,
          spaceId: 'space-64',
          tree: built0.update,
        };
        const v0 = await verifyAndApplyRatchetTreeUpdate({
          epoch: ep0,
          hashCache,
          members: members64,
          parentTrees: [],
          revokedOrExcludedDeviceIds: [],
        });
        assert.equal(v0.ok, true);
        if (!v0.ok) throw new Error(v0.message);

        const membersNext = members64.filter((m) => m.leafIndex !== 63);
        await buildRatchetTreeUpdate({
          depth: 1,
          docId: 'doc-64',
          epochId: 'ep1-64',
          hashCache,
          members: membersNext,
          parentEpochIds: ['ep0-64'],
          parentTrees: [v0.tree],
          revokedOrExcludedDeviceIds: [devs64[63].deviceId],
          signerDeviceId: devs64[1].deviceId,
          spaceId: 'space-64',
        });
        const membersNext2 = membersNext.filter((m) => m.leafIndex !== 62);
        const { digests: warmDigests2 } = await measureDigestsAndEncrypts(() =>
          buildRatchetTreeUpdate({
            depth: 2,
            docId: 'doc-64',
            epochId: 'ep2-64',
            hashCache,
            members: membersNext2,
            parentEpochIds: ['ep0-64'],
            parentTrees: [v0.tree],
            revokedOrExcludedDeviceIds: [
              devs64[63].deviceId,
              devs64[62].deviceId,
            ],
            signerDeviceId: devs64[1].deviceId,
            spaceId: 'space-64',
          })
        );
        assert.ok(
          warmDigests2 <= 30,
          `Warm 64-device update exploded to ${warmDigests2} SHA-256 digests (expected <= 30)`
        );
      }

      const N = 500;
      const pool = await makeDevicePool(N + 2);
      const initialMembers: RatchetEpochMember[] = pool
        .slice(0, N)
        .map((d, i) => ({
          agreementPublicKey: d.agreementPublicKey,
          deviceId: d.deviceId,
          leafIndex: i,
          role: i < 2 ? 'admin' : 'edit',
          signingPublicKey: d.signingPublicKey,
        }));
      const byId = new Map(pool.map((d) => [d.deviceId, d]));
      const hashCache500 = new Map<string, string>();
      const epochsById = new Map<string, RatchetEpochLike>();
      const treesByEpochId = new Map<string, ReconstructedRatchetTree>();

      const buildAndVerify = async (opts: {
        readonly depth: number;
        readonly id: string;
        readonly members: readonly RatchetEpochMember[];
        readonly parentEpochIds: readonly string[];
        readonly parentTrees: readonly ReconstructedRatchetTree[];
        readonly revoked: readonly string[];
        readonly signerId: string;
      }) => {
        const built = await buildRatchetTreeUpdate({
          depth: opts.depth,
          docId: 'doc-500',
          epochId: opts.id,
          hashCache: hashCache500,
          members: opts.members,
          parentEpochIds: opts.parentEpochIds,
          parentTrees: opts.parentTrees,
          revokedOrExcludedDeviceIds: opts.revoked,
          signerDeviceId: opts.signerId,
          spaceId: 'space-500',
        });
        const epoch: RatchetEpochLike = {
          depth: opts.depth,
          docId: 'doc-500',
          epochId: opts.id,
          membersHash: await computeMembersHash(opts.members),
          ops: [],
          parentEpochIds: opts.parentEpochIds,
          revokedDeviceIds: opts.revoked,
          signerDeviceId: opts.signerId,
          spaceId: 'space-500',
          tree: built.update,
        };
        const v = await verifyAndApplyRatchetTreeUpdate({
          epoch,
          hashCache: hashCache500,
          members: opts.members,
          parentTrees: opts.parentTrees,
          revokedOrExcludedDeviceIds: opts.revoked,
        });
        assert.equal(v.ok, true, v.ok ? '' : v.message);
        if (!v.ok) throw new Error(v.message);
        epochsById.set(opts.id, epoch);
        treesByEpochId.set(opts.id, v.tree);
        return { epoch, epochKey: built.epochKey, tree: v.tree };
      };

      const gen = await buildAndVerify({
        depth: 0,
        id: 'ep-gen-500',
        members: initialMembers,
        parentEpochIds: [],
        parentTrees: [],
        revoked: [],
        signerId: pool[0].deviceId,
      });

      const victimA = initialMembers[10];
      const addA = pool[N];
      const membersA = [
        ...initialMembers.filter((m) => m.leafIndex !== 10),
        {
          agreementPublicKey: addA.agreementPublicKey,
          deviceId: addA.deviceId,
          leafIndex: 10,
          role: 'edit' as const,
          signingPublicKey: addA.signingPublicKey,
        },
      ].sort((a, b) => a.leafIndex - b.leafIndex);

      const brA = await buildAndVerify({
        depth: 1,
        id: 'ep-brA-500',
        members: membersA,
        parentEpochIds: [gen.epoch.epochId],
        parentTrees: [gen.tree],
        revoked: [victimA.deviceId],
        signerId: pool[0].deviceId,
      });

      const victimB = initialMembers[400];
      const addB = pool[N + 1];
      const membersB = [
        ...initialMembers.filter((m) => m.leafIndex !== 400),
        {
          agreementPublicKey: addB.agreementPublicKey,
          deviceId: addB.deviceId,
          leafIndex: 400,
          role: 'edit' as const,
          signingPublicKey: addB.signingPublicKey,
        },
      ].sort((a, b) => a.leafIndex - b.leafIndex);

      const brB = await buildAndVerify({
        depth: 1,
        id: 'ep-brB-500',
        members: membersB,
        parentEpochIds: [gen.epoch.epochId],
        parentTrees: [gen.tree],
        revoked: [victimB.deviceId],
        signerId: pool[1].deviceId,
      });

      const mergedMembers = [
        ...initialMembers.filter(
          (m) => m.leafIndex !== 10 && m.leafIndex !== 400
        ),
        {
          agreementPublicKey: addA.agreementPublicKey,
          deviceId: addA.deviceId,
          leafIndex: 10,
          role: 'edit' as const,
          signingPublicKey: addA.signingPublicKey,
        },
        {
          agreementPublicKey: addB.agreementPublicKey,
          deviceId: addB.deviceId,
          leafIndex: 400,
          role: 'edit' as const,
          signingPublicKey: addB.signingPublicKey,
        },
      ].sort((a, b) => a.leafIndex - b.leafIndex);

      const {
        digests: mergeDigests,
        encrypts: mergeEncrypts,
        result: mergeBuilt,
      } = await measureDigestsAndEncrypts(() =>
        buildRatchetTreeUpdate({
          depth: 2,
          docId: 'doc-500',
          epochId: 'ep-merge-500',
          hashCache: hashCache500,
          members: mergedMembers,
          parentEpochIds: [brA.epoch.epochId, brB.epoch.epochId],
          parentTrees: [brA.tree, brB.tree],
          revokedOrExcludedDeviceIds: [victimA.deviceId, victimB.deviceId],
          signerDeviceId: pool[0].deviceId,
          spaceId: 'space-500',
        })
      );

      const treeHeight = Math.log2(mergeBuilt.update.capacity);
      const mergeWraps = mergeBuilt.update.path.reduce(
        (sum, entry) => sum + entry.ciphertexts.length,
        0
      );
      assert.ok(
        mergeWraps <= 48,
        `500-device 2-admin merge exploded to ${mergeWraps} wraps (expected O(log N) <= 48)`
      );
      assert.equal(mergeEncrypts, mergeWraps);
      assert.ok(
        mergeBuilt.update.path.length <= 3 * treeHeight,
        `500-device merge path length ${mergeBuilt.update.path.length} exceeded ${3 * treeHeight}`
      );
      assert.ok(
        mergeDigests <= 5 * treeHeight + 10,
        `500-device merge SHA-256 digests ${mergeDigests} exceeded O(log N) bound (${5 * treeHeight + 10})`
      );

      const mergeEpoch: RatchetEpochLike = {
        depth: 2,
        docId: 'doc-500',
        epochId: 'ep-merge-500',
        membersHash: await computeMembersHash(mergedMembers),
        ops: [],
        parentEpochIds: [brA.epoch.epochId, brB.epoch.epochId],
        revokedDeviceIds: [victimA.deviceId, victimB.deviceId],
        signerDeviceId: pool[0].deviceId,
        spaceId: 'space-500',
        tree: mergeBuilt.update,
      };
      const vMerge = await verifyAndApplyRatchetTreeUpdate({
        epoch: mergeEpoch,
        hashCache: hashCache500,
        members: mergedMembers,
        parentTrees: [brA.tree, brB.tree],
        revokedOrExcludedDeviceIds: [victimA.deviceId, victimB.deviceId],
      });
      assert.equal(vMerge.ok, true, vMerge.ok ? '' : vMerge.message);
      if (!vMerge.ok) throw new Error(vMerge.message);
      epochsById.set(mergeEpoch.epochId, mergeEpoch);
      treesByEpochId.set(mergeEpoch.epochId, vMerge.tree);

      const expectedMergedFp = await epochKeyFingerprint(mergeBuilt.epochKey);
      const sampleIds = [
        pool[0].deviceId,
        pool[1].deviceId,
        addA.deviceId,
        addB.deviceId,
        pool[250].deviceId,
        pool[N - 1].deviceId,
      ];
      for (const id of sampleIds) {
        const dev = must(byId.get(id), `sample device ${id}`);
        const k = await unwrapRatchetEpochKey({
          agreementPrivateKey: dev.agreementKeyPair.privateKey,
          deviceId: id,
          epoch: mergeEpoch,
          epochsById,
          tree: vMerge.tree,
          treesByEpochId,
        });
        assert.equal(await epochKeyFingerprint(k), expectedMergedFp);
      }
      await assert.rejects(() =>
        unwrapRatchetEpochKey({
          agreementPrivateKey: must(byId.get(victimA.deviceId), 'victimA')
            .agreementKeyPair.privateKey,
          deviceId: victimA.deviceId,
          epoch: mergeEpoch,
          epochsById,
          tree: vMerge.tree,
          treesByEpochId,
        })
      );
    },
  ],
  [
    'Adversarial #9a: concurrent set-role admin downgrade excludes compromised founder branch and attacker',
    async () => {
      const [founder, junior, attacker] = await Promise.all([
        makeSimDevice('founder'),
        makeSimDevice('junior'),
        makeSimDevice('attacker'),
      ]);
      const epochs = new Map<string, RatchetEpochLike>();
      epochs.set(
        'g0',
        makeMockDagEpoch({
          depth: 0,
          id: 'g0',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: founder.agreementPublicKey,
                deviceId: 'founder',
                role: 'admin',
                signingPublicKey: founder.signingPublicKey,
              },
            },
          ],
          parents: [],
          signer: 'founder',
        })
      );
      epochs.set(
        'e1',
        makeMockDagEpoch({
          depth: 1,
          id: 'e1',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: junior.agreementPublicKey,
                deviceId: 'junior',
                role: 'admin',
                signingPublicKey: junior.signingPublicKey,
              },
            },
          ],
          parents: ['g0'],
          signer: 'founder',
        })
      );
      epochs.set(
        'e-downgrade',
        makeMockDagEpoch({
          depth: 2,
          id: 'e-downgrade',
          ops: [{ deviceId: 'founder', kind: 'set-role', role: 'read' }],
          parents: ['e1'],
          signer: 'junior',
        })
      );
      epochs.set(
        'e-compromised',
        makeMockDagEpoch({
          depth: 2,
          id: 'e-compromised',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: attacker.agreementPublicKey,
                deviceId: 'attacker',
                role: 'admin',
                signingPublicKey: attacker.signingPublicKey,
              },
            },
          ],
          parents: ['e1'],
          signer: 'founder',
        })
      );

      const res = resolveCausalAuthorityDag({
        epochsById: epochs,
        tipEpochIds: ['e-downgrade', 'e-compromised'],
      });
      const ids = res.members.map((m) => m.deviceId);
      assert.equal(ids.includes('attacker'), false);
      assert.equal(res.excludedEpochIds.has('e-compromised'), true);
      const founderMember = res.members.find((m) => m.deviceId === 'founder');
      assert.equal(founderMember?.role, 'read');
    },
  ],
  [
    'Adversarial #9b: sequential causal revoke -> re-add -> revoke resolves cleanly to [B]',
    async () => {
      const [devA, devB] = await Promise.all([
        makeSimDevice('A'),
        makeSimDevice('B'),
      ]);
      const epochs = new Map<string, RatchetEpochLike>();
      epochs.set(
        'g0',
        makeMockDagEpoch({
          depth: 0,
          id: 'g0',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: devA.agreementPublicKey,
                deviceId: 'A',
                role: 'admin',
                signingPublicKey: devA.signingPublicKey,
              },
            },
            {
              kind: 'add',
              member: {
                agreementPublicKey: devB.agreementPublicKey,
                deviceId: 'B',
                role: 'admin',
                signingPublicKey: devB.signingPublicKey,
              },
            },
          ],
          parents: [],
          signer: 'A',
        })
      );
      epochs.set(
        'e1-rev-b',
        makeMockDagEpoch({
          depth: 1,
          id: 'e1-rev-b',
          ops: [{ deviceId: 'B', kind: 'revoke' }],
          parents: ['g0'],
          signer: 'A',
        })
      );
      epochs.set(
        'e2-readd-b',
        makeMockDagEpoch({
          depth: 2,
          id: 'e2-readd-b',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: devB.agreementPublicKey,
                deviceId: 'B',
                role: 'admin',
                signingPublicKey: devB.signingPublicKey,
              },
            },
          ],
          parents: ['e1-rev-b'],
          signer: 'A',
        })
      );
      epochs.set(
        'e3-rev-a',
        makeMockDagEpoch({
          depth: 3,
          id: 'e3-rev-a',
          ops: [{ deviceId: 'A', kind: 'revoke' }],
          parents: ['e2-readd-b'],
          signer: 'B',
        })
      );

      const res = resolveCausalAuthorityDag({
        epochsById: epochs,
        tipEpochIds: ['e3-rev-a'],
      });
      assert.deepEqual(
        res.members.map((m) => m.deviceId),
        ['B']
      );
      assert.deepEqual(res.revokedDeviceIds, ['A']);
    },
  ],
  [
    'Adversarial #9c: ungrindable SHA-256 seniority tiebreak and non-inheritance of pre-revocation founder seniority',
    async () => {
      const [founder, junior, aLow, aHigh] = await Promise.all([
        makeSimDevice('founder'),
        makeSimDevice('junior'),
        makeSimDevice('0000-grind'),
        makeSimDevice('zzzz-peer'),
      ]);

      const epochs1 = new Map<string, RatchetEpochLike>();
      epochs1.set(
        'g0',
        makeMockDagEpoch({
          depth: 0,
          id: 'g0',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: founder.agreementPublicKey,
                deviceId: 'founder',
                role: 'admin',
                signingPublicKey: founder.signingPublicKey,
              },
            },
          ],
          parents: [],
          signer: 'founder',
        })
      );
      epochs1.set(
        'e1',
        makeMockDagEpoch({
          depth: 1,
          id: 'e1',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: junior.agreementPublicKey,
                deviceId: 'junior',
                role: 'admin',
                signingPublicKey: junior.signingPublicKey,
              },
            },
          ],
          parents: ['g0'],
          signer: 'founder',
        })
      );
      epochs1.set(
        'e2-rev-founder',
        makeMockDagEpoch({
          depth: 2,
          id: 'e2-rev-founder',
          ops: [{ deviceId: 'founder', kind: 'revoke' }],
          parents: ['e1'],
          signer: 'junior',
        })
      );
      epochs1.set(
        'e3-readd-founder',
        makeMockDagEpoch({
          depth: 3,
          id: 'e3-readd-founder',
          ops: [
            {
              kind: 'add',
              member: {
                agreementPublicKey: founder.agreementPublicKey,
                deviceId: 'founder',
                role: 'admin',
                signingPublicKey: founder.signingPublicKey,
              },
            },
          ],
          parents: ['e2-rev-founder'],
          signer: 'junior',
        })
      );
      epochs1.set(
        'e4-f-rev-j',
        makeMockDagEpoch({
          depth: 4,
          id: 'e4-f-rev-j',
          ops: [{ deviceId: 'junior', kind: 'revoke' }],
          parents: ['e3-readd-founder'],
          signer: 'founder',
        })
      );
      epochs1.set(
        'e4-j-rev-f',
        makeMockDagEpoch({
          depth: 4,
          id: 'e4-j-rev-f',
          ops: [{ deviceId: 'founder', kind: 'revoke' }],
          parents: ['e3-readd-founder'],
          signer: 'junior',
        })
      );

      const res1 = resolveCausalAuthorityDag({
        epochsById: epochs1,
        tipEpochIds: ['e4-f-rev-j', 'e4-j-rev-f'],
      });
      assert.deepEqual(
        res1.members.map((m) => m.deviceId),
        ['junior']
      );

      const winners = new Set<string>();
      for (let i = 0; i < 20; i += 1) {
        const gid = `gen-${i}`;
        const ep = new Map<string, RatchetEpochLike>();
        ep.set(
          gid,
          makeMockDagEpoch({
            depth: 0,
            id: gid,
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: founder.agreementPublicKey,
                  deviceId: 'founder',
                  role: 'admin',
                  signingPublicKey: founder.signingPublicKey,
                },
              },
            ],
            parents: [],
            signer: 'founder',
          })
        );
        ep.set(
          'grant',
          makeMockDagEpoch({
            depth: 1,
            id: 'grant',
            ops: [
              {
                kind: 'add',
                member: {
                  agreementPublicKey: aLow.agreementPublicKey,
                  deviceId: '0000-grind',
                  role: 'admin',
                  signingPublicKey: aLow.signingPublicKey,
                },
              },
              {
                kind: 'add',
                member: {
                  agreementPublicKey: aHigh.agreementPublicKey,
                  deviceId: 'zzzz-peer',
                  role: 'admin',
                  signingPublicKey: aHigh.signingPublicKey,
                },
              },
            ],
            parents: [gid],
            signer: 'founder',
          })
        );
        ep.set(
          'rev-high',
          makeMockDagEpoch({
            depth: 2,
            id: 'rev-high',
            ops: [{ deviceId: 'zzzz-peer', kind: 'revoke' }],
            parents: ['grant'],
            signer: '0000-grind',
          })
        );
        ep.set(
          'rev-low',
          makeMockDagEpoch({
            depth: 2,
            id: 'rev-low',
            ops: [{ deviceId: '0000-grind', kind: 'revoke' }],
            parents: ['grant'],
            signer: 'zzzz-peer',
          })
        );
        const r = resolveCausalAuthorityDag({
          epochsById: ep,
          tipEpochIds: ['rev-high', 'rev-low'],
        });
        const survived = r.members
          .map((m) => m.deviceId)
          .filter((id) => id !== 'founder');
        assert.equal(survived.length, 1);
        winners.add(survived[0]);
      }
      assert.equal(
        winners.size,
        2,
        `Ungrindable SHA-256 tiebreak should pick both peers across 20 genesis IDs, got ${[...winners].join(',')}`
      );
    },
  ],
];

// Execute all 4 suites and emit .tmp/vnext-m2-proof.json
const syncConvergence = await runSuite('syncConvergence', syncConvergenceTests);
const migrationsV54SpacePaper = await runSuite(
  'migrationsV54SpacePaper',
  migrationsTests
);
const durableStorage = await runSuite('durableStorage', durableStorageTests);
const causalE2eeInvariants = await runSuite(
  'causalE2eeInvariants',
  causalE2eeTests
);

const publicHead = execSync('git rev-parse HEAD', {
  cwd: CWD,
  encoding: 'utf-8',
}).trim();

let privateHead: string | undefined;
if (existsSync(resolve(CWD, '.git-private'))) {
  try {
    privateHead = execSync(
      'git --git-dir=.git-private --work-tree=. rev-parse HEAD',
      { cwd: CWD, encoding: 'utf-8' }
    ).trim();
  } catch {
    privateHead = undefined;
  }
}

const proof = {
  generatedAt: new Date().toISOString(),
  milestone: 'M2',
  ...(privateHead ? { privateHead } : {}),
  publicHead,
  suites: {
    causalE2eeInvariants: {
      executed: causalE2eeInvariants.executed,
      expected: causalE2eeInvariants.expected,
      failed: causalE2eeInvariants.failed,
      passed: causalE2eeInvariants.passed,
      reportPath: causalE2eeInvariants.reportPath,
      skipped: causalE2eeInvariants.skipped,
    },
    durableStorage: {
      executed: durableStorage.executed,
      expected: durableStorage.expected,
      failed: durableStorage.failed,
      passed: durableStorage.passed,
      reportPath: durableStorage.reportPath,
      skipped: durableStorage.skipped,
    },
    migrationsV54SpacePaper: {
      executed: migrationsV54SpacePaper.executed,
      expected: migrationsV54SpacePaper.expected,
      failed: migrationsV54SpacePaper.failed,
      passed: migrationsV54SpacePaper.passed,
      reportPath: migrationsV54SpacePaper.reportPath,
      skipped: migrationsV54SpacePaper.skipped,
    },
    syncConvergence: {
      executed: syncConvergence.executed,
      expected: syncConvergence.expected,
      failed: syncConvergence.failed,
      passed: syncConvergence.passed,
      reportPath: syncConvergence.reportPath,
      skipped: syncConvergence.skipped,
    },
  },
};

writeFileSync(
  resolve(CWD, '.tmp/vnext-m2-proof.json'),
  JSON.stringify(proof, null, 2)
);

const allPassed =
  syncConvergence.passed &&
  migrationsV54SpacePaper.passed &&
  durableStorage.passed &&
  causalE2eeInvariants.passed;

if (!allPassed) {
  console.error('\n[verify-vnext-m2] FAILED — see failures above.');
  process.exit(1);
}

console.log(
  `\n[verify-vnext-m2] ALL 4 SUITES PASSED (${
    syncConvergence.executed +
    migrationsV54SpacePaper.executed +
    durableStorage.executed +
    causalE2eeInvariants.executed
  } total test suites + fuzz seeds, publicHead=${publicHead.slice(0, 10)})`
);
process.exit(0);
