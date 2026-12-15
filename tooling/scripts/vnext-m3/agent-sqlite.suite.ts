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
    'sqliteStorage persists versioned checkpoints and survives cold restart',
    async () => {
      const { db, storage } = makeDoRoomStorage();
      const roomName = 'tenant:t1:doc:agent-1';
      const s1 = sqliteStorage(roomName, storage);

      await s1.saveCheckpoint(roomName, {
        at: 1000,
        document: { children: [p('v1')] },
        version: 1,
      });
      await s1.saveCheckpoint(roomName, {
        at: 2000,
        document: { children: [p('v2 latest')] },
        version: 2,
      });

      // Cold restart: brand-new sqliteStorage instance over the same DO SQLite DB
      const s2 = sqliteStorage(roomName, storage);
      const cp = await s2.loadCheckpoint(roomName);
      assert(
        cp !== null &&
          cp.version === 2 &&
          cp.at === 2000 &&
          textOf(cp.document) === 'v2 latest',
        `Cold restart checkpoint mismatch: ${JSON.stringify(cp)}`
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
    'sqliteStorage appends and replays ordered WireEnvelopeV4 steps with SyncServerRoom recovery after restart',
    async () => {
      const { db, storage } = makeDoRoomStorage();
      const roomName = 'tenant:t1:doc:steps-1';
      const s1 = sqliteStorage(roomName, storage);

      const room1 = new SyncServerRoom({ children: [p('Hello')] });
      await s1.saveCheckpoint(roomName, {
        at: 100,
        document: room1.getSnapshot().value,
        version: 0,
      });

      const r1 = room1.admit({
        actorId: 'alice',
        baseRevision: 0,
        clientSeq: 1,
        steps: [
          {
            insert: ' world',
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
            offset: 11,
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

      // Cold restart: reload checkpoint + tail steps into a fresh SyncServerRoom
      const s2 = sqliteStorage(roomName, storage);
      const cp = await s2.loadCheckpoint(roomName);
      assert(cp !== null, 'Checkpoint missing after restart');
      const tail = await s2.loadStepsSince(roomName, cp.version);
      assert(
        tail.length === 2 && tail[0].revision === 1 && tail[1].revision === 2,
        'Step tail wrong'
      );

      const room2 = new SyncServerRoom(cp.document, {
        initialLog: tail,
        initialRevision: cp.version,
      });
      assert(
        room2.getRevision() === 2 &&
          textOf(room2.getSnapshot().value) === 'Hello world!',
        `Recovered room diverged: rev=${room2.getRevision()}, text="${textOf(room2.getSnapshot().value)}"`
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
];
