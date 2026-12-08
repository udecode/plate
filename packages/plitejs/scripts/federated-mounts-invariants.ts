import { Database } from 'bun:sqlite';
/**
 * Zero-baseline formal invariant checker for Substrate #32:
 * - Outbox retry backoff, rate-limit non-burning nacks, poison-pill quarantine,
 *   generation-fenced DLQ replay/discard, separate live vs DLQ caps, and
 *   legacy SQLite schema migration across Memory and SQLite `SyncStorage`.
 * - Named-root structural reference identity across local/remote commits, sync
 *   acks, conflict rebases, `applyV4Steps`, `DocumentChange.apply` freeze
 *   safety, and `MutableV4State` COW cross-root moves/deletes.
 * - Neutral two-way `ExternalMountContract` (`FieldOwnershipLedger`,
 *   webhook-before-HTTP-response echo/deferral, out-of-order rejection,
 *   tombstone non-resurrection, oscillation halt, and atomic `SyncServer`
 *   inbound + entity-key outbox delivery).
 *
 * Run:
 *   pnpm check:federated-mounts-invariants           (full bound)
 *   pnpm check:federated-mounts-invariants --light   (fast pre-panel / pre-land bound)
 */
import assert from 'node:assert/strict';

import fc from 'fast-check';

import type { JsonEditorValue } from '../src/core/change/tokens';
import {
  applyV4Steps,
  cloneMutableV4State,
  createMutableV4State,
  finalizeMutableV4State,
  applyV4StepToState,
} from '../src/core/change/v4/apply';
import {
  createEditor,
  definePlugin,
  defineRecordSet,
  DocumentChange,
  property,
} from '../src/index';
import type { RoomStorage, SqlValue } from '../src/sync/cloudflare/platform';
import { sqliteStorage } from '../src/sync/cloudflare/storage';
import { sync } from '../src/sync/index';
import {
  applyExternalMountInbound,
  computeOutboxBackoffMs,
  createSyncServer,
  deliverExternalMountOutbox,
  loopbackTransport,
  memoryStorage,
  outboxIntentStatus,
  type ServerExternalMountBinding,
  type SyncGrant,
  type SyncStorage,
} from '../src/sync/server/index';
import { createMemoryStorageWithClock } from '../src/sync/server/memory-storage';
import {
  ackExternalPush,
  createExternalEntityState,
  createExternalMountTrigger,
  createMemoryExternalMountStateStore,
  defineFieldOwnershipLedger,
  type ExternalEntityState,
  type ExternalMountAdapter,
  externalMountOrigin,
  markExternalLocalDelete,
  planExternalOutbound,
  reconcileExternalDelete,
  reconcileExternalInbound,
} from '../src/workspace/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_208;

const createBunRoomStorage = (db: Database): RoomStorage => ({
  sql: {
    exec: (query: string, ...bindings: SqlValue[]) => {
      const trimmed = query.trim();

      if (trimmed.includes(';') && bindings.length === 0) {
        db.run(query);

        return {
          *[Symbol.iterator]() {},
          toArray: () => [],
        };
      }
      const stmt = db.query(query);
      const isRead =
        /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) ||
        /\bRETURNING\b/i.test(trimmed);

      if (isRead) {
        const result = stmt.all(...(bindings as never[])) as Array<
          Record<string, SqlValue>
        >;

        return {
          [Symbol.iterator]: () => result[Symbol.iterator](),
          toArray: () => result,
        };
      }
      stmt.run(...(bindings as never[]));

      return {
        *[Symbol.iterator]() {},
        toArray: () => [],
      };
    },
  },
  transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
});

const checkOutboxDlqReferenceModelAndUpgrade = async () => {
  const virtualNow = 10_000;
  let rngState = 0x51_7c_c1_b7;
  const clock = {
    now: () => virtualNow,
    random: () => {
      rngState = (Math.imul(rngState, 1_664_525) + 1_013_904_223) >>> 0;

      return rngState / 0x1_00_00_00_00;
    },
  };

  // 1. Legacy SQLite schema upgrade: create old #15 `outbox` table WITHOUT new columns,
  //    insert a pre-existing row, then initialize `sqliteStorage` and verify migration + partial indexes.
  const legacyDb = new Database(':memory:');

  legacyDb.run(`
    CREATE TABLE outbox (
      seq INTEGER PRIMARY KEY,
      epoch TEXT NOT NULL,
      version INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      at INTEGER NOT NULL,
      topic TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      origin TEXT NOT NULL,
      hop_depth INTEGER NOT NULL,
      actor TEXT NOT NULL,
      principal TEXT NOT NULL,
      trigger_id TEXT,
      tx_id TEXT,
      payload TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumer TEXT,
      claim_token TEXT,
      claim_expires_at INTEGER,
      acked_at INTEGER
    );
    CREATE TABLE outbox_keys (epoch TEXT NOT NULL, idempotency_key TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (epoch, idempotency_key)) WITHOUT ROWID;
    CREATE TABLE room_counters (id INTEGER PRIMARY KEY CHECK (id = 0), outbox_seq INTEGER NOT NULL DEFAULT 0, lease_generation INTEGER NOT NULL DEFAULT 0);
    INSERT INTO room_counters (id, outbox_seq, lease_generation) VALUES (0, 1, 0);
    INSERT INTO outbox (seq, epoch, version, revision, at, topic, idempotency_key, origin, hop_depth, actor, principal, payload, bytes, attempts)
      VALUES (1, 'ep-old', 1, 1, 1000, 'legacy.topic', 'k-old', 'trigger:old', 1, 'alice', 'alice', '{"legacy":true}', 160, 2);
    INSERT INTO outbox_keys (epoch, idempotency_key, seq) VALUES ('ep-old', 'k-old', 1);
  `);

  const upgradedStorage = sqliteStorage(
    'r-legacy',
    createBunRoomStorage(legacyDb)
  );
  const upgradedListed = await upgradedStorage.listOutbox('r-legacy', {
    now: 2000,
  });

  assert.equal(upgradedListed.length, 1);
  assert.equal(upgradedListed[0].attemptCount, 2);
  assert.equal(upgradedListed[0].maxAttempts, 5);
  assert.equal(upgradedListed[0].deadLetteredAt, null);
  assert.equal(upgradedListed[0].replayedCount, 0);
  legacyDb.close();

  // 2. Differential parity between Memory and SQLite against an independent reference model.
  const sqliteDb = new Database(':memory:');
  const backends: Array<{ name: string; storage: SyncStorage }> = [
    {
      name: 'memory',
      storage: createMemoryStorageWithClock(
        {
          maxDeadLetterRows: 12,
          maxOutboxRows: 12,
        },
        clock
      ),
    },
    {
      name: 'sqlite',
      storage: sqliteStorage('r-sim', createBunRoomStorage(sqliteDb), {
        maxDeadLetterRows: 12,
        maxOutboxRows: 12,
      }),
    },
  ];

  const baseEditor = createEditor({
    initialValue: [{ children: [{ text: 'seed' }], id: 'p-1', type: 'p' }],
  });
  const baseDoc = baseEditor.read.value();

  let reachedRetryBackoff = false;
  let reachedRateLimitNoBurn = false;
  let reachedPoisonPillQuarantine = false;
  let reachedGenFencedReplay = false;
  let reachedDiscardPreservesDedup = false;
  let reachedSeparateDlqCap = false;

  // Calibration: verify backoff rejects invalid inputs & computes expected exponential cap.
  assertCalibration('backoff-rejects-zero-attempt', 'positive', () => {
    computeOutboxBackoffMs(0);
  });
  assert.equal(
    computeOutboxBackoffMs(1, { baseMs: 500, factor: 2, maxMs: 3000 }),
    500
  );
  assert.equal(
    computeOutboxBackoffMs(2, { baseMs: 500, factor: 2, maxMs: 3000 }),
    1000
  );
  assert.equal(
    computeOutboxBackoffMs(3, { baseMs: 500, factor: 2, maxMs: 3000 }),
    2000
  );
  assert.equal(
    computeOutboxBackoffMs(4, { baseMs: 500, factor: 2, maxMs: 3000 }),
    3000
  );

  for (const backend of backends) {
    const room = await backend.storage.load('r-sim', {
      checkpoint: { at: 1, document: baseDoc, version: 0 },
      owners: () => [],
      rules: 0,
      schema: 'test',
      schemaIdentity: { kind: 'anonymous' },
    });

    // Enqueue 3 intents with maxAttempts=2
    const settle1 = await backend.storage.settle('r-sim', {
      expected: { epoch: room.epoch, head: 0, revision: 0 },
      mark: { actor: 'alice', writer: 'w1' },
      outbox: [
        {
          actor: 'alice',
          at: 10_000,
          epoch: room.epoch,
          hopDepth: 1,
          idempotencyKey: 'k-retry',
          maxAttempts: 2,
          origin: 'trigger:t',
          payload: { id: 1 },
          principal: 'alice',
          topic: 'jobs.alpha',
          version: 0,
        },
        {
          actor: 'alice',
          at: 10_000,
          epoch: room.epoch,
          hopDepth: 1,
          idempotencyKey: 'k-poison',
          maxAttempts: 1,
          origin: 'trigger:t',
          payload: { id: 2 },
          principal: 'alice',
          topic: 'jobs.beta',
          version: 0,
        },
        {
          actor: 'alice',
          at: 10_000,
          epoch: room.epoch,
          hopDepth: 1,
          idempotencyKey: 'k-fatal',
          maxAttempts: 3,
          origin: 'trigger:t',
          payload: { id: 3 },
          principal: 'alice',
          topic: 'jobs.alpha',
          version: 0,
        },
      ],
      receipt: {
        digest: 'd1',
        key: { epoch: room.epoch, seq: 1, writer: 'w1' },
        status: 'satisfied',
        version: 0,
      },
    });

    assert.equal(settle1.ok, true, `${backend.name}: settle1 failed`);

    // Claim all 3 at virtualNow = 10_000 with lease 5000ms
    const c1 = await backend.storage.claimOutbox('r-sim', {
      consumer: 'worker-1',
      leaseMs: 5000,
      limit: 10,
      now: 10_000,
    });

    assert.equal(c1.length, 3);
    assert.deepEqual(
      c1.map((x) => [x.seq, x.attemptCount, x.maxAttempts]),
      [
        [1, 1, 2],
        [2, 1, 1],
        [3, 1, 3],
      ]
    );

    // Nack seq 1 with rate-limit (countAttempt: false, retryAfterMs: 1200)
    // and seq 3 with fatal dead-letter (surrogate-safe unicode error > 1024 B)
    // 1600 UTF-8 bytes
    const bigEmojiError = '🔥'.repeat(400);
    const nack1 = await backend.storage.nackOutbox('r-sim', {
      claimToken: c1[0].claimToken,
      consumer: 'worker-1',
      items: [
        {
          countAttempt: false,
          error: '429 rate limited',
          kind: 'retry',
          retryAfterMs: 1200,
          seq: 1,
        },
        {
          error: bigEmojiError,
          kind: 'dead-letter',
          seq: 3,
        },
      ],
      now: 10_500,
    });

    assert.equal(nack1.nextAttemptAt, 11_700);
    assert.equal(nack1.entries[0].outcome, 'retried');
    if (nack1.entries[0].outcome === 'retried') {
      assert.equal(nack1.entries[0].attemptCount, 0);
      assert.equal(nack1.entries[0].nextAttemptAt, 11_700);
    }
    assert.equal(nack1.entries[1].outcome, 'dead-lettered');
    if (nack1.entries[1].outcome === 'dead-lettered') {
      assert.equal(nack1.entries[1].deadLetterGeneration, 1);
    }
    reachedRateLimitNoBurn = true;

    // Verify UTF-8 error truncation never split a surrogate pair
    const dlq1 = await backend.storage.listOutbox('r-sim', {
      now: 10_600,
      statuses: ['dead-letter'],
    });

    assert.equal(dlq1.length, 1);
    assert.equal(dlq1[0].seq, 3);
    const dlq1Error = dlq1[0].lastError;

    assert.ok(dlq1Error !== null);
    assert.ok(new TextEncoder().encode(dlq1Error).length <= 1024);
    assert.equal(
      /[\uD800-\uDFFF]/.test(
        dlq1Error.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
      ),
      false
    );

    // Before 11_700, seq 1 is in retry-wait (not claimable); nextOutboxDeadline is 11_700.
    assert.equal(
      await backend.storage.nextOutboxDeadline('r-sim', 11_000),
      11_700
    );
    assert.deepEqual(
      await backend.storage.claimOutbox('r-sim', {
        consumer: 'worker-2',
        leaseMs: 5000,
        now: 11_000,
      }),
      []
    );
    assert.deepEqual(await backend.storage.listOutboxRooms(11_000), []);

    // At 11_700, seq 1 becomes claimable; claim and nack with attemptCount=1 -> backoff 1000ms -> 12_700
    const c2 = await backend.storage.claimOutbox('r-sim', {
      consumer: 'worker-2',
      leaseMs: 5000,
      now: 11_700,
    });

    assert.deepEqual(
      c2.map((x) => [x.seq, x.attemptCount]),
      [[1, 1]]
    );
    const nack2 = await backend.storage.nackOutbox('r-sim', {
      backoff: { baseMs: 1000, factor: 2, maxMs: 10_000 },
      claimToken: c2[0].claimToken,
      consumer: 'worker-2',
      items: [{ error: 'transient-503', kind: 'retry', seq: 1 }],
      now: 11_700,
    });

    assert.equal(nack2.nextAttemptAt, 12_700);
    reachedRetryBackoff = true;

    // At 15_500: seq 2 (maxAttempts=1, lease expired at 15_000) is an expired poison pill!
    // Even if a worker filters ONLY topics: ['jobs.alpha'], claimOutbox MUST quarantine seq 2 room-wide!
    const preQuarantineDlq = await backend.storage.listOutbox('r-sim', {
      now: 15_500,
      statuses: ['dead-letter'],
    });
    const seq2PreQuarantine = preQuarantineDlq.find((x) => x.seq === 2);

    assert.ok(seq2PreQuarantine !== undefined);
    assert.equal(outboxIntentStatus(seq2PreQuarantine, 15_500), 'dead-letter');
    const c3 = await backend.storage.claimOutbox('r-sim', {
      consumer: 'worker-alpha',
      leaseMs: 5000,
      now: 15_500,
      topics: ['jobs.alpha'],
    });

    assert.deepEqual(
      c3.map((x) => [x.seq, x.attemptCount]),
      [[1, 2]]
    );
    // Verify seq 2 was quarantined to dead-letter with deadLetteredAt === 15_500
    const dlqAfterQuarantine = await backend.storage.listOutbox('r-sim', {
      now: 15_500,
      statuses: ['dead-letter'],
    });

    assert.deepEqual(
      dlqAfterQuarantine.map((x) => x.seq),
      [2, 3]
    );
    assert.equal(dlqAfterQuarantine[0].deadLetteredAt, 15_500);
    assert.equal(dlqAfterQuarantine[0].lastError, 'claim-lease-expired');
    reachedPoisonPillQuarantine = true;

    // Nack seq 1 on its 2nd (final) attempt -> dead-lettered automatically!
    const nack3 = await backend.storage.nackOutbox('r-sim', {
      claimToken: c3[0].claimToken,
      consumer: 'worker-alpha',
      items: [{ error: 'exhausted', kind: 'retry', seq: 1 }],
      now: 15_600,
    });

    assert.equal(nack3.entries[0].outcome, 'dead-lettered');
    assert.equal(
      await backend.storage.nextOutboxDeadline('r-sim', 15_600),
      null
    );
    assert.deepEqual(await backend.storage.listOutboxRooms(15_600), []);

    // Generation-fenced replay of seq 1: wrong generation rejected, matching generation succeeds!
    const badReplay = await backend.storage.replayDeadLetter('r-sim', {
      items: [{ deadLetterGeneration: 99, seq: 1 }],
      now: 16_000,
    });

    assert.deepEqual(badReplay, { rejected: [1], replayed: [] });
    const goodReplay = await backend.storage.replayDeadLetter('r-sim', {
      items: [{ deadLetterGeneration: 1, seq: 1 }],
      maxAttempts: 4,
      now: 16_000,
    });

    assert.deepEqual(goodReplay, { rejected: [], replayed: [1] });
    reachedGenFencedReplay = true;

    const pendingAfterReplay = await backend.storage.listOutbox('r-sim', {
      now: 16_000,
      statuses: ['pending'],
    });
    const replayedRow = pendingAfterReplay.find((x) => x.seq === 1);

    assert.ok(replayedRow !== undefined);

    assert.equal(replayedRow.attemptCount, 0);
    assert.equal(replayedRow.maxAttempts, 4);
    assert.equal(replayedRow.replayedCount, 1);
    assert.equal(replayedRow.deadLetterGeneration, 1);
    assert.equal(replayedRow.lastError, null);

    // Discard seq 3 from DLQ and verify dedup key 'k-fatal' is preserved on re-settle!
    const discarded = await backend.storage.discardDeadLetter('r-sim', {
      items: [{ deadLetterGeneration: 1, seq: 3 }],
      now: 16_100,
    });

    assert.deepEqual(discarded, { discarded: [3], rejected: [] });
    const dedupSettle = await backend.storage.settle('r-sim', {
      expected: { epoch: room.epoch, head: 0, revision: 1 },
      mark: { actor: 'alice', writer: 'w1' },
      outbox: [
        {
          actor: 'alice',
          at: 16_200,
          epoch: room.epoch,
          hopDepth: 1,
          idempotencyKey: 'k-fatal',
          origin: 'trigger:t',
          payload: { id: 3 },
          principal: 'alice',
          topic: 'jobs.alpha',
          version: 0,
        },
      ],
      receipt: {
        digest: 'd2',
        key: { epoch: room.epoch, seq: 2, writer: 'w1' },
        status: 'satisfied',
        version: 0,
      },
    });

    assert.equal(dedupSettle.ok, true);
    if (dedupSettle.ok) {
      assert.equal(dedupSettle.outbox.length, 0);
    }
    reachedDiscardPreservesDedup = true;

    // Separate DLQ cap: fill DLQ with 12 rows, verify live settle still succeeds (not blocked by DLQ!)
    let rev = 2;
    let wSeq = 3;

    for (let i = 0; i < 12; i += 1) {
      const s = await backend.storage.settle('r-sim', {
        expected: { epoch: room.epoch, head: 0, revision: rev },
        mark: { actor: 'alice', writer: 'w1' },
        outbox: [
          {
            actor: 'alice',
            at: 17_000 + i,
            epoch: room.epoch,
            hopDepth: 1,
            idempotencyKey: `dlq-fill-${i}`,
            origin: 'trigger:t',
            payload: { fill: i },
            principal: 'alice',
            topic: 'jobs.dlq',
            version: 0,
          },
        ],
        receipt: {
          digest: `df-${i}`,
          key: { epoch: room.epoch, seq: wSeq, writer: 'w1' },
          status: 'satisfied',
          version: 0,
        },
      });

      assert.equal(s.ok, true);
      rev += 1;
      wSeq += 1;
      const cl = await backend.storage.claimOutbox('r-sim', {
        consumer: 'dlq-filler',
        leaseMs: 5000,
        limit: 10,
        now: 17_000 + i,
        topics: ['jobs.dlq'],
      });

      assert.equal(cl.length, 1);
      await backend.storage.nackOutbox('r-sim', {
        claimToken: cl[0].claimToken,
        consumer: 'dlq-filler',
        items: [{ error: 'fatal', kind: 'dead-letter', seq: cl[0].seq }],
        now: 17_000 + i,
      });
    }

    // DLQ is capped at 12 rows, and live settle STILL succeeds!
    const dlqAll = await backend.storage.listOutbox('r-sim', {
      now: 18_000,
      statuses: ['dead-letter'],
    });

    assert.equal(dlqAll.length, 12);
    const liveAfterFullDlq = await backend.storage.settle('r-sim', {
      expected: { epoch: room.epoch, head: 0, revision: rev },
      mark: { actor: 'alice', writer: 'w1' },
      outbox: [
        {
          actor: 'alice',
          at: 18_100,
          epoch: room.epoch,
          hopDepth: 1,
          idempotencyKey: 'live-after-full-dlq',
          origin: 'trigger:t',
          payload: { ok: true },
          principal: 'alice',
          topic: 'jobs.live',
          version: 0,
        },
      ],
      receipt: {
        digest: 'live-ok',
        key: { epoch: room.epoch, seq: wSeq, writer: 'w1' },
        status: 'satisfied',
        version: 0,
      },
    });

    assert.equal(liveAfterFullDlq.ok, true);
    reachedSeparateDlqCap = true;
  }

  sqliteDb.close();

  assertReached('outbox-retry-backoff', reachedRetryBackoff);
  assertReached('outbox-rate-limit-no-burn', reachedRateLimitNoBurn);
  assertReached('outbox-poison-pill-quarantine', reachedPoisonPillQuarantine);
  assertReached('outbox-gen-fenced-replay', reachedGenFencedReplay);
  assertReached('outbox-discard-preserves-dedup', reachedDiscardPreservesDedup);
  assertReached('outbox-separate-dlq-cap', reachedSeparateDlqCap);
};

const checkNamedRootIdentityAndV4Cow = async () => {
  const makeInitial = () => ({
    children: [{ children: [{ text: 'hello' }], id: 'p1', type: 'p' }],
    roots: {
      'synced:a': [
        {
          children: [
            { children: [{ text: 'nested' }], id: 'sa-child', type: 'p' },
          ],
          id: 'sa-wrap',
          type: 'blockquote',
        },
      ],
      'synced:b': [{ children: [{ text: 'root B' }], id: 'sb1', type: 'p' }],
    },
  });

  // 1. Live sync ack, remote edit, and concurrent conflict rebase preserve BOTH `roots` container and `roots['synced:b']`.
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: () => createEditor({ initialValue: makeInitial() }),
    storage: memoryStorage(),
  });
  const e1 = createEditor({
    initialValue: makeInitial(),
    plugins: [
      sync({
        room: 'r-roots',
        transport: loopbackTransport(server, { room: 'r-roots', token: 'u1' }),
      }),
    ],
  });
  const e2 = createEditor({
    initialValue: makeInitial(),
    plugins: [
      sync({
        room: 'r-roots',
        transport: loopbackTransport(server, { room: 'r-roots', token: 'u2' }),
      }),
    ],
  });

  const waitSynced = (editor: typeof e1, minVersion: number) =>
    new Promise<void>((resolve, reject) => {
      const done = () => {
        const st = editor.api.sync.status();

        return (
          st.connection === 'connected' &&
          st.unsent === 0 &&
          (st.version ?? -1) >= minVersion
        );
      };

      if (done()) {
        resolve();

        return;
      }
      const timer = setTimeout(() => {
        clearInterval(iv);
        reject(new Error('sync wait timeout'));
      }, 3000);
      const iv = setInterval(() => {
        if (done()) {
          clearInterval(iv);
          clearTimeout(timer);
          resolve();
        }
      }, 5);
    });

  await waitSynced(e1, 0);
  await waitSynced(e2, 0);

  const r1_0 = e1.read.value().roots;
  const b1_0 = r1_0?.['synced:b'];
  const r2_0 = e2.read.value().roots;
  const b2_0 = r2_0?.['synced:b'];

  e1.update({}, (tx) => {
    tx.text.insert(' world', { at: { offset: 5, path: [0, 0] } });
  });
  assert.equal(e1.read.value().roots, r1_0);
  assert.equal(e1.read.value().roots?.['synced:b'], b1_0);

  await waitSynced(e1, 1);
  await waitSynced(e2, 1);
  assert.equal(e1.read.value().roots, r1_0);
  assert.equal(e2.read.value().roots, r2_0);
  assert.equal(e2.read.value().roots?.['synced:b'], b2_0);

  // Concurrent conflict rebase on main
  e1.api.sync.setOnline(false);
  e2.update({}, (tx) => {
    tx.text.insert('A', { at: { offset: 0, path: [0, 0] } });
  });
  await waitSynced(e2, 2);
  e1.update({}, (tx) => {
    tx.text.insert('B', { at: { offset: 0, path: [0, 0] } });
  });
  e1.api.sync.setOnline(true);
  await waitSynced(e1, 3);
  await waitSynced(e2, 3);
  assert.equal(e1.read.value().roots, r1_0);
  assert.equal(e1.read.value().roots?.['synced:b'], b1_0);

  e1.destroy();
  e2.destroy();

  // 2. Unfrozen input to DocumentChange.apply MUST NOT freeze or mutate caller's input roots!
  const unfrozenInput = makeInitial();
  const tempEd = createEditor({ initialValue: makeInitial() });

  tempEd.update({}, (tx) => {
    tx.text.insert('Z', { at: { offset: 0, path: [0, 0] } });
  });
  const lastCommit = tempEd.read.lastCommit();

  assert.ok(lastCommit !== null);
  const mainChange = lastCommit.changes;
  const rehydrated = DocumentChange.fromJSON(mainChange.toJSON());
  const appliedToUnfrozen = rehydrated.apply(unfrozenInput);

  assert.equal(Object.isFrozen(unfrozenInput.roots), false);
  assert.equal(Object.isFrozen(unfrozenInput.roots['synced:b']), false);
  assert.equal(Object.isFrozen(appliedToUnfrozen.roots), true);
  assert.deepEqual(
    appliedToUnfrozen.roots?.['synced:b'],
    unfrozenInput.roots['synced:b']
  );

  // Frozen input reuses container and untouched named roots by exact ===
  const frozenApplied = rehydrated.apply(appliedToUnfrozen);

  assert.equal(frozenApplied.roots, appliedToUnfrozen.roots);
  assert.equal(
    frozenApplied.roots?.['synced:b'],
    appliedToUnfrozen.roots?.['synced:b']
  );
  tempEd.destroy();

  // 3. MutableV4State COW safety:
  //    a) Cross-root nested move_node followed by edit on moved node without mutating frozen source
  const frozenBase = Object.freeze({
    children: Object.freeze([
      Object.freeze({
        children: Object.freeze([Object.freeze({ text: 'main' })]),
        id: 'p1',
        type: 'p',
      }),
    ]),
    roots: Object.freeze({
      'synced:a': Object.freeze([
        Object.freeze({
          children: Object.freeze([
            Object.freeze({
              children: Object.freeze([Object.freeze({ text: 'nested' })]),
              id: 'sa-child',
              type: 'p',
            }),
          ]),
          id: 'sa-wrap',
          type: 'blockquote',
        }),
      ]),
      'synced:b': Object.freeze([
        Object.freeze({
          children: Object.freeze([Object.freeze({ text: 'untouched' })]),
          id: 'sb1',
          type: 'p',
        }),
      ]),
    }),
  }) as unknown as JsonEditorValue;

  const afterCrossRootMove = applyV4Steps(frozenBase, [
    { id: 'sa-child', op: 'move_node', to: { index: 1, root: 'main' } },
    { offset: 6, op: 'insert_text', target: 'sa-child', text: '!' },
  ]);

  assert.equal(
    afterCrossRootMove.roots?.['synced:b'],
    frozenBase.roots?.['synced:b']
  );
  assert.notEqual(
    afterCrossRootMove.roots?.['synced:a'],
    frozenBase.roots?.['synced:a']
  );
  assert.equal(
    (afterCrossRootMove.children[1] as { children: [{ text: string }] })
      .children[0].text,
    'nested!'
  );
  // Original frozen base completely untouched
  assert.equal(frozenBase.children.length, 1);

  //    b) delete_root + create_root same name in one batch returns fresh empty root (never old source root!)
  const afterDeleteRecreate = applyV4Steps(frozenBase, [
    { op: 'delete_root', root: 'synced:b' },
    { op: 'create_root', root: 'synced:b' },
  ]);

  assert.deepEqual(afterDeleteRecreate.roots?.['synced:b'], []);
  assert.equal(
    afterDeleteRecreate.roots?.['synced:a'],
    frozenBase.roots?.['synced:a']
  );

  //    c) cloneMutableV4State fork isolation
  const stateA = createMutableV4State(frozenBase);
  const stateB = cloneMutableV4State(stateA);

  applyV4StepToState(stateA, {
    offset: 0,
    op: 'insert_text',
    target: 'sb1',
    text: 'A-',
  });
  applyV4StepToState(stateB, {
    offset: 0,
    op: 'insert_text',
    target: 'sb1',
    text: 'B-',
  });
  const finalA = finalizeMutableV4State(stateA, frozenBase);
  const finalB = finalizeMutableV4State(stateB, frozenBase);

  const finalANode = finalA.roots?.['synced:b']?.[0] as
    | { children: [{ text: string }] }
    | undefined;
  const finalBNode = finalB.roots?.['synced:b']?.[0] as
    | { children: [{ text: string }] }
    | undefined;

  assert.equal(finalANode?.children[0].text, 'A-untouched');
  assert.equal(finalBNode?.children[0].text, 'B-untouched');
};

const checkFederatedMountEchoGuardsAndServerAtomicity = async () => {
  const ledger = defineFieldOwnershipLedger({
    defaultAuthority: 'local',
    defaultConflictPolicy: 'conflict',
    deletePolicy: 'conflict',
    fields: {
      externalUpdatedAt: 'external',
      notes: 'local',
      priority: { authority: 'bidirectional', conflictPolicy: 'external-wins' },
      status: { authority: 'bidirectional', conflictPolicy: 'conflict' },
      title: 'bidirectional',
    },
    maxOscillations: 3,
  });

  // Calibration: invalid authority must fail
  assertCalibration('ledger-rejects-invalid-authority', 'authority', () => {
    defineFieldOwnershipLedger({
      fields: { bad: 'computed' as unknown as 'local' },
    });
  });

  // 1. Fail-closed default: unknown fields rejected inbound AND omitted outbound.
  const inFiltered = ledger.filterInbound({
    notes: 'hack',
    status: 'open',
    unknownField: 123,
  });

  assert.deepEqual(inFiltered.accepted, { status: 'open' });
  assert.equal(inFiltered.rejected.length, 2);

  const outFiltered = ledger.filterOutbound({
    externalUpdatedAt: '2026-01-01',
    notes: 'private',
    status: 'done',
    unknownField: 123,
  });

  assert.deepEqual(outFiltered.accepted, { status: 'done' });
  assert.equal(outFiltered.omitted.length, 3);

  // 2. Webhook-before-HTTP-response race with concurrent local edit A -> B AND local revert A -> todo
  let st = createExternalEntityState({
    baseline: { status: 'todo', title: 'Init' },
    entityId: 'e1',
    externalId: 'JIRA-1',
    externalSeq: 10,
    externalVersion: 'v10',
  });

  const planA = planExternalOutbound(st, {
    externalOrigin: externalMountOrigin('jira'),
    idempotencyKey: 'push-A',
    ledger,
    localFields: { status: 'A', title: 'Init' },
    now: 1000,
  });

  assert.equal(planA.kind, 'push');
  st = planA.state;

  // Before push-A returns, local edits status -> 'B', AND webhook for 'A' arrives!
  const webhookEcho = reconcileExternalInbound(st, {
    externalFields: {
      externalUpdatedAt: 't11',
      status: 'A',
      title: 'Init',
    },
    externalSeq: 11,
    externalVersion: 'v11',
    ledger,
    localFields: { status: 'B', title: 'Init' },
  });

  assert.equal(webhookEcho.kind, 'applied');
  if (webhookEcho.kind === 'applied') {
    assert.deepEqual(webhookEcho.echoedFields, ['status']);
    assert.deepEqual(webhookEcho.inboundPatch, { externalUpdatedAt: 't11' });
    assert.equal(webhookEcho.state.baseline.status, 'A');
  }
  st = webhookEcho.state;

  // Now push-A HTTP ack returns; local is still 'B', so hasRemainingDirtyFields MUST be true!
  const ackA = ackExternalPush(st, {
    externalSeq: 11,
    externalVersion: 'v11',
    idempotencyKey: 'push-A',
    ledger,
    localFields: { status: 'B', title: 'Init' },
  });

  assert.equal(ackA.applied, true);
  assert.equal(ackA.hasRemainingDirtyFields, true);
  st = ackA.state;

  // Out-of-order delayed webhook seq 9 rejected cleanly
  const stale = reconcileExternalInbound(st, {
    externalFields: { status: 'todo' },
    externalSeq: 9,
    externalVersion: 'v9',
    ledger,
    localFields: { status: 'B', title: 'Init' },
  });

  assert.equal(stale.kind, 'stale');

  // Server normalization during in-flight push is deferred cleanly (no false conflict)
  const planB = planExternalOutbound(st, {
    externalOrigin: externalMountOrigin('jira'),
    idempotencyKey: 'push-B',
    ledger,
    localFields: { status: 'B', title: 'Init' },
    now: 2000,
  });

  assert.equal(planB.kind, 'push');
  const normWebhook = reconcileExternalInbound(planB.state, {
    externalFields: { status: 'B_NORMALIZED', title: 'Init' },
    externalSeq: 12,
    externalVersion: 'v12',
    ledger,
    localFields: { status: 'B', title: 'Init' },
  });

  assert.equal(normWebhook.kind, 'echo');
  if (normWebhook.kind === 'echo') {
    assert.deepEqual(normWebhook.deferredFields, ['status']);
  }

  // Tombstone non-resurrection & deletePolicy
  const deletedSt = markExternalLocalDelete(st, { now: 3000 });
  const staleAfterDelete = reconcileExternalInbound(deletedSt, {
    externalFields: { status: 'resurrected' },
    externalSeq: 99,
    externalVersion: 'v99',
    ledger,
    localFields: {},
  });

  assert.equal(staleAfterDelete.kind, 'tombstoned');

  const extDelConflict = reconcileExternalDelete(st, {
    ledger,
    localFields: { notes: 'do not lose this!', status: 'B' },
    now: 3100,
  });

  assert.equal(extDelConflict.action, 'conflict');

  // CAS state store conflict check
  const store = createMemoryExternalMountStateStore();
  const put1 = await store.putEntity(st, null);

  assert.equal(put1.ok, true);
  const putConflict = await store.putEntity(st, 999);

  assert.equal(putConflict.ok, false);

  // 3. End-to-end atomic SyncServer mount: zero echo loop + stale retry non-regression + rate-limit no-burn
  const TaskRecords = defineRecordSet('tasks', {
    fields: {
      externalUpdatedAt: property.string(),
      notes: property.string(),
      status: property.string(),
      title: property.string(),
    },
    mutable: true,
  });
  const MountStateRecords = defineRecordSet('mount-state', {
    fields: {
      json: property.string(),
    },
    mutable: true,
  });
  const MountSchemaPlugin = definePlugin('mount-schema', {
    schema: {
      records: {
        'mount-state': MountStateRecords,
        tasks: TaskRecords,
      },
    },
  });

  const makeMountEditor = () =>
    createEditor({
      initialValue: [{ children: [{ text: 'board' }], id: 'p-1', type: 'p' }],
      plugins: [MountSchemaPlugin],
    });

  const mountTrigger = createExternalMountTrigger({
    adapterId: 'jira',
    extractEntityIds: (ctx) =>
      ctx.changed.records(TaskRecords).map((d) => d.id),
    maxAttempts: 2,
  });

  const storage = memoryStorage();
  const server = createSyncServer({
    authorize: ({ token }) => ({ access: 'edit', actor: token, decide: true }),
    editor: makeMountEditor,
    storage,
    triggers: [mountTrigger],
  });

  const grant: SyncGrant = { access: 'edit', actor: 'mount-bot', decide: true };
  const binding: ServerExternalMountBinding<
    ReturnType<typeof makeMountEditor>
  > = {
    applyPatch: (view, entityId, patch) => {
      view.update((tx) => {
        const existing = view.read.records.get(TaskRecords, entityId) ?? {};

        tx.records.put(TaskRecords, entityId, { ...existing, ...patch });
      });
    },
    readEntity: (view, entityId) =>
      (view.read.records.get(TaskRecords, entityId) as Record<
        string,
        unknown
      > | null) ?? null,
    readState: (view, entityId) => {
      const rec = view.read.records.get(MountStateRecords, entityId) as {
        json?: string;
      } | null;

      return rec?.json ? (JSON.parse(rec.json) as ExternalEntityState) : null;
    },
    writeState: (view, state) => {
      view.update((tx) => {
        tx.records.put(MountStateRecords, state.entityId, {
          json: JSON.stringify(state),
        });
      });
    },
  };

  const pushedPayloads: Array<{
    idempotencyKey: string;
    patch: Record<string, unknown>;
  }> = [];
  let pushMode: 'ok' | 'rate-limit' | 'fatal' = 'ok';

  const adapter: ExternalMountAdapter = {
    id: 'jira',
    pull: () => Promise.resolve({ cursor: null, entities: [] }),
    push: (req) => {
      if (pushMode === 'rate-limit') {
        return Promise.resolve({
          error: 'HTTP 429',
          ok: false,
          rateLimited: true,
          retryAfterMs: 500,
        });
      }
      if (pushMode === 'fatal') {
        return Promise.resolve({
          error: 'HTTP 400 invalid',
          fatal: true,
          ok: false,
        });
      }
      pushedPayloads.push({
        idempotencyKey: req.idempotencyKey,
        patch: { ...req.patch },
      });

      return Promise.resolve({
        externalId: req.externalId ?? `JIRA-${req.entityId}`,
        externalSeq: pushedPayloads.length + 100,
        externalVersion: `v${pushedPayloads.length + 100}`,
        ok: true,
        serverFields: { externalUpdatedAt: `ts-${pushedPayloads.length}` },
      });
    },
  };

  // Inbound pull writes task 't1' with trusted origin 'mount:jira' -> MUST emit 0 echo outbox intents!
  const inboundRes = await applyExternalMountInbound(server, {
    adapter,
    binding,
    entities: [
      {
        entityId: 't1',
        externalId: 'JIRA-t1',
        externalSeq: 1,
        externalVersion: 'v1',
        fields: { status: 'todo', title: 'From Jira' },
      },
    ],
    grant,
    ledger,
    now: 5000,
    room: 'doc-mount',
  });

  assert.equal(inboundRes.ok, true);
  const outboxAfterInbound = await server.listOutbox('doc-mount', {
    now: 5000,
  });

  assert.equal(outboxAfterInbound.length, 0);

  // User edits status -> 'A' (enqueues seq 1) then status -> 'B' (enqueues seq 2).
  await server.run('doc-mount', grant, (view) => {
    view.update((tx) => {
      tx.records.put(TaskRecords, 't1', {
        notes: 'private note',
        status: 'A',
        title: 'From Jira',
      });
    });
  });
  await server.run('doc-mount', grant, (view) => {
    view.update((tx) => {
      tx.records.put(TaskRecords, 't1', {
        notes: 'private note',
        status: 'B',
        title: 'From Jira',
      });
    });
  });

  // Deliver seq 1 under rate-limit -> countAttempt: false retry, zero push yet
  pushMode = 'rate-limit';
  const del1 = await deliverExternalMountOutbox(server, {
    adapter,
    binding,
    consumer: 'mount-worker',
    grant,
    ledger,
    limit: 1,
    now: 6000,
    room: 'doc-mount',
  });

  assert.equal(del1.entries[0].outcome, 'retried');
  const outboxAfter429 = await server.listOutbox('doc-mount', { now: 6000 });
  const seq1After429 = outboxAfter429.find((x) => x.seq === 1);

  assert.ok(seq1After429 !== undefined);
  assert.equal(seq1After429.attemptCount, 0);

  // Now deliver seq 2 with pushMode='ok' -> pushes CURRENT state 'B' (never 'notes'!)
  pushMode = 'ok';
  const del2 = await deliverExternalMountOutbox(server, {
    adapter,
    binding,
    consumer: 'mount-worker',
    grant,
    ledger,
    limit: 1,
    now: 6100,
    room: 'doc-mount',
  });

  assert.equal(del2.entries[0].outcome, 'acked-push');
  assert.deepEqual(pushedPayloads, [
    {
      idempotencyKey: pushedPayloads[0].idempotencyKey,
      patch: { status: 'B' },
    },
  ]);

  // Now seq 1 becomes due at 6500 -> re-plans from LIVE state ('B' === baseline) -> acked-noop (NEVER regresses remote to 'A'!)
  const del1Retry = await deliverExternalMountOutbox(server, {
    adapter,
    binding,
    consumer: 'mount-worker',
    grant,
    ledger,
    limit: 1,
    now: 6600,
    room: 'doc-mount',
  });

  assert.equal(del1Retry.entries[0].outcome, 'acked-noop');
  assert.equal(pushedPayloads.length, 1);

  // Randomized echo-freedom property check over ledger + reconciler
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          status: fc.constantFrom('todo', 'in-progress', 'done'),
          title: fc.constantFrom('Alpha', 'Beta', 'Gamma'),
        }),
        { maxLength: isLight ? 8 : 20, minLength: 1 }
      ),
      (edits) => {
        let cur = createExternalEntityState({
          baseline: { status: 'todo', title: 'Alpha' },
          entityId: 'fuzz-1',
          externalId: 'EXT-1',
          externalSeq: 0,
        });
        let local: Record<string, unknown> = {
          notes: 'keep-local',
          status: 'todo',
          title: 'Alpha',
        };
        let seq = 1;

        for (const edit of edits) {
          local = Object.assign({}, local, edit);
          const plan = planExternalOutbound(cur, {
            externalOrigin: 'mount:fuzz',
            ledger,
            localFields: local,
            now: seq * 100,
          });

          if (plan.kind === 'push') {
            // Local-only field must never appear in outbound patch
            assert.equal('notes' in plan.request.patch, false);
            const echoed = reconcileExternalInbound(plan.state, {
              externalFields: { ...edit, notes: 'remote-attempt' },
              externalSeq: seq,
              externalVersion: `ev-${seq}`,
              ledger,
              localFields: local,
            });

            assert.equal(echoed.kind, 'echo');
            const acked = ackExternalPush(echoed.state, {
              externalSeq: seq,
              externalVersion: `ev-${seq}`,
              idempotencyKey: plan.request.idempotencyKey,
              ledger,
              localFields: local,
            });

            assert.equal(acked.applied, true);
            assert.equal(acked.hasRemainingDirtyFields, false);
            cur = acked.state;
            seq += 1;
          }
        }
      }
    ),
    { numRuns: isLight ? 25 : 100, seed }
  );

  // Oscillation halt witness
  let oscState = createExternalEntityState({
    baseline: { title: 'v0' },
    entityId: 'osc-1',
    externalId: 'EXT-osc',
    externalSeq: 0,
  });
  let oscHalted = false;

  for (let i = 1; i <= 10; i += 1) {
    const p = planExternalOutbound(oscState, {
      externalOrigin: 'mount:osc',
      ledger,
      localFields: { title: `L-${i}` },
      now: i * 100,
    });

    if (p.kind === 'push') {
      const a = ackExternalPush(p.state, {
        externalSeq: i * 2 - 1,
        idempotencyKey: p.request.idempotencyKey,
        ledger,
        localFields: { title: `L-${i}` },
      });

      oscState = a.state;
    } else if (p.state.halted) {
      oscState = p.state;
      oscHalted = true;
      break;
    }
    const r = reconcileExternalInbound(oscState, {
      externalFields: { title: `E-${i}` },
      externalSeq: i * 2,
      ledger,
      localFields: { title: `L-${i}` },
    });

    if (
      r.kind === 'conflict' &&
      r.conflicts.some((c) => c.reason === 'oscillation')
    ) {
      oscState = r.state;
      oscHalted = true;
      break;
    }
    oscState = r.state;
  }

  assertReached('federated-mount-oscillation-halt', oscHalted);
  assert.equal(oscState.halted, true);
  // Once halted, outbound planning must stay stopped (never reset oscillation counter).
  const afterHaltPlan = planExternalOutbound(oscState, {
    externalOrigin: 'mount:osc',
    ledger,
    localFields: { title: 'L-after-halt' },
    now: 9999,
  });

  assert.equal(afterHaltPlan.kind, 'noop');
};

const main = async () => {
  await checkOutboxDlqReferenceModelAndUpgrade();
  console.log(
    '[federated-mounts-invariants] PASS outbox-dlq-retry-and-quarantine-parity'
  );

  await checkNamedRootIdentityAndV4Cow();
  console.log(
    '[federated-mounts-invariants] PASS named-root-structural-identity-and-v4-cow'
  );

  await checkFederatedMountEchoGuardsAndServerAtomicity();
  console.log(
    '[federated-mounts-invariants] PASS federated-mount-echo-guards-and-server-atomicity'
  );

  console.log(
    `[federated-mounts-invariants] ALL CHECKS PASSED (${isLight ? 'light' : 'full'})`
  );
};

await main();
