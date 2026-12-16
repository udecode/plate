import { Database } from 'bun:sqlite';

import {
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  sqliteStorage,
  type SqlValue,
} from '../../../packages/platejs/src/vnext/sync/cloudflare/index';
import { SyncServerRoom } from '../../../packages/platejs/src/vnext/sync/server/index';
import { assert, p, type SuiteCases, textOf } from './helpers';

function makeDoRoomStorage(): {
  readonly db: Database;
  readonly storage: RoomStorage;
} {
  const db = new Database(':memory:');
  const storage: RoomStorage = {
    sql: {
      exec: (query: string, ...bindings: SqlValue[]) => {
        const trimmed = query.trim().toUpperCase();
        if (trimmed.startsWith('SELECT') || trimmed.startsWith('PRAGMA')) {
          const rows = db.query(query).all(...(bindings as any[])) as Array<
            Record<string, SqlValue>
          >;
          return { toArray: () => rows };
        }
        db.query(query).run(...(bindings as any[]));
        return { toArray: () => [] };
      },
    },
    transactionSync: <T>(write: () => T): T => {
      let result!: T;
      const tx = db.transaction(() => {
        result = write();
      });
      tx();
      return result;
    },
  };
  return { db, storage };
}

export const agentSqliteRoomsTests: SuiteCases = [
  [
    'sqliteStorage persists versioned checkpoints (including chunked large payloads) and survives cold restart',
    async () => {
      const { db, storage } = makeDoRoomStorage();
      const roomName = 'tenant:t1:doc:agent-1';
      // Small maxCellBytes exercises multi-part DO SQLite chunking (< 2 MiB cell limit)
      const s1 = sqliteStorage(roomName, storage, { maxCellBytes: 1024 });

      await s1.saveCheckpoint(roomName, {
        at: 1000,
        document: { children: [p('v1')] },
        version: 1,
      });
      const largeText = 'chunked-agent-payload-'.repeat(200);
      await s1.saveCheckpoint(roomName, {
        at: 2000,
        document: { children: [p(largeText)] },
        version: 2,
      });

      const partRows = db
        .query('SELECT COUNT(*) AS cnt FROM room_checkpoint_parts')
        .all() as Array<{ cnt: number }>;
      assert(
        (partRows[0]?.cnt ?? 0) > 1,
        'Large checkpoint was not split across room_checkpoint_parts'
      );

      // Cold restart: brand-new sqliteStorage instance over the same DO SQLite DB
      const s2 = sqliteStorage(roomName, storage, { maxCellBytes: 1024 });
      const cp = await s2.loadCheckpoint(roomName);
      assert(
        cp !== null &&
          cp.version === 2 &&
          cp.at === 2000 &&
          textOf(cp.document) === largeText,
        `Cold restart chunked checkpoint mismatch: version=${cp?.version}, len=${cp ? textOf(cp.document).length : -1}`
      );
      db.close();
    },
  ],
  [
    'sqliteStorage enforces strict fail-closed room-name isolation across operations and re-opens',
    async () => {
      const { db, storage } = makeDoRoomStorage();
      const s1 = sqliteStorage('tenant:t1:doc:d1', storage);

      const checks: Array<() => Promise<unknown>> = [
        () => s1.loadCheckpoint('tenant:t2:doc:evil'),
        () =>
          s1.saveCheckpoint('tenant:t2:doc:evil', {
            at: 1,
            document: { children: [p('x')] },
            version: 1,
          }),
        () => s1.loadStepsSince('tenant:t2:doc:evil', 0),
        () => s1.entries('tenant:t2:doc:evil', 0),
        () =>
          s1.appendSteps('tenant:t2:doc:evil', [
            {
              actorId: 'a',
              baseRevision: 0,
              clientSeq: 1,
              revision: 1,
              steps: [],
              timestamp: 1,
              version: 4,
            },
          ]),
        () => s1.clearRoom('tenant:t2:doc:evil'),
      ];

      for (const op of checks) {
        let threw = false;
        try {
          await op();
        } catch {
          threw = true;
        }
        assert(threw, 'sqliteStorage failed to reject foreign room name');
      }

      // Opening the same DO SQLite DB under a different room name MUST fail closed
      let reopenThrew = false;
      try {
        sqliteStorage('tenant:t2:doc:evil', storage);
      } catch {
        reopenThrew = true;
      }
      assert(
        reopenThrew,
        'Reopening DO SQLite under foreign room name did not fail closed'
      );
      db.close();
    },
  ],
  [
    'sqliteStorage treats committed revisions as immutable (rejecting conflicts, deduplicating identical retries), supports chunked steps & entries(), and recovers SyncServerRoom',
    async () => {
      const { db, storage } = makeDoRoomStorage();
      const roomName = 'tenant:t1:doc:steps-1';
      const s1 = sqliteStorage(roomName, storage, { maxCellBytes: 1024 });

      const room1 = new SyncServerRoom({ children: [p('Hello')] });
      await s1.saveCheckpoint(roomName, {
        at: 100,
        document: room1.getSnapshot().value,
        version: 0,
      });

      const bigInsert = ` ${'world-'.repeat(250)}`;
      const r1 = room1.admit({
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: bigInsert,
            kind: 'spliceText',
            offset: 5,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 101,
        version: 4,
      });
      const r2 = room1.admit({
        actorId: 'bob',
        baseRevision: 1,
        clientSeq: 1,
        steps: [
          {
            insert: '!',
            kind: 'spliceText',
            offset: 5 + bigInsert.length,
            path: [0, 0],
            removed: '',
          },
        ],
        timestamp: 102,
        version: 4,
      });
      assert(
        r1.accepted && r1.committed && r2.accepted && r2.committed,
        'Admit failed'
      );
      await s1.appendSteps(roomName, [r1.committed, r2.committed]);

      // Identical retry at revision 1 is idempotent
      await s1.appendSteps(roomName, [r1.committed]);

      // Conflicting write at already-committed revision 1 MUST throw (no silent overwrite)
      let conflictRejected = false;
      try {
        await s1.appendSteps(roomName, [
          {
            actorId: 'mallory',
            baseRevision: 0,
            clientSeq: 99,
            revision: 1,
            steps: [],
            timestamp: 999,
            version: 4,
          },
        ]);
      } catch {
        conflictRejected = true;
      }
      assert(
        conflictRejected,
        'appendSteps silently overwrote immutable committed revision 1'
      );

      const stepParts = db
        .query('SELECT COUNT(*) AS cnt FROM room_step_parts')
        .all() as Array<{ cnt: number }>;
      assert(
        (stepParts[0]?.cnt ?? 0) > 1,
        'Large step envelope was not chunked into room_step_parts'
      );

      // Cold restart: reload checkpoint + tail steps via loadStepsSince() and verify entries() audit shape
      const s2 = sqliteStorage(roomName, storage, { maxCellBytes: 1024 });
      const cp = await s2.loadCheckpoint(roomName);
      assert(cp !== null, 'Checkpoint missing after restart');
      const tail = await s2.loadStepsSince(roomName, cp.version);
      const auditEntries = await s2.entries(roomName, cp.version, 1);
      assert(
        tail.length === 2 &&
          tail[0].revision === 1 &&
          tail[1].revision === 2 &&
          auditEntries.length === 1 &&
          auditEntries[0].version === 1 &&
          auditEntries[0].change.actorId === 'alice',
        'loadStepsSince / entries() step tail wrong'
      );

      const room2 = new SyncServerRoom(cp.document, {
        initialLog: tail,
        initialRevision: cp.version,
      });
      assert(
        room2.getRevision() === 2 &&
          textOf(room2.getSnapshot().value) === `Hello${bigInsert}!`,
        `Recovered room diverged: rev=${room2.getRevision()}`
      );
      db.close();
    },
  ],
  [
    'RoomSocket and RoomState contracts bind cleanly to a mock hibernatable Durable Object state',
    () => {
      const { db, storage } = makeDoRoomStorage();
      const sent: string[] = [];
      let attachment: unknown = null;
      const socket: RoomSocket = {
        close: () => {},
        deserializeAttachment: () => attachment,
        send: (msg) => {
          sent.push(msg);
        },
        serializeAttachment: (val) => {
          attachment = val;
        },
      };
      const sockets: RoomSocket[] = [];
      const state: RoomState = {
        acceptWebSocket: (ws) => {
          sockets.push(ws);
        },
        getWebSockets: () => sockets,
        id: { name: 'tenant:t1:doc:sock-1' },
        storage,
      };
      state.acceptWebSocket(socket);
      socket.serializeAttachment({ actor: 'alice' });
      socket.send('{"type":"pong"}');
      const store = sqliteStorage(state.id.name ?? '', state.storage);
      assert(
        store.roomName === 'tenant:t1:doc:sock-1' &&
          state.getWebSockets().length === 1 &&
          sent.length === 1 &&
          (socket.deserializeAttachment() as { actor: string }).actor ===
            'alice',
        'RoomState / RoomSocket contract check failed'
      );
      db.close();
    },
  ],
  [
    'sqliteStorage rolls back atomically without transactionSync, prunes superseded checkpoints, and rejects invalid sinceRevision',
    async () => {
      const { db, storage } = makeDoRoomStorage();
      const noTxStorage: RoomStorage = { sql: storage.sql };
      const roomName = 'tenant:t1:doc:atomic-1';
      const s = sqliteStorage(roomName, noTxStorage);

      // Partial batch failure (valid rev 1 + invalid rev 0) MUST roll back rev 1
      let failed = false;
      try {
        await s.appendSteps(roomName, [
          {
            actorId: 'a',
            baseRevision: 0,
            clientSeq: 1,
            revision: 1,
            steps: [],
            timestamp: 1,
            version: 4,
          },
          {
            actorId: 'a',
            baseRevision: 1,
            clientSeq: 2,
            revision: 0,
            steps: [],
            timestamp: 2,
            version: 4,
          },
        ]);
      } catch {
        failed = true;
      }
      assert(failed, 'Expected invalid revision 0 to throw');
      const afterRollback = await s.loadStepsSince(roomName, 0);
      assert(
        afterRollback.length === 0,
        `Non-atomic appendSteps left partial rows: ${afterRollback.length}`
      );

      // saveCheckpoint prunes superseded versions and ignores out-of-order stale v1 after v2
      await s.saveCheckpoint(roomName, {
        at: 1,
        document: { children: [p('v1')] },
        version: 1,
      });
      await s.saveCheckpoint(roomName, {
        at: 2,
        document: { children: [p('v2')] },
        version: 2,
      });
      await s.saveCheckpoint(roomName, {
        at: 3,
        document: { children: [p('stale-v1')] },
        version: 1,
      });
      const cpCount = (
        db
          .query('SELECT COUNT(*) AS cnt FROM room_checkpoints')
          .all() as Array<{ cnt: number }>
      )[0]?.cnt;
      const latestCp = await s.loadCheckpoint(roomName);
      assert(
        cpCount === 1 && latestCp?.version === 2,
        `Superseded or stale checkpoints corrupted: count=${cpCount}, latest=${latestCp?.version}`
      );

      // SAVEPOINT recovery keeps storage usable for subsequent writes after rollback
      await s.appendSteps(roomName, [
        {
          actorId: 'a',
          baseRevision: 2,
          clientSeq: 1,
          revision: 3,
          steps: [],
          timestamp: 10,
          version: 4,
        },
      ]);
      const stepsAfterRollback = await s.loadStepsSince(roomName, 2);
      assert(
        stepsAfterRollback.length === 1,
        'Storage wedged after SAVEPOINT rollback'
      );

      // Invalid maxCellBytes: NaN rejects
      let badCellRejected = false;
      try {
        sqliteStorage(roomName, noTxStorage, { maxCellBytes: Number.NaN });
      } catch {
        badCellRejected = true;
      }
      assert(badCellRejected, 'sqliteStorage accepted NaN maxCellBytes');

      // Invalid sinceRevision rejects with TypeError
      let badRevRejected = false;
      try {
        await s.loadStepsSince(roomName, Number.NaN);
      } catch {
        badRevRejected = true;
      }
      assert(badRevRejected, 'loadStepsSince accepted NaN sinceRevision');
      db.close();
    },
  ],
];
