import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';

import type { DocumentValue } from '../../../packages/platejs/src/vnext/core/index';
import {
  CloudflareSyncRoomAdapter,
  type DurableStorageLike,
} from '../../../packages/platejs/src/vnext/sync/cloudflare/index';
import type { WireEnvelopeV4 } from '../../../packages/platejs/src/vnext/sync/index';
import {
  createLocalSyncChannel,
  LocalSyncStore,
  type LocalSyncStorageAdapter,
} from '../../../packages/platejs/src/vnext/sync/local/index';
import { SyncMeshHub } from '../../../packages/platejs/src/vnext/sync/mesh/index';
import {
  type PostgresQueryExecutor,
  PostgresSyncLogStore,
} from '../../../packages/platejs/src/vnext/sync/postgres/index';
import { SyncServerRoom } from '../../../packages/platejs/src/vnext/sync/server/index';
import { makeClient, must, p, type SuiteCases, textOf } from './helpers';

function createSqlitePostgresExecutor(db: Database): {
  readonly executor: PostgresQueryExecutor;
  readonly statements: string[];
} {
  const statements: string[] = [];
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
  const executor: PostgresQueryExecutor = {
    query: (sql, params = []) => {
      statements.push(sql.trim());
      const sqliteSql = sql.replace(/\$\d+/g, '?');
      const upper = sqliteSql.trim().toUpperCase();
      if (upper.startsWith('SELECT')) {
        const rows = db.query(sqliteSql).all(...(params as never[])) as Array<
          Record<string, unknown>
        >;
        return Promise.resolve({ rows });
      }
      db.query(sqliteSql).run(...(params as never[]));
      return Promise.resolve({ rows: [] });
    },
  };
  return { executor, statements };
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
      db.query('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)').run(
        key,
        value
      );
      return Promise.resolve();
    },
  };
}

export const durableStorageTests: SuiteCases = [
  [
    'SyncServerRoom crash/hibernation recovery preserves pipelined offline queues via log reconstruction',
    () => {
      const init: DocumentValue = { children: [p('')] };
      const room1 = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });
      const bob = makeClient(init, { actorId: 'bob' });

      alice.editor.tx((tx) => tx.insertText([0, 0], 0, 'AAA'));
      alice.editor.tx((tx) => tx.insertText([0, 0], 3, 'BBB'));
      const [eA1, eA2] = alice.sync.flushOutbound();

      bob.editor.tx((tx) => tx.insertText([0, 0], 0, 'X'));
      const [eB1] = bob.sync.flushOutbound();

      assert.ok(room1.admit(eB1).accepted);
      assert.ok(room1.admit(eA1).accepted);

      const persisted = room1.getPersistedState();
      const room2 = new SyncServerRoom(persisted.value, {
        initialLog: persisted.log,
        initialRevision: persisted.revision,
      });

      const cA2 = room2.admit(eA2);
      assert.ok(
        cA2.accepted && cA2.revision === 3,
        `Restarted room failed eA2: ${cA2.reason}`
      );
      assert.equal(textOf(room2.getSnapshot().value), 'XAAABBB');
    },
  ],
  [
    'Third-eye Repro: CloudflareSyncRoomAdapter serializes reads through queue (zero phantom state on failing put) and chunks >64KiB logs across bounded KV keys',
    async () => {
      const store = new Map<string, unknown>();
      let failNextPut = false;
      let releasePut: (() => void) | null = null;

      const storage: DurableStorageLike = {
        get: <T>(key: string) =>
          Promise.resolve(store.get(key) as T | undefined),
        put: async (key: string, value: unknown) => {
          if (failNextPut && key.endsWith(':snap')) {
            await new Promise<void>((resolve) => {
              releasePut = resolve;
            });
            failNextPut = false;
            throw new Error('simulated-do-put-failure');
          }
          store.set(key, JSON.parse(JSON.stringify(value)));
        },
      };

      const init: DocumentValue = { children: [p('base')] };
      const adapter = new CloudflareSyncRoomAdapter(storage, 'room-phantom');
      const initSnap = await adapter.getSnapshot(init);
      assert.equal(textOf(initSnap.value), 'base');

      // Start an admit whose storage.put hangs and then fails
      failNextPut = true;
      const admitPromise = adapter.admit(init, {
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: '_PHANTOM',
            kind: 'spliceText',
            offset: 4,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 1,
        version: 4,
      });

      // Concurrent getSnapshot MUST wait on queue and NEVER observe rev=1 "base_PHANTOM"
      const snapPromise = adapter.getSnapshot(init);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 15);
      });
      assert.ok(releasePut !== null, 'Expected delayed put to be in-flight');
      releasePut();

      await assert.rejects(() => admitPromise, /simulated-do-put-failure/);
      const snap = await snapPromise;
      assert.equal(snap.revision, 0);
      assert.equal(textOf(snap.value), 'base');

      // Chunked log persistence: write > 64 KiB across envelopes -> splits into >= 2 log chunks
      const bigChunk = 'X'.repeat(20_000);
      for (let i = 1; i <= 4; i += 1) {
        const res = await adapter.admit(init, {
          actorId: 'alice',
          baseRevision: i - 1,
          clientSeq: i,
          steps: [
            {
              insert: bigChunk,
              kind: 'spliceText',
              offset: 0,
              path: [0, 0],
              removed: '',
            },
          ],
          timestamp: i,
          version: 4,
        });
        assert.ok(res.accepted && res.revision === i);
      }

      const logKeys = [...store.keys()].filter((k) =>
        k.startsWith('room-phantom:log:')
      );
      assert.ok(
        logKeys.length >= 2,
        `Expected chunked log keys >= 2, got ${logKeys.length}`
      );

      // Simulate DO hibernation and verify clean recovery from chunked keys
      await adapter.resetCache();
      const recovered = await adapter.getSnapshot(init);
      assert.equal(recovered.revision, 4);
      assert.equal(textOf(recovered.value).length, 4 + 4 * 20_000);
    },
  ],
  [
    'Third-eye Repro: PostgresSyncLogStore enforces monotonic saveSnapshot and transactional recoverRoom',
    async () => {
      const db = new Database(':memory:');
      const { executor, statements } = createSqlitePostgresExecutor(db);
      const pgStore = new PostgresSyncLogStore(executor);

      const init: DocumentValue = { children: [p('init')] };
      const room = new SyncServerRoom(init);
      const alice = makeClient(init, { actorId: 'alice' });

      for (let i = 1; i <= 3; i += 1) {
        alice.editor.tx((tx) => tx.insertText([0, 0], 0, String(i)));
        const env = must(alice.sync.flushOutbound().at(-1), 'env');
        const adm = room.admit(env);
        assert.ok(adm.accepted && adm.committed);
        alice.sync.acknowledgeServerEnvelope(adm.committed);
        await pgStore.append('room-1', adm.committed);
      }

      const snap3 = room.getSnapshot();
      await pgStore.saveSnapshot('room-1', snap3);

      // Stale snapshot write (revision 1) MUST NOT overwrite revision 3
      await pgStore.saveSnapshot('room-1', { revision: 1, value: init });
      const loaded = await pgStore.loadSnapshot('room-1');
      assert.equal(loaded?.revision, 3);
      assert.equal(textOf(must(loaded, 'loaded').value), '321init');

      // Append rev 4 tail after snapshot and recover transactionally
      alice.editor.tx((tx) => tx.insertText([0, 0], 0, '4'));
      const env4 = must(alice.sync.flushOutbound().at(-1), 'env4');
      const adm4 = room.admit(env4);
      assert.ok(adm4.accepted && adm4.committed);
      await pgStore.append('room-1', adm4.committed);

      const stmtBefore = statements.length;
      const recovered = await pgStore.recoverRoom('room-1', init);
      const txStmts = new Set(statements.slice(stmtBefore));
      assert.ok(txStmts.has('BEGIN') && txStmts.has('COMMIT'));
      assert.equal(recovered.getRevision(), 4);
      assert.equal(textOf(recovered.getSnapshot().value), '4321init');
      db.close();
    },
  ],
  [
    'LocalSyncStore, SyncMeshHub, and createLocalSyncChannel round-trip cleanly',
    async () => {
      const db = new Database(':memory:');
      const store = new LocalSyncStore(createSqliteLocalKv(db));
      await store.save(
        'doc-1',
        { children: [p('local')] },
        {
          actorId: 'a',
          clientSeq: 2,
          committedLog: [],
          pendingOutbound: [],
          revision: 2,
        }
      );
      const loaded = await store.load('doc-1');
      assert.equal(loaded?.syncState.revision, 2);
      assert.equal(textOf(must(loaded, 'loaded').value), 'local');
      db.close();

      const hub = new SyncMeshHub();
      const gotB: WireEnvelopeV4[] = [];
      const leaveA = hub.join({ id: 'a', receive: () => {} });
      const leaveB = hub.join({ id: 'b', receive: (e) => gotB.push(e) });
      const env: WireEnvelopeV4 = {
        actorId: 'a',
        baseRevision: 0,
        clientSeq: 1,
        steps: [],
        timestamp: 1,
        version: 4,
      };
      hub.broadcast('a', env);
      assert.equal(gotB.length, 1);
      leaveA();
      leaveB();

      const c1 = createLocalSyncChannel('ch-1');
      const c2 = createLocalSyncChannel('ch-1');
      const rx: WireEnvelopeV4[] = [];
      c2.subscribe((e) => rx.push(e));
      c1.post(env);
      assert.equal(rx.length, 1);
      c1.close();
      c2.close();
    },
  ],
];
