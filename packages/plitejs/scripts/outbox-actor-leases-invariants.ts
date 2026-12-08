/**
 * Zero-baseline formal invariant checker for transactional outbox, pure
 * triggers, durable projection cursors, durable actor leases, and fenced
 * idempotent turns (Substrate #15).
 *
 * Run:
 *   pnpm check:outbox-actor-leases-invariants           (full bound)
 *   pnpm check:outbox-actor-leases-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import type { JsonEditorValue } from '../src/core/change/tokens';
import {
  commitOrigin,
  createEditor,
  defineLens,
  defineTrigger,
  evaluateTriggers,
  OUTBOX_MAX_PAYLOAD_BYTES,
  type TriggerDefinition,
} from '../src/index';
import {
  createSyncServer,
  memoryStorage,
  type SyncGrant,
  type SyncStorage,
} from '../src/sync/server/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_205;

const textOfFirstBlock = (doc: JsonEditorValue): string => {
  const first = doc.children[0] as
    | { children?: ReadonlyArray<{ text?: string }> }
    | undefined;

  return first?.children?.map((c) => c.text ?? '').join('') ?? '';
};

const makeDocEditor = (text = '') =>
  createEditor({
    initialValue: [{ children: [{ text }], id: 'p-1', type: 'p' }],
  });

const refMatchesOrigin = (origin: string, pattern: string): boolean =>
  pattern.endsWith('*')
    ? origin.startsWith(pattern.slice(0, -1))
    : origin === pattern;

const checkPureTriggerReferenceModel = () => {
  const editor = makeDocEditor('seed');
  let sampleCommit:
    | Parameters<Parameters<typeof editor.subscribeCommit>[0]>[0]
    | null = null;
  const stop = editor.subscribeCommit((commit) => {
    sampleCommit = commit;
  });

  editor.update((tx) => {
    tx.annotations.set(commitOrigin, { hopDepth: 0, origin: 'user:alice' });
    tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
  });
  stop();
  assert.ok(sampleCommit !== null);
  const commit = sampleCommit;

  let reachedEmitted = false;
  let reachedSelfSuppressed = false;
  let reachedWildcardSuppressed = false;
  let reachedHopCapped = false;

  const originArb = fc.constantFrom(
    'user:alice',
    'trigger:t1',
    'trigger:t2',
    'import:csv',
    'import:json',
    'agent:bot-1'
  );
  const ignoreArb = fc.subarray([
    'import:*',
    'agent:bot-1',
    'trigger:t2',
    'user:alice',
  ]);
  const hopArb = fc.integer({ max: 10, min: 0 });
  const maxHopArb = fc.integer({ max: 8, min: 1 });

  fc.assert(
    fc.property(
      originArb,
      hopArb,
      maxHopArb,
      ignoreArb,
      (origin, hopDepth, maxHopDepth, ignoreOrigins) => {
        const trigger: TriggerDefinition = defineTrigger({
          evaluate: (ctx) => [
            {
              payload: { hop: ctx.hopDepth, origin: ctx.origin },
              topic: 'doc.mutated',
            },
          ],
          id: 't1',
          ignoreOrigins,
          maxHopDepth,
        });

        const actual = evaluateTriggers([trigger], {
          after: commit.after,
          at: 1_700_000_000_000,
          before: commit.before,
          change: commit.changes,
          changed: commit.changed,
          hopDepth,
          origin,
          read: editor.read,
          version: commit.version,
        });

        const selfSuppressed = origin === 'trigger:t1';
        const wildcardSuppressed = ignoreOrigins.some((p) =>
          refMatchesOrigin(origin, p)
        );
        const hopCapped = hopDepth >= maxHopDepth;
        const shouldEmit = !selfSuppressed && !wildcardSuppressed && !hopCapped;

        if (selfSuppressed) reachedSelfSuppressed = true;
        if (wildcardSuppressed) reachedWildcardSuppressed = true;
        if (hopCapped) reachedHopCapped = true;

        if (!shouldEmit) {
          assert.equal(actual.length, 0);
        } else {
          reachedEmitted = true;
          assert.equal(actual.length, 1);
          assert.equal(actual[0].origin, 'trigger:t1');
          assert.equal(actual[0].hopDepth, hopDepth + 1);
          assert.equal(actual[0].trigger, 't1');
          assert.deepEqual(actual[0].payload, { hop: hopDepth, origin });
        }
      }
    ),
    { numRuns: isLight ? 40 : 160, seed }
  );

  // Sync-only, JSON-only, and payload-size enforcement.
  let reachedAsyncRejected = false;
  const badAsync = defineTrigger({
    evaluate: (() => Promise.resolve([])) as unknown as () => [],
    id: 'bad-async',
  });

  try {
    evaluateTriggers([badAsync], {
      after: commit.after,
      at: 1_700_000_000_000,
      before: commit.before,
      change: commit.changes,
      changed: commit.changed,
      hopDepth: 0,
      origin: 'user:alice',
      read: editor.read,
      version: commit.version,
    });
  } catch (error) {
    if (error instanceof TypeError) reachedAsyncRejected = true;
  }

  const oversized = defineTrigger({
    evaluate: () => [
      {
        payload: { blob: 'a'.repeat(OUTBOX_MAX_PAYLOAD_BYTES + 32) },
        topic: 'too.big',
      },
    ],
    id: 'too-big',
  });

  assert.throws(
    () =>
      evaluateTriggers([oversized], {
        after: commit.after,
        at: 1_700_000_000_000,
        before: commit.before,
        change: commit.changes,
        changed: commit.changed,
        hopDepth: 0,
        origin: 'user:alice',
        read: editor.read,
        version: commit.version,
      }),
    RangeError
  );

  // Non-vacuous calibration: verify our oracle catches a deliberately wrong hopDepth expectation.
  assertCalibration('trigger-hop-depth-oracle', 'HOP_DEPTH_MISMATCH', () => {
    const t = defineTrigger({
      evaluate: () => [{ payload: { ok: true }, topic: 'cal' }],
      id: 'cal',
    });
    const out = evaluateTriggers([t], {
      after: commit.after,
      at: 1,
      before: commit.before,
      change: commit.changes,
      changed: commit.changed,
      hopDepth: 2,
      origin: 'user:a',
      read: editor.read,
      version: commit.version,
    });

    assert.equal(out[0].hopDepth, 2, 'HOP_DEPTH_MISMATCH');
  });

  assertReached('trigger-emitted', reachedEmitted);
  assertReached('trigger-self-suppressed', reachedSelfSuppressed);
  assertReached('trigger-wildcard-suppressed', reachedWildcardSuppressed);
  assertReached('trigger-hop-capped', reachedHopCapped);
  assertReached('trigger-async-rejected', reachedAsyncRejected);
};

const checkOutboxStateMachineAndAtomicity = async () => {
  type RefRow = {
    ackedAt: number | null;
    attempts: number;
    claimExpiresAt: number | null;
    claimToken: string | null;
    consumer: string | null;
    deadLetteredAt: number | null;
    epoch: string;
    idempotencyKey: string;
    maxAttempts: number;
    seq: number;
    topic: string;
  };

  let reachedDedup = false;
  let reachedStaleAckRejected = false;
  let reachedReclaimed = false;
  let reachedResetSurvived = false;
  let reachedCapRollback = false;

  const storage = memoryStorage();
  const roomName = 'outbox-fsm';
  let room = await storage.load(roomName, {
    checkpoint: {
      at: 0,
      document: {
        children: [{ children: [{ text: '' }], id: 'p-1', type: 'p' }],
      },
      version: 0,
    },
    owners: () => [],
    rules: 1,
    schema: 's',
    schemaIdentity: { fingerprint: 's', id: 's', kind: 'named', version: 1 },
  });

  const refRows: RefRow[] = [];
  const refEpochKeys = new Set<string>();
  let refSeq = 0;
  let writerSeq = 0;
  let clock = 10_000;
  const staleTokens: Array<{ consumer: string; seq: number; token: string }> =
    [];

  const opArb = fc.array(
    fc.oneof(
      fc.record({
        key: fc.constantFrom('k1', 'k2', 'k3', 'k4', 'k5'),
        kind: fc.constant('settle' as const),
        topic: fc.constantFrom('t.a', 't.b'),
      }),
      fc.record({
        consumer: fc.constantFrom('w1', 'w2'),
        dt: fc.integer({ max: 6000, min: 100 }),
        kind: fc.constant('claim' as const),
        leaseMs: fc.constantFrom(1000, 3000),
        limit: fc.integer({ max: 3, min: 1 }),
      }),
      fc.record({
        kind: fc.constant('ack-live' as const),
      }),
      fc.record({
        kind: fc.constant('ack-stale' as const),
      }),
      fc.record({
        kind: fc.constant('reset' as const),
      })
    ),
    { maxLength: isLight ? 45 : 120, minLength: isLight ? 25 : 60 }
  );

  const ops = fc.sample(opArb, { numRuns: 1, seed: seed + 1 })[0];

  for (const op of ops) {
    if (op.kind === 'settle') {
      writerSeq += 1;
      const nextVersion = room.head + 1;
      const res = await storage.settle(roomName, {
        entry: {
          at: clock,
          bytes: 32,
          change: { steps: [], version: 4 },
          seq: writerSeq,
          version: nextVersion,
          writer: 'w',
        },
        expected: {
          epoch: room.epoch,
          head: room.head,
          revision: room.revision,
        },
        mark: { actor: 'alice', writer: 'w' },
        outbox: [
          {
            actor: 'alice',
            at: clock,
            epoch: room.epoch,
            hopDepth: 1,
            idempotencyKey: op.key,
            origin: 'trigger:x',
            payload: { seq: writerSeq },
            principal: 'alice',
            topic: op.topic,
            version: nextVersion,
          },
        ],
        owners: [],
        receipt: {
          digest: `d-${writerSeq}`,
          key: { epoch: room.epoch, seq: writerSeq, writer: 'w' },
          status: 'accepted',
          version: nextVersion,
        },
      });

      assert.equal(res.ok, true);
      if (!res.ok) continue;
      room = {
        epoch: room.epoch,
        floor: res.floor,
        head: nextVersion,
        revision: res.revision,
        rules: room.rules,
        schema: room.schema,
        schemaIdentity: room.schemaIdentity,
        upgradeVersion: room.upgradeVersion,
      };

      const dedupKey = `${room.epoch}\0${op.key}`;

      if (refEpochKeys.has(dedupKey)) {
        reachedDedup = true;
        assert.equal(res.outbox.length, 0);
      } else {
        refEpochKeys.add(dedupKey);
        refSeq += 1;
        assert.equal(res.outbox.length, 1);
        assert.equal(res.outbox[0].seq, refSeq);
        refRows.push({
          ackedAt: null,
          attempts: 0,
          claimExpiresAt: null,
          claimToken: null,
          consumer: null,
          deadLetteredAt: null,
          epoch: room.epoch,
          idempotencyKey: op.key,
          maxAttempts: 5,
          seq: refSeq,
          topic: op.topic,
        });
      }
    } else if (op.kind === 'claim') {
      clock += op.dt;
      const claimed = await storage.claimOutbox(roomName, {
        consumer: op.consumer,
        leaseMs: op.leaseMs,
        limit: op.limit,
        now: clock,
      });

      for (const r of refRows) {
        if (
          r.ackedAt === null &&
          r.deadLetteredAt === null &&
          r.claimExpiresAt !== null &&
          r.claimExpiresAt <= clock &&
          r.attempts >= r.maxAttempts
        ) {
          r.deadLetteredAt = clock;
          r.claimToken = null;
          r.claimExpiresAt = null;
        }
      }

      const eligible = refRows
        .filter(
          (r) =>
            r.ackedAt === null &&
            r.deadLetteredAt === null &&
            (r.claimExpiresAt === null || r.claimExpiresAt <= clock) &&
            r.attempts < r.maxAttempts
        )
        .slice(0, op.limit);

      assert.deepEqual(
        claimed.map((c) => c.seq),
        eligible.map((e) => e.seq)
      );

      for (let i = 0; i < eligible.length; i += 1) {
        const ref = eligible[i];
        const got = claimed[i];

        if (ref.claimToken !== null && ref.consumer !== null) {
          staleTokens.push({
            consumer: ref.consumer,
            seq: ref.seq,
            token: ref.claimToken,
          });
          reachedReclaimed = true;
        }
        ref.attempts += 1;
        ref.consumer = op.consumer;
        ref.claimToken = got.claimToken;
        ref.claimExpiresAt = clock + op.leaseMs;
        assert.equal(got.attemptCount, ref.attempts);
      }
    } else if (op.kind === 'ack-live') {
      const target = refRows.find(
        (r) =>
          r.ackedAt === null &&
          r.claimToken !== null &&
          r.claimExpiresAt !== null &&
          r.claimExpiresAt > clock &&
          r.consumer !== null
      );

      if (target && target.claimToken && target.consumer) {
        const res = await storage.ackOutbox(roomName, {
          claimToken: target.claimToken,
          consumer: target.consumer,
          now: clock,
          seqs: [target.seq],
        });

        assert.deepEqual(res, { acked: [target.seq], rejected: [] });
        target.ackedAt = clock;
      }
    } else if (op.kind === 'ack-stale') {
      const stale = staleTokens.shift();

      if (stale) {
        const res = await storage.ackOutbox(roomName, {
          claimToken: stale.token,
          consumer: stale.consumer,
          now: clock,
          seqs: [stale.seq],
        });

        assert.deepEqual(res, { acked: [], rejected: [stale.seq] });
        reachedStaleAckRejected = true;
      }
    } else {
      const hadUnacked = refRows.some((r) => r.ackedAt === null);
      const resetRes = await storage.reset(roomName, {
        checkpoint: {
          at: clock,
          document: {
            children: [{ children: [{ text: '' }], id: 'p-1', type: 'p' }],
          },
          version: 0,
        },
        owners: () => [],
        rules: 1,
        schema: 's',
        schemaIdentity: {
          fingerprint: 's',
          id: 's',
          kind: 'named',
          version: 1,
        },
      });

      assert.equal(resetRes.ok, true);
      if (resetRes.ok) {
        ({ room } = resetRes);
        writerSeq = 0;
        const listed = await storage.listOutbox(roomName);
        const expectedPending = refRows
          .filter((r) => r.ackedAt === null)
          .map((r) => r.seq);

        assert.deepEqual(
          listed.map((i) => i.seq),
          expectedPending
        );
        if (hadUnacked && listed.length > 0) {
          reachedResetSurvived = true;
        }
      }
    }
  }

  // Verify outbox cap refusal rolls back head/revision/outbox atomically.
  const capped = memoryStorage({ maxOutboxRows: 1 });
  const cappedRoom = await capped.load('cap-room', {
    checkpoint: {
      at: 0,
      document: {
        children: [{ children: [{ text: '' }], id: 'p-1', type: 'p' }],
      },
      version: 0,
    },
    owners: () => [],
    rules: 1,
    schema: 's',
    schemaIdentity: { fingerprint: 's', id: 's', kind: 'named', version: 1 },
  });
  const capRes = await capped.settle('cap-room', {
    entry: {
      at: 1,
      bytes: 16,
      change: { steps: [], version: 4 },
      seq: 1,
      version: 1,
      writer: 'w',
    },
    expected: { epoch: cappedRoom.epoch, head: 0, revision: 0 },
    mark: { actor: 'alice', writer: 'w' },
    outbox: [
      {
        actor: 'alice',
        at: 1,
        epoch: cappedRoom.epoch,
        hopDepth: 1,
        idempotencyKey: 'c1',
        origin: 'u',
        payload: {},
        principal: 'alice',
        topic: 'a',
        version: 1,
      },
      {
        actor: 'alice',
        at: 1,
        epoch: cappedRoom.epoch,
        hopDepth: 1,
        idempotencyKey: 'c2',
        origin: 'u',
        payload: {},
        principal: 'alice',
        topic: 'b',
        version: 1,
      },
    ],
    owners: [],
    receipt: {
      digest: 'dc',
      key: { epoch: cappedRoom.epoch, seq: 1, writer: 'w' },
      status: 'accepted',
      version: 1,
    },
  });

  assert.deepEqual(capRes, { ok: false, reason: 'outbox-limit' });
  const peekCapped = await capped.peek('cap-room');

  assert.equal(peekCapped?.head, 0);
  assert.equal(peekCapped?.revision, 0);
  const cappedOutbox = await capped.listOutbox('cap-room');

  assert.equal(cappedOutbox.length, 0);
  reachedCapRollback = true;

  // Deterministic trigger for witnesses if random trace skipped one.
  if (!reachedReclaimed || !reachedStaleAckRejected) {
    const s2 = memoryStorage();
    const r2 = await s2.load('w', {
      checkpoint: {
        at: 0,
        document: {
          children: [{ children: [{ text: '' }], id: 'p-1', type: 'p' }],
        },
        version: 0,
      },
      owners: () => [],
      rules: 1,
      schema: 's',
      schemaIdentity: { fingerprint: 's', id: 's', kind: 'named', version: 1 },
    });

    await s2.settle('w', {
      entry: {
        at: 1,
        bytes: 16,
        change: { steps: [], version: 4 },
        seq: 1,
        version: 1,
        writer: 'w',
      },
      expected: { epoch: r2.epoch, head: 0, revision: 0 },
      mark: { actor: 'a', writer: 'w' },
      outbox: [
        {
          actor: 'a',
          at: 1,
          epoch: r2.epoch,
          hopDepth: 1,
          idempotencyKey: 'w1',
          origin: 'u',
          payload: {},
          principal: 'a',
          topic: 't',
          version: 1,
        },
      ],
      owners: [],
      receipt: {
        digest: 'dw',
        key: { epoch: r2.epoch, seq: 1, writer: 'w' },
        status: 'accepted',
        version: 1,
      },
    });
    const c1 = await s2.claimOutbox('w', {
      consumer: 'a',
      leaseMs: 1000,
      now: 100,
    });
    const c2 = await s2.claimOutbox('w', {
      consumer: 'b',
      leaseMs: 1000,
      now: 2000,
    });

    assert.equal(c2[0].attemptCount, 2);
    reachedReclaimed = true;
    const staleRes = await s2.ackOutbox('w', {
      claimToken: c1[0].claimToken,
      consumer: 'a',
      now: 2100,
      seqs: [1],
    });

    assert.deepEqual(staleRes, { acked: [], rejected: [1] });
    reachedStaleAckRejected = true;
  }

  assertReached('outbox-dedup', reachedDedup);
  assertReached('outbox-stale-ack-rejected', reachedStaleAckRejected);
  assertReached('outbox-reclaimed-after-expiry', reachedReclaimed);
  assertReached('outbox-survived-reset', reachedResetSurvived);
  assertReached('outbox-cap-rolled-back', reachedCapRollback);
};

const checkProjectionCursorParity = async () => {
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    checkpointEvery: 2,
    editor: () => makeDocEditor(''),
    retentionMs: 0,
    storage: memoryStorage(),
  });
  const grant: SyncGrant = { access: 'edit', actor: 'alice', decide: true };
  let reachedCold = false;
  let reachedDelta = false;
  let reachedCompactFallback = false;
  let reachedResetFallback = false;
  let reachedCasRefused = false;

  // Materialize 5 edits so checkpoints compact older entries.
  const chars = ['A', 'B', 'C', 'D', 'E'];

  for (const ch of chars) {
    const res = await server.update('proj-room', grant, (tx) => {
      tx.text.insert(ch, { at: { offset: 0, path: [0, 0] } });
    });

    assert.equal(res.status, 'accepted');
  }

  const headDoc = await server.getDocument('proj-room');

  assert.ok(headDoc);
  const expectedText = textOfFirstBlock(headDoc.document);

  assert.equal(expectedText, 'EDCBA');

  // Cold read -> snapshot at head.
  const cold = await server.readProjectionDelta('proj-room', 'c1');

  assert.equal(cold?.kind, 'snapshot');
  if (cold?.kind !== 'snapshot') throw new Error('expected cold snapshot');
  assert.equal(textOfFirstBlock(cold.document), expectedText);
  reachedCold = true;

  // Commit cursor at head, then add 2 more edits and drain with limit: 1.
  const committed = await server.commitProjectionCursor('proj-room', 'c1', {
    epoch: cold.epoch,
    version: cold.version,
  });

  assert.equal(committed.ok, true);

  // Stale CAS commit must fail.
  const stale = await server.commitProjectionCursor('proj-room', 'c1', {
    epoch: cold.epoch,
    expectedVersion: 0,
    version: cold.version,
  });

  assert.equal(stale.ok, false);
  if (!stale.ok) assert.equal(stale.reason, 'stale');
  reachedCasRefused = true;

  await server.update('proj-room', grant, (tx) => {
    tx.text.insert('F', { at: { offset: 0, path: [0, 0] } });
  });
  await server.update('proj-room', grant, (tx) => {
    tx.text.insert('G', { at: { offset: 0, path: [0, 0] } });
  });

  const delta = await server.readProjectionDelta('proj-room', 'c1', {
    limit: 1,
  });

  assert.equal(delta?.kind, 'delta');
  if (delta?.kind !== 'delta') throw new Error('expected delta');
  assert.equal(delta.hasMore, true);
  assert.equal(delta.entries.length, 1);
  reachedDelta = true;

  // Add enough edits with retentionMs: 0 + checkpointEvery: 2 to advance floor past cursor c1.
  for (let i = 0; i < 4; i += 1) {
    await server.update('proj-room', grant, (tx) => {
      tx.text.insert(String(i), { at: { offset: 0, path: [0, 0] } });
    });
  }

  const afterCompact = await server.readProjectionDelta('proj-room', 'c1');

  assert.equal(afterCompact?.kind, 'snapshot');
  if (afterCompact?.kind === 'snapshot') {
    const latestDoc = await server.getDocument('proj-room');

    assert.ok(latestDoc);
    assert.equal(
      textOfFirstBlock(afterCompact.document),
      textOfFirstBlock(latestDoc.document)
    );
    reachedCompactFallback = true;
    await server.commitProjectionCursor('proj-room', 'c1', {
      epoch: afterCompact.epoch,
      version: afterCompact.version,
    });
  }

  // Reset epoch forces snapshot fallback on next read.
  const reset = await server.resetEpoch('proj-room');
  const afterReset = await server.readProjectionDelta('proj-room', 'c1');

  assert.equal(afterReset?.kind, 'snapshot');
  if (afterReset?.kind === 'snapshot') {
    assert.equal(afterReset.epoch, reset.epoch);
    reachedResetFallback = true;
  }

  assertReached('projection-cold-snapshot', reachedCold);
  assertReached('projection-paged-delta', reachedDelta);
  assertReached('projection-compaction-fallback', reachedCompactFallback);
  assertReached('projection-reset-fallback', reachedResetFallback);
  assertReached('projection-cas-refused', reachedCasRefused);
};

const checkLeaseFencingAndOverlappingAsyncRaces = async () => {
  let reachedRenewPreserved = false;
  let reachedTakeoverBumped = false;
  let reachedStaleRefused = false;
  let reachedResetMonotonic = false;
  let reachedRaceWinnerUnique = false;
  let reachedPostFailureLive = false;

  // Wrap memoryStorage with deterministic microtask interleaving to surface overlapping async races.
  const raw = memoryStorage();
  const jitter = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };
  const storage: SyncStorage = {
    ...raw,
    putActorLease: async (room, input) => {
      await jitter();

      return raw.putActorLease(room, input);
    },
    removeActorLease: async (room, peer, expectedGeneration) => {
      await jitter();

      return raw.removeActorLease(room, peer, expectedGeneration);
    },
    settle: async (room, settlement) => {
      await jitter();

      return raw.settle(room, settlement);
    },
  };

  let throwOnce = false;
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () => makeDocEditor('init'),
    onError: () => {},
    storage,
    triggers: [
      defineTrigger({
        evaluate: () => {
          if (throwOnce) {
            throwOnce = false;
            throw new Error('transient trigger failure');
          }

          return [{ payload: { ok: true }, topic: 'race.ok' }];
        },
        id: 'race-trigger',
      }),
    ],
  });
  const grant: SyncGrant = { access: 'edit', actor: 'agent', decide: true };

  // Acquire generation 1, renew preserving generation 1, takeover bumping generation.
  const acq = await server.setPresence(
    'race-room',
    grant,
    { selection: null, ttlMs: 60_000 },
    { expectedGeneration: 0, leaseId: 'work' }
  );

  assert.equal(acq.ok, true);
  if (!acq.ok || !acq.lease) throw new Error('expected lease');
  const gen1 = acq.lease.generation;

  const ren = await server.setPresence(
    'race-room',
    grant,
    { meta: { step: 2 }, selection: null, ttlMs: 60_000 },
    { expectedGeneration: gen1, leaseId: 'work' }
  );

  assert.equal(ren.ok, true);
  if (ren.ok && ren.lease) {
    assert.equal(ren.lease.generation, gen1);
    reachedRenewPreserved = true;
  }

  // Overlapping async race: renew(gen1) || takeover() || stale-gen turn || duplicate idempotencyKey turns!
  const [raceTakeover, raceRenew, raceStaleTurn] = await Promise.all([
    server.setPresence(
      'race-room',
      grant,
      { meta: { owner: 'new' }, selection: null, ttlMs: 60_000 },
      { leaseId: 'work' }
    ),
    server.setPresence(
      'race-room',
      grant,
      { meta: { owner: 'old' }, selection: null, ttlMs: 60_000 },
      { expectedGeneration: gen1, leaseId: 'work' }
    ),
    server.run(
      'race-room',
      grant,
      (view) => {
        view.update((tx) => {
          tx.text.insert('Z', { at: { offset: 0, path: [0, 0] } });
        });

        return 'stale';
      },
      { lease: { generation: gen1, leaseId: 'work' } }
    ),
  ]);

  assert.equal(raceTakeover.ok, true);
  if (!raceTakeover.ok || !raceTakeover.lease) {
    throw new Error('expected takeover');
  }
  assert.ok(raceTakeover.lease.generation > gen1);
  reachedTakeoverBumped = true;

  // Since takeover ran first in room serialization, renew(gen1) and staleTurn(gen1) MUST fail cleanly.
  assert.equal(raceRenew.ok, false);
  assert.equal(raceStaleTurn.ok, false);
  if (!raceStaleTurn.ok && raceStaleTurn.receipt.status === 'refused') {
    assert.equal(raceStaleTurn.receipt.reason, 'lease');
    reachedStaleRefused = true;
  }

  const takeoverLease = raceTakeover.lease;

  // Concurrent duplicate idempotencyKey turns: exactly one executes fresh and commits once; rest return duplicate without value.
  let fnExecutions = 0;
  const dupAttempts = await Promise.all(
    Array.from({ length: isLight ? 4 : 8 }, () =>
      server.run(
        'race-room',
        grant,
        (view) => {
          fnExecutions += 1;
          view.update((tx) => {
            tx.text.insert('+', { at: { offset: 0, path: [0, 0] } });
          });

          return 'winner';
        },
        {
          idempotencyKey: 'shared-turn',
          lease: { generation: takeoverLease.generation, leaseId: 'work' },
        }
      )
    )
  );

  const freshWinners = dupAttempts.filter((r) => r.ok && !r.duplicate);
  const duplicates = dupAttempts.filter((r) => r.ok && r.duplicate);

  assert.equal(freshWinners.length, 1);
  assert.equal(duplicates.length, dupAttempts.length - 1);
  assert.equal(fnExecutions, 1);
  for (const dup of duplicates) {
    assert.equal('value' in dup, false);
    assert.equal(dup.receipt?.status, 'duplicate');
  }
  reachedRaceWinnerUnique = true;

  // Post-failure waiter liveness: a throwing trigger fails its turn without wedging queued follow-up turns.
  throwOnce = true;
  const [failed, recovered] = await Promise.all([
    server.run('race-room', grant, (view) => {
      view.update((tx) => {
        tx.text.insert('BAD', { at: { offset: 0, path: [0, 0] } });
      });
    }),
    server.run('race-room', grant, (view) => {
      view.update((tx) => {
        tx.text.insert('GOOD', { at: { offset: 0, path: [0, 0] } });
      });

      return 'alive';
    }),
  ]);

  assert.equal(failed.ok, false);
  assert.equal(recovered.ok, true);
  if (recovered.ok && !recovered.duplicate) {
    assert.equal(recovered.value, 'alive');
    const doc = await server.getDocument('race-room');

    assert.ok(doc);
    assert.equal(textOfFirstBlock(doc.document), 'GOOD+init');
    reachedPostFailureLive = true;
  }

  // Monotonic lease generation survives resetEpoch.
  const prevGen = raceTakeover.lease.generation;

  await server.resetEpoch('race-room');
  const postReset = await server.setPresence(
    'race-room',
    grant,
    { selection: null, ttlMs: 30_000 },
    { leaseId: 'work' }
  );

  assert.equal(postReset.ok, true);
  if (postReset.ok && postReset.lease) {
    assert.ok(postReset.lease.generation > prevGen);
    reachedResetMonotonic = true;
  }

  assertReached('lease-renew-preserved-gen', reachedRenewPreserved);
  assertReached('lease-takeover-bumped-gen', reachedTakeoverBumped);
  assertReached('lease-stale-turn-refused', reachedStaleRefused);
  assertReached('lease-survived-reset-monotonic', reachedResetMonotonic);
  assertReached('async-race-winner-unique', reachedRaceWinnerUnique);
  assertReached('post-failure-waiter-live', reachedPostFailureLive);
};

const checkLensNonInterference = async () => {
  const lens = defineLens({
    blocks: {
      where: (block) => (block as { id?: string }).id !== 'secret',
    },
  });
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () =>
      createEditor({
        initialValue: [
          { children: [{ text: 'Secret' }], id: 'secret', type: 'p' },
          { children: [{ text: 'Public' }], id: 'pub', type: 'p' },
        ],
      }),
    lens: (grant) => (grant.actor === 'scoped' ? lens : null),
    storage: memoryStorage(),
    triggers: [
      defineTrigger({
        evaluate: () => [
          { payload: { secret: true }, topic: 'internal.audit' },
        ],
        id: 'audit',
      }),
    ],
  });
  const scopedGrant: SyncGrant = {
    access: 'edit',
    actor: 'scoped',
    decide: false,
  };

  const runRes = await server.run('lens-room', scopedGrant, (view) => {
    view.update((tx) => {
      tx.text.insert('!', { at: { offset: 0, path: [0, 0] } });
    });

    return 'ok';
  });

  assert.equal(runRes.ok, true);
  if (runRes.ok && !runRes.duplicate) {
    assert.equal(runRes.outbox, undefined);
  }
  const lensOutbox = await server.listOutbox('lens-room');

  assert.equal(lensOutbox.length, 1);

  const snap = await server.getDocument('lens-room', { grant: scopedGrant });

  assert.equal(snap?.projected, true);
  assert.equal(snap?.revision, undefined);
};

const main = async () => {
  checkPureTriggerReferenceModel();
  console.log(
    '[outbox-actor-leases-invariants] PASS pure-trigger-reference-model'
  );
  await checkOutboxStateMachineAndAtomicity();
  console.log(
    '[outbox-actor-leases-invariants] PASS outbox-state-machine-and-atomicity'
  );
  await checkProjectionCursorParity();
  console.log('[outbox-actor-leases-invariants] PASS projection-cursor-parity');
  await checkLeaseFencingAndOverlappingAsyncRaces();
  console.log(
    '[outbox-actor-leases-invariants] PASS lease-fencing-and-overlapping-async-races'
  );
  await checkLensNonInterference();
  console.log('[outbox-actor-leases-invariants] PASS lens-non-interference');
  console.log(
    `[outbox-actor-leases-invariants] ALL CHECKS PASSED (${isLight ? 'light' : 'full'})`
  );
};

await main();
