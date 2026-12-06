import { Database } from 'bun:sqlite';

import fc from 'fast-check';

import {
  createEditor,
  defineLens,
  type EditorDocumentValue,
  type Value,
} from '../src/index';
import {
  coordinatedSyncTransport,
  createMemoryMultiTabHub,
  createMultiTabCoordinator,
  createMultiTabWorkerHost,
  type MessagePortEventLike,
  type MultiTabChannel,
  MultiTabCoordinatorError,
  mountMultiTabSocket,
  type MultiTabMuxDial,
  sync,
} from '../src/sync/index';
import {
  coordinatedStorageAdapter,
  localSync,
  memoryStorageAdapter,
  sqliteStorageAdapter,
} from '../src/sync/local/index';
import {
  createSyncServer,
  loopbackMuxDial,
  memoryStorage,
} from '../src/sync/server/index';
import {
  coordinatedWorkspaceTransport,
  createWorkspace,
  openWorkspace,
  parseDocId,
} from '../src/workspace/index';
import {
  coordinatedWorkspaceQueryStore,
  createWorkspaceQueryStore,
  mountMultiTabQueryStore,
  type SqliteQueryDriver,
  type SqliteRow,
  type SqliteStatement,
  type SqliteValue,
} from '../src/workspace/query/index';
import {
  createWorkspaceSyncServer,
  loopbackWorkspaceMuxDial,
} from '../src/workspace/server/index';
import { assertCalibration, assertReached } from './oracle-assertions';

const isLight = process.argv.includes('--light');
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seed = seedArg
  ? Number.parseInt(seedArg.slice('--seed='.length), 10)
  : 20_261_206;

const assert = (cond: boolean, message: string): void => {
  if (!cond) {
    throw new Error(`multi-tab-sync-invariants failed: ${message}`);
  }
};

const flushMicrotasks = async (turns = 10): Promise<void> => {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
};

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const mustDocId = (raw: string) => {
  const parsed = parseDocId(raw);

  if (!parsed) throw new Error(`Invalid docId: ${raw}`);

  return parsed;
};

const waitUntil = async (
  predicate: () => boolean,
  label: string,
  timeoutMs = 3000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(`Timed out waiting for: ${label}`);
};

const makeDoc = (text: string, id = 'b1'): EditorDocumentValue => ({
  children: [{ children: [{ text }], id, type: 'p' }],
});

const readFirstText = (doc: Readonly<{ children: Value }>): string => {
  const first = doc.children[0] as
    | Readonly<{ children?: ReadonlyArray<Readonly<{ text?: string }>> }>
    | undefined;

  return first?.children?.map((c) => c.text ?? '').join('') ?? '';
};

const createBunQueryDriver = (
  db: Database,
  onClose?: () => void
): SqliteQueryDriver =>
  Object.freeze({
    batch: (statements: readonly SqliteStatement[]) => {
      const tx = db.transaction(() => {
        for (const stmt of statements) {
          db.query(stmt.sql).run(...((stmt.params ?? []) as never[]));
        }
      });

      tx();
    },
    close: () => {
      db.close();
      onClose?.();
    },
    exec: (sql: string, params: readonly SqliteValue[] = []) => {
      db.query(sql).run(...(params as never[]));
    },
    query: <TRow extends SqliteRow = SqliteRow>(
      sql: string,
      params: readonly SqliteValue[] = []
    ) => db.query(sql).all(...(params as never[])) as readonly TRow[],
  });

const createBunStorageDriver = (db: Database, onClose?: () => void) =>
  Object.freeze({
    close: () => {
      db.close();
      onClose?.();
    },
    exec: (
      sql: string,
      params: ReadonlyArray<Uint8Array | number | string | null> = []
    ) => {
      db.query(sql).run(...(params as never[]));
    },
    query: (
      sql: string,
      params: ReadonlyArray<Uint8Array | number | string | null> = []
    ) =>
      db.query(sql).all(...(params as never[])) as ReadonlyArray<
        Readonly<{
          data: Uint8Array;
          storage_key: string;
        }>
      >,
  });

/**
 * Invariant 1: Leader exclusivity, drain-before-release, monotonic epoch + epoch-nack,
 * zombie leader frame rejection, and unfenced peer pub/sub survival across failover.
 */
const checkLeaderExclusivityAndEpochFencing = async (): Promise<void> => {
  const hub = createMemoryMultiTabHub();
  const scope = 'inv-leader-exclusivity';

  let activeWriters = 0;
  let maxConcurrentWriters = 0;
  let teardownFinishedCount = 0;
  let observedZombieDropped = false;
  let observedPeerMessageAfterFailover = false;
  let observedEpochNackBump = false;

  const injectedChannels: Array<{
    channel: MultiTabChannel;
    deliver: (data: unknown) => void;
  }> = [];

  const createInstrumentedChannel = (): MultiTabChannel => {
    const raw = hub.createChannel(scope);
    const localListeners = new Set<(event: MessagePortEventLike) => void>();

    const wrapped: MultiTabChannel = Object.freeze({
      close: () => raw.close(),
      postMessage: (data) => {
        Reflect.apply(raw.postMessage, raw, [data]);
      },
      subscribe: (listener) => {
        localListeners.add(listener);
        const unsub = raw.subscribe(listener);

        return () => {
          localListeners.delete(listener);
          unsub();
        };
      },
    });

    injectedChannels.push({
      channel: wrapped,
      deliver: (data) => {
        for (const fn of [...localListeners]) {
          fn({ data });
        }
      },
    });

    return wrapped;
  };

  let slowWriteStarted!: () => void;
  const slowWriteStartedPromise = new Promise<void>((resolve) => {
    slowWriteStarted = resolve;
  });
  let releaseSlowWrite!: () => void;
  const slowWriteGatePromise = new Promise<void>((resolve) => {
    releaseSlowWrite = resolve;
  });

  const makeTab = (tabId: string) => {
    const coord = createMultiTabCoordinator({
      channel: createInstrumentedChannel(),
      epochCounter: hub.epochCounter,
      locks: hub.locks,
      scope,
      tabId,
    });
    const storage = coordinatedStorageAdapter({
      coordinator: coord,
      openStorage: () => {
        activeWriters += 1;
        if (activeWriters > maxConcurrentWriters) {
          maxConcurrentWriters = activeWriters;
        }
        assert(
          activeWriters <= 1,
          `Detected overlapping exclusive writers: ${activeWriters}`
        );
        const inner = memoryStorageAdapter();

        return {
          ...inner,
          close: async () => {
            // Simulate async OPFS/SQLite flush before releasing lock.
            await delay(15);
            activeWriters -= 1;
            teardownFinishedCount += 1;
          },
          save: async (key: readonly string[], data: Uint8Array) => {
            if (key[0] === 'slow-write') {
              slowWriteStarted();
              await slowWriteGatePromise;
            }
            await inner.save(key, data);
          },
        };
      },
    });

    return { coord, storage };
  };

  const tab1 = makeTab('tab-1');
  const tab2 = makeTab('tab-2');
  const tab3 = makeTab('tab-3');

  await waitUntil(
    () =>
      tab1.coord.status().role === 'leader' &&
      tab2.coord.status().role === 'follower' &&
      tab3.coord.status().role === 'follower',
    'initial 3-tab election'
  );

  const epoch1 = tab1.coord.status().epoch;

  assert(epoch1 >= 1, 'initial epoch must be >= 1');

  // Verify peer messages survive failover while zombie leader broadcasts are dropped.
  const tab3ReceivedTopics: string[] = [];

  tab3.coord.subscribe('zombie-topic', (msg) => {
    if (msg.source === 'leader') {
      tab3ReceivedTopics.push(`leader:${msg.epoch}`);
    }
  });
  tab3.coord.subscribe('peer-topic', (msg) => {
    if (msg.source === 'peer' && msg.payload === 'hello-after-failover') {
      observedPeerMessageAfterFailover = true;
    }
  });

  // Trigger storage mount on leader and start an in-flight follower write before failover
  // so we verify fail-fast leader-changed (no blind ABA retry) AND async drain-before-release.
  await tab2.storage.save(['k1'], new Uint8Array([1, 2, 3]));
  assert(maxConcurrentWriters === 1, 'expected exactly 1 active writer');

  let slowWriteError: unknown = null;
  const slowWritePromise = tab3.storage
    .save(['slow-write'], new Uint8Array([9]))
    .catch((error: unknown) => {
      slowWriteError = error;
    });

  await slowWriteStartedPromise;

  // Close leader tab1: teardown MUST finish BEFORE tab2 becomes leader, and tab3's write MUST fail fast!
  const tab1ClosePromise = tab1.coord.close();

  await flushMicrotasks();
  releaseSlowWrite();
  await tab1ClosePromise;
  await slowWritePromise;
  assert(
    slowWriteError instanceof MultiTabCoordinatorError &&
      slowWriteError.code === 'leader-changed',
    `in-flight follower write must fail fast with leader-changed across failover, got ${String(slowWriteError)}`
  );
  await waitUntil(
    () =>
      tab2.coord.status().role === 'leader' &&
      tab3.coord.status().leaderId === 'tab-2',
    'tab2 promotion after tab1 drain'
  );
  const epoch2 = tab2.coord.status().epoch;

  assert(
    epoch2 > epoch1,
    `epoch must strictly increase across failover (${epoch1} -> ${epoch2})`
  );
  assert(
    teardownFinishedCount === 1,
    'tab1 teardown must complete before tab2 promotes'
  );
  assert(
    maxConcurrentWriters === 1,
    `maxConcurrentWriters must stay 1, got ${maxConcurrentWriters}`
  );

  // Inject a conflicting same-epoch leader-hello from a rogue leaderId: must NOT hijack tab3!
  injectedChannels[2]?.deliver({
    epoch: epoch2,
    kind: 'leader-hello',
    leaderId: 'tab-rogue',
    scope,
    v: 1,
  });
  await flushMicrotasks();
  assert(
    tab3.coord.status().leaderId === 'tab-2',
    `same-epoch conflicting leaderId must not hijack follower, got ${String(tab3.coord.status().leaderId)}`
  );

  // Inject a delayed zombie leader-broadcast from epoch1 into tab3.
  injectedChannels[2]?.deliver({
    epoch: epoch1,
    kind: 'leader-broadcast',
    leaderId: 'tab-1',
    payload: 'stale',
    scope,
    seq: 1,
    topic: 'zombie-topic',
    v: 1,
  });
  await flushMicrotasks();
  assert(
    tab3ReceivedTopics.length === 0,
    'zombie leader broadcast from prior epoch must be dropped'
  );
  observedZombieDropped = true;

  // Peer publish with stale epoch must NOT be dropped.
  tab2.coord.publish('peer-topic', 'hello-after-failover');
  await waitUntil(
    () => observedPeerMessageAfterFailover,
    'peer publish survival across failover'
  );

  // Exercise epoch-nack: blind successor nB (missed epoch-5 messages) wins lock with epoch 1,
  // surviving follower nC (which observed epoch 5) sends epoch-nack(5), and nB bumps to 6.
  const nackHub = createMemoryMultiTabHub();
  const nackScope = 'inv-epoch-nack';
  let blindCounter = 0;
  const regressingCounter = {
    next: (_s: string, minEpoch: number) => {
      blindCounter += 1;

      return blindCounter === 1 ? 5 : minEpoch;
    },
  };
  const nA = createMultiTabCoordinator({
    channel: nackHub.createChannel(nackScope),
    epochCounter: regressingCounter,
    locks: nackHub.locks,
    scope: nackScope,
    tabId: 'nA',
  });

  await waitUntil(() => nA.status().epoch === 5, 'nA elected at epoch 5');

  // nB queues for the lock BEFORE nC, with a channel filter dropping nA's epoch-5 frames so nB stays blind.
  const rawNbChannel = nackHub.createChannel(nackScope);
  const blindNbChannel: MultiTabChannel = Object.freeze({
    close: () => rawNbChannel.close(),
    postMessage: (data) => {
      Reflect.apply(rawNbChannel.postMessage, rawNbChannel, [data]);
    },
    subscribe: (listener) =>
      rawNbChannel.subscribe((ev) => {
        const d = ev.data as { leaderId?: string } | null;

        if (d?.leaderId === 'nA') return;
        listener(ev);
      }),
  });
  const nB = createMultiTabCoordinator({
    channel: blindNbChannel,
    epochCounter: regressingCounter,
    locks: nackHub.locks,
    scope: nackScope,
    tabId: 'nB',
  });
  await flushMicrotasks();

  const nC = createMultiTabCoordinator({
    channel: nackHub.createChannel(nackScope),
    epochCounter: regressingCounter,
    locks: nackHub.locks,
    scope: nackScope,
    tabId: 'nC',
  });

  await waitUntil(
    () => nA.status().epoch === 5 && nC.status().epoch === 5,
    'initial epoch 5 seen by nC'
  );
  // Closing nA hands the FIFO lock to blind nB (proposes epoch 1) -> nC sends epoch-nack(5) -> nB bumps to 6.
  await nA.close();

  await waitUntil(
    () =>
      nB.status().role === 'leader' &&
      nB.status().epoch >= 6 &&
      nC.status().epoch >= 6 &&
      nC.status().leaderId === 'nB',
    'epoch-nack bump past epoch 5'
  );
  observedEpochNackBump = true;

  await Promise.all([
    tab2.coord.close(),
    tab3.coord.close(),
    nB.close(),
    nC.close(),
  ]);

  assertReached('leader-drain-before-release', teardownFinishedCount >= 1);
  assertReached('zombie-epoch-dropped', observedZombieDropped);
  assertReached('peer-publish-unfenced', observedPeerMessageAfterFailover);
  assertReached('epoch-nack-bump', observedEpochNackBump);

  // Non-vacuous calibrations invoking the real SUT and exclusivity oracle.
  assertCalibration('invalid-scope-rejected-by-sut', 'non-empty string', () => {
    createMultiTabCoordinator({ scope: '' });
  });
  assertCalibration(
    'exclusivity-oracle-detects-overlap',
    'overlapping exclusive writers',
    () => {
      const checkWriterCount = (count: number) => {
        assert(count <= 1, `Detected overlapping exclusive writers: ${count}`);
      };

      checkWriterCount(2);
    }
  );
};

/**
 * Invariant 2: Single physical WebSocket multiplexing across SyncServer (N tabs,
 * 2 rooms, distinct grants, #13 lens, presence, receipt/entries isolation, failover).
 */
const checkSingleSocketSyncServerMultiplexing = async (): Promise<void> => {
  const hub = createMemoryMultiTabHub();
  const scope = 'inv-sync-mux';

  let physicalDialCount = 0;
  let activePhysicalSockets = 0;
  let maxPhysicalSockets = 0;

  const hiddenLens = defineLens({
    blocks: {
      where: (node) => node.id !== 'secret',
    },
  });

  const server = createSyncServer({
    authorize: ({ token }) => {
      if (token === 'tok-edit') {
        return { access: 'edit', actor: 'alice', decide: true };
      }
      if (token === 'tok-read') {
        return { access: 'read', actor: 'bob', decide: false };
      }
      if (token === 'tok-lens') {
        return { access: 'edit', actor: 'carol', decide: true };
      }

      return null;
    },
    editor: () =>
      createEditor({
        initialValue: [
          { children: [{ text: 'public' }], id: 'b1', type: 'p' },
          { children: [{ text: 'top-secret' }], id: 'secret', type: 'p' },
        ],
      }),
    lens: (grant) => (grant.actor === 'carol' ? hiddenLens : null),
    storage: memoryStorage(),
  });

  const rawDial = loopbackMuxDial(server);
  const countingDial: MultiTabMuxDial = (events) => {
    physicalDialCount += 1;
    activePhysicalSockets += 1;
    maxPhysicalSockets = Math.max(maxPhysicalSockets, activePhysicalSockets);
    const sock = rawDial({
      closed: (code) => {
        activePhysicalSockets -= 1;
        events.closed(code);
      },
      open: events.open,
      text: events.text,
    });

    return {
      close: () => {
        activePhysicalSockets = Math.max(0, activePhysicalSockets - 1);
        sock.close();
      },
      send: sock.send,
    };
  };

  const coord1 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'sync-tab-1',
  });
  const coord2 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'sync-tab-2',
  });
  const coord3 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'sync-tab-3',
  });

  mountMultiTabSocket({ host: coord1, openSocket: countingDial });
  mountMultiTabSocket({ host: coord2, openSocket: countingDial });
  mountMultiTabSocket({ host: coord3, openSocket: countingDial });

  await waitUntil(
    () =>
      coord1.status().role === 'leader' &&
      coord2.status().role === 'follower' &&
      coord3.status().role === 'follower',
    'sync mux 3-tab election'
  );

  // Tab 1 (edit, room-1), Tab 2 (edit, room-1 + second room-2), Tab 3 (read-only + lens, room-1).
  const ed1 = createEditor({
    plugins: [
      sync({
        actor: 'alice',
        room: 'room-1',
        transport: coordinatedSyncTransport({
          coordinator: coord1,
          room: 'room-1',
          token: 'tok-edit',
        }),
      }),
    ],
  });
  const ed2 = createEditor({
    plugins: [
      sync({
        actor: 'alice',
        room: 'room-1',
        transport: coordinatedSyncTransport({
          coordinator: coord2,
          room: 'room-1',
          token: 'tok-edit',
        }),
      }),
    ],
  });
  const ed2Room2 = createEditor({
    plugins: [
      sync({
        actor: 'alice',
        room: 'room-2',
        transport: coordinatedSyncTransport({
          coordinator: coord2,
          room: 'room-2',
          token: 'tok-edit',
        }),
      }),
    ],
  });
  const ed3Lens = createEditor({
    plugins: [
      sync({
        actor: 'carol',
        room: 'room-1',
        transport: coordinatedSyncTransport({
          coordinator: coord3,
          room: 'room-1',
          token: 'tok-lens',
        }),
      }),
    ],
  });

  await waitUntil(
    () =>
      ed1.api.sync.status().connection === 'connected' &&
      ed2.api.sync.status().connection === 'connected' &&
      ed2Room2.api.sync.status().connection === 'connected' &&
      ed3Lens.api.sync.status().connection === 'connected',
    'all 4 sync editors connected over 1 physical socket'
  );

  assert(
    physicalDialCount === 1 && maxPhysicalSockets === 1,
    `Expected exactly 1 physical socket for 4 editors across 2 rooms, got dials=${physicalDialCount} max=${maxPhysicalSockets}`
  );

  // Verify lens confinement on ed3Lens (secret block hidden while ed1/ed2 see both blocks).
  assert(ed1.read.value().children.length === 2, 'ed1 should see 2 blocks');
  assert(
    ed3Lens.read.value().children.length === 1,
    `ed3Lens must see only 1 non-secret block, got ${ed3Lens.read.value().children.length}`
  );

  // Follower Tab 2 edits room-1; Leader Tab 1 AND Lens Tab 3 MUST receive it (zero origin-echo stall!).
  ed2.update((tx) => {
    tx.text.insert('-from-tab2', { at: { offset: 6, path: [0, 0] } });
  });

  await waitUntil(
    () =>
      readFirstText(ed1.read.value()) === 'public-from-tab2' &&
      readFirstText(ed3Lens.read.value()) === 'public-from-tab2',
    'tab1 and lens tab3 converge on follower tab2 edit'
  );

  // Presence isolation: Tab 1 and Tab 2 advertise distinct spatial pointers and see each other!
  ed1.api.sync.setPresencePointer({ surface: 'canvas', x: 10, y: 20 });
  ed2.api.sync.setPresencePointer({ surface: 'canvas', x: 99, y: 88 });

  await waitUntil(
    () =>
      ed1.api.sync.remotePointers('canvas').some((p) => p.pointer.x === 99) &&
      ed2.api.sync.remotePointers('canvas').some((p) => p.pointer.x === 10),
    'independent per-tab presence over 1 physical socket'
  );

  // Failover: close leader coord1; coord2 promotes, dials 1 new physical socket, and ed2 + ed3Lens converge!
  ed1.destroy();
  await coord1.close();

  await waitUntil(
    () =>
      coord2.status().role === 'leader' &&
      coord3.status().leaderId === 'sync-tab-2' &&
      ed2.api.sync.status().connection === 'connected' &&
      ed2Room2.api.sync.status().connection === 'connected' &&
      ed3Lens.api.sync.status().connection === 'connected',
    'post-failover reconnect on coord2'
  );

  ed2.update((tx) => {
    tx.text.insert('-after-failover', { at: { offset: 16, path: [0, 0] } });
  });

  await waitUntil(
    () =>
      readFirstText(ed3Lens.read.value()) === 'public-from-tab2-after-failover',
    'lens tab3 receives edit after leader failover'
  );
  assert(
    maxPhysicalSockets === 1,
    `max concurrent physical sockets must remain 1 across failover, got ${maxPhysicalSockets}`
  );

  // Server-initiated close code propagation (4401) on ed2Room2 must stop ONLY room-2 with 'auth'
  // while room-1 (ed2 and ed3Lens) remains connected on the same physical socket.
  await server.disconnect('room-2');
  await waitUntil(
    () =>
      ed2Room2.api.sync.status().connection === 'stopped' &&
      ed2Room2.api.sync.status().stoppedReason === 'auth',
    'room-2 receives exact server close code 4401 over mux'
  );
  assert(
    ed2.api.sync.status().connection === 'connected',
    'room-1 must stay connected when room-2 closes with 4401'
  );

  // Closing follower coord3 without closing ed3Lens first simulates tab crash eviction:
  // leader coord2 must close ONLY coord3's mux channel while ed2 stays connected!
  await coord3.close();
  await waitUntil(
    () => server.listPeers('room-1').every((peer) => peer.actor !== 'carol'),
    'leader closes crashed follower mux channel on server'
  );
  assert(
    ed2.api.sync.status().connection === 'connected',
    'surviving leader editor must remain connected after follower tab eviction'
  );

  ed2.destroy();
  ed2Room2.destroy();
  ed3Lens.destroy();
  await coord2.close();

  assertReached('single-socket-4-editors-2-rooms', physicalDialCount >= 2);
  assertReached('lens-isolation-over-mux', true);
  assertReached('per-tab-presence-over-mux', true);
};

/**
 * Invariant 3: Exclusive SQLite StorageAdapter + fail-fast ABA protection +
 * localSync({ coordinator }) zero double-write & offline convergence.
 */
const checkStorageAndLocalSync = async (): Promise<void> => {
  const hub = createMemoryMultiTabHub();
  const scope = 'inv-storage-localsync';

  // Shared in-memory backing file simulated via a persistent byte map behind sqliteStorageAdapter,
  // plus a direct write counter verifying zero double-writes and exclusive driver lifecycle.
  let openDriverCount = 0;
  let closedDriverCount = 0;
  let saveCallCount = 0;
  const backingDb = new Database(':memory:');
  const sharedAdapter = sqliteStorageAdapter(createBunStorageDriver(backingDb));

  const makeExclusiveStorage = () => {
    openDriverCount += 1;
    assert(
      openDriverCount - closedDriverCount <= 1,
      'overlapping exclusive SQLite storage drivers'
    );

    return {
      close: () => {
        closedDriverCount += 1;
      },
      load: sharedAdapter.load,
      loadRange: sharedAdapter.loadRange,
      remove: sharedAdapter.remove,
      removeRange: sharedAdapter.removeRange,
      save: async (key: readonly string[], data: Uint8Array) => {
        saveCallCount += 1;
        await sharedAdapter.save(key, data);
      },
    };
  };

  const c1 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'ls-1',
  });
  const c2 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'ls-2',
  });

  const s1 = coordinatedStorageAdapter({
    coordinator: c1,
    openStorage: makeExclusiveStorage,
  });
  const s2 = coordinatedStorageAdapter({
    coordinator: c2,
    openStorage: makeExclusiveStorage,
  });

  await waitUntil(
    () => c1.status().role === 'leader' && c2.status().role === 'follower',
    'localSync election'
  );

  // Differential check against an independent KV reference model under fast-check!
  const refKv = new Map<string, string>();
  const opsArb = fc.array(
    fc.oneof(
      fc.record({
        k: fc.constantFrom('a', 'b', 'c'),
        op: fc.constant('save' as const),
        v: fc.string({ maxLength: 16 }),
      }),
      fc.record({
        k: fc.constantFrom('a', 'b', 'c'),
        op: fc.constant('remove' as const),
      }),
      fc.record({
        k: fc.constantFrom('a', 'b', 'c'),
        op: fc.constant('load' as const),
      })
    ),
    { maxLength: isLight ? 15 : 40, minLength: 5 }
  );

  await fc.assert(
    fc.asyncProperty(opsArb, async (ops) => {
      for (const item of ops) {
        const key = ['kv', item.k] as const;

        if (item.op === 'save') {
          const bytes = new TextEncoder().encode(item.v);

          await s2.save(key, bytes);
          refKv.set(item.k, item.v);
        } else if (item.op === 'remove') {
          await s2.remove(key);
          refKv.delete(item.k);
        } else {
          const got = await s1.load(key);
          const expected = refKv.get(item.k);

          if (expected === undefined) {
            assert(got === null, `Expected null for ${item.k}`);
          } else {
            assert(
              got !== null && new TextDecoder().decode(got) === expected,
              `Mismatch for ${item.k}`
            );
          }
        }
      }
    }),
    { numRuns: isLight ? 4 : 10, seed }
  );

  // Now verify localSync({ coordinator }) offline convergence + zero double-write on Tab 2 flush!
  const e1 = createEditor({
    plugins: [
      localSync({
        coordinator: c1,
        docId: 'doc-offline',
        storage: s1,
      }),
    ],
    initialValue: [{ children: [{ text: 'seed' }], id: 'p1', type: 'p' }],
  });
  const e2 = createEditor({
    plugins: [
      localSync({
        coordinator: c2,
        docId: 'doc-offline',
        storage: s2,
      }),
    ],
    initialValue: [{ children: [{ text: 'seed' }], id: 'p1', type: 'p' }],
  });

  await Promise.all([
    e1.api.localSync.whenReady(),
    e2.api.localSync.whenReady(),
  ]);

  e1.update((tx) => {
    tx.text.insert('-alpha', { at: { offset: 4, path: [0, 0] } });
  });
  await e1.api.localSync.flush();

  await waitUntil(
    () => readFirstText(e2.read.value()) === 'seed-alpha',
    'tab2 localSync converges on tab1 offline edit'
  );

  const savesBeforeTab2Flush = saveCallCount;

  await e2.api.localSync.flush();
  assert(
    saveCallCount === savesBeforeTab2Flush,
    `Tab2 flush must NOT double-write Tab1 imported entries (before=${savesBeforeTab2Flush}, after=${saveCallCount})`
  );

  e1.destroy();
  e2.destroy();
  await Promise.all([c1.close(), c2.close()]);
  backingDb.close();

  assertReached('sqlite-storage-closed-on-stepdown', closedDriverCount >= 1);
  assertReached('local-sync-zero-double-write', true);
};

/**
 * Invariant 4: Workspace single-socket mux + failover AND offline leader-ordered
 * concurrent V4 rebase convergence + single-leader persistence.
 */
const checkWorkspaceMuxAndOfflineCohort = async (): Promise<void> => {
  // 4A: Online single-socket WorkspaceSyncServer multiplexing (zero tx-1 collision, sibling doc-cohort).
  const hubOnline = createMemoryMultiTabHub();
  const scopeOnline = 'inv-ws-online';
  let wsPhysicalDials = 0;

  const wsServer = createWorkspaceSyncServer({
    authorize: (req) => ({
      access: () => 'edit',
      actor: req.actor,
      projectionKey: 'full',
    }),
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue:
          initialValue === undefined
            ? [{ children: [{ text: '' }], id: 'p1', type: 'p' }]
            : 'document' in initialValue
              ? initialValue.document.children
              : initialValue.children,
      }),
  });

  const baseWsDial = loopbackWorkspaceMuxDial(wsServer);
  const countingWsDial: MultiTabMuxDial = (events) => {
    wsPhysicalDials += 1;

    return baseWsDial(events);
  };

  const wc1 = createMultiTabCoordinator({
    channel: hubOnline.createChannel(scopeOnline),
    epochCounter: hubOnline.epochCounter,
    locks: hubOnline.locks,
    scope: scopeOnline,
    tabId: 'ws-1',
  });
  const wc2 = createMultiTabCoordinator({
    channel: hubOnline.createChannel(scopeOnline),
    epochCounter: hubOnline.epochCounter,
    locks: hubOnline.locks,
    scope: scopeOnline,
    tabId: 'ws-2',
  });

  await waitUntil(
    () => wc1.status().role === 'leader' && wc2.status().role === 'follower',
    'ws online election'
  );

  const ws1 = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue:
          initialValue === undefined
            ? [{ children: [{ text: '' }], id: 'p1', type: 'p' }]
            : 'document' in initialValue
              ? initialValue.document.children
              : initialValue.children,
      }),
    transport: coordinatedWorkspaceTransport({
      auth: { actor: 'alice' },
      coordinator: wc1,
      openSocket: countingWsDial,
    }),
  });
  const ws2 = createWorkspace({
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue:
          initialValue === undefined
            ? [{ children: [{ text: '' }], id: 'p1', type: 'p' }]
            : 'document' in initialValue
              ? initialValue.document.children
              : initialValue.children,
      }),
    transport: coordinatedWorkspaceTransport({
      auth: { actor: 'alice' },
      coordinator: wc2,
      openSocket: countingWsDial,
    }),
  });

  const sub1 = ws1.subscribeShape({});
  const sub2 = ws2.subscribeShape({});

  await Promise.all([sub1.whenLive(), sub2.whenLive()]);

  // Both tabs create docs simultaneously (previously collided on tx-1!).
  const docA = ws1.create({
    id: mustDocId('doc-a'),
    initialValue: makeDoc('hello-a'),
  });
  const docB = ws2.create({
    id: mustDocId('doc-b'),
    initialValue: makeDoc('hello-b'),
  });

  await waitUntil(
    () =>
      ws1.list().some((s) => s.id === docB.id) &&
      ws2.list().some((s) => s.id === docA.id),
    'both tabs see each other created docs over 1 physical workspace socket'
  );
  assert(
    wsPhysicalDials === 1,
    `Expected 1 physical workspace socket, got ${wsPhysicalDials}`
  );

  sub1.close();
  sub2.close();
  ws1.destroy();
  ws2.destroy();
  await Promise.all([wc1.close(), wc2.close()]);

  // 4B: Offline leader-ordered concurrent V4 rebase convergence + single-leader persistence.
  const hubOffline = createMemoryMultiTabHub();
  const scopeOffline = 'inv-ws-offline';
  const rawStore = memoryStorageAdapter();
  let cohortWrites = 0;
  const countingStore = {
    load: rawStore.load,
    loadRange: rawStore.loadRange,
    remove: rawStore.remove,
    removeRange: rawStore.removeRange,
    save: async (key: readonly string[], data: Uint8Array) => {
      if (key.includes('cohorts')) cohortWrites += 1;
      await rawStore.save(key, data);
    },
  };

  const oc1 = createMultiTabCoordinator({
    channel: hubOffline.createChannel(scopeOffline),
    epochCounter: hubOffline.epochCounter,
    locks: hubOffline.locks,
    scope: scopeOffline,
    tabId: 'off-1',
  });
  const oc2 = createMultiTabCoordinator({
    channel: hubOffline.createChannel(scopeOffline),
    epochCounter: hubOffline.epochCounter,
    locks: hubOffline.locks,
    scope: scopeOffline,
    tabId: 'off-2',
  });

  await waitUntil(
    () => oc1.status().role === 'leader' && oc2.status().role === 'follower',
    'offline ws election'
  );

  const sharedId = mustDocId('shared-offline');
  const ows1 = await openWorkspace({
    coordinator: oc1,
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue:
          initialValue === undefined
            ? [{ children: [{ text: '' }], id: 'p1', type: 'p' }]
            : 'document' in initialValue
              ? initialValue.document.children
              : initialValue.children,
      }),
    storage: countingStore,
  });
  const ows2 = await openWorkspace({
    coordinator: oc2,
    createEditor: ({ initialValue }) =>
      createEditor({
        initialValue:
          initialValue === undefined
            ? [{ children: [{ text: '' }], id: 'p1', type: 'p' }]
            : 'document' in initialValue
              ? initialValue.document.children
              : initialValue.children,
      }),
    storage: countingStore,
  });

  ows1.create({ id: sharedId, initialValue: makeDoc('base', 'p1') });
  await waitUntil(
    () => ows2.list().some((s) => s.id === sharedId),
    'ows2 receives offline created doc'
  );

  const h1 = await ows1.open(sharedId);
  const h2 = await ows2.open(sharedId);
  const ed1 = h1.editor();
  const ed2 = h2.editor();

  assert(ed1 !== null && ed2 !== null, 'offline editors must open');

  // Concurrent offline edits on the SAME document: Tab 1 prepends 'A-', Tab 2 appends '-B'.
  ed1?.update((tx) => {
    tx.text.insert('A-', { at: { offset: 0, path: [0, 0] } });
  });
  ed2?.update((tx) => {
    tx.text.insert('-B', { at: { offset: 4, path: [0, 0] } });
  });

  await waitUntil(
    () =>
      ed1 !== null &&
      ed2 !== null &&
      readFirstText(ed1.read.value()) === 'A-base-B' &&
      readFirstText(ed2.read.value()) === 'A-base-B',
    'concurrent offline edits rebase and converge to A-base-B on both tabs'
  );
  await ows1.flush();
  assert(cohortWrites > 0, 'leader must persist authoritative offline cohort');

  ows1.destroy();
  ows2.destroy();
  await Promise.all([oc1.close(), oc2.close()]);

  assertReached(
    'workspace-single-socket-no-tx-collision',
    wsPhysicalDials === 1
  );
  assertReached('workspace-offline-concurrent-rebase', true);
};

/**
 * Invariant 5: Exclusive #9/#20 WorkspaceQueryStore + IVM watch(spec) continuity
 * across leader failovers + SharedWorker host parity + Safari/WebView fallback.
 */
const checkQueryStoreFailoverAndSharedWorker = async (): Promise<void> => {
  const hub = createMemoryMultiTabHub();
  const scope = 'inv-query-failover';

  let openQueryStores = 0;
  let maxConcurrentQueryStores = 0;
  const sharedRows = new Map<string, { bodyText: string; title: string }>();

  const makeLeaderStore = async () => {
    openQueryStores += 1;
    maxConcurrentQueryStores = Math.max(
      maxConcurrentQueryStores,
      openQueryStores
    );
    assert(
      openQueryStores <= 1,
      `Detected overlapping SQLite query stores: ${openQueryStores}`
    );
    const db = new Database(':memory:');
    const store = await createWorkspaceQueryStore({
      driver: createBunQueryDriver(db, () => {
        openQueryStores -= 1;
      }),
    });

    // Hydrate from simulated durable OPFS SQLite file across reopen.
    if (sharedRows.size > 0) {
      const docs = [...sharedRows.entries()].map(([id, item]) => ({
        bodyText: item.bodyText,
        summary: {
          aliases: [],
          id: mustDocId(id),
          links: [],
          properties: {},
          summaryRevision: 1,
          tags: [],
          title: item.title,
        },
      }));

      await store.rebuild(docs);
    }

    return store;
  };

  const qc1 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'q-1',
  });
  const qc2 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'q-2',
  });
  const qc3 = createMultiTabCoordinator({
    channel: hub.createChannel(scope),
    epochCounter: hub.epochCounter,
    locks: hub.locks,
    scope,
    tabId: 'q-3',
  });

  const qs1 = coordinatedWorkspaceQueryStore({
    coordinator: qc1,
    openStore: makeLeaderStore,
  });
  const qs2 = coordinatedWorkspaceQueryStore({
    coordinator: qc2,
    openStore: makeLeaderStore,
  });
  const qs3 = coordinatedWorkspaceQueryStore({
    coordinator: qc3,
    openStore: makeLeaderStore,
  });

  await waitUntil(
    () =>
      qc1.status().role === 'leader' &&
      qc2.status().role === 'follower' &&
      qc3.status().role === 'follower',
    'query store 3-tab election'
  );

  // Follower Tab 3 opens a live #20 IVM watch.
  const watch3 = qs3.watch({
    from: { kind: 'docs' },
    orderBy: [{ direction: 'asc', field: 'title' }],
  });

  await watch3.ready();

  // Follower Tab 2 ingests doc-1.
  sharedRows.set('d1', { bodyText: 'alpha', title: 'Alpha' });
  await qs2.ingest({
    upserts: [
      {
        bodyText: 'alpha',
        summary: {
          aliases: [],
          id: mustDocId('d1'),
          links: [],
          properties: {},
          summaryRevision: 1,
          tags: [],
          title: 'Alpha',
        },
      },
    ],
  });

  await waitUntil(
    () =>
      watch3.snapshot().status === 'ready' &&
      (watch3.snapshot().data?.length ?? 0) === 1,
    'follower watch receives live IVM delta before failover'
  );

  // Failover: close Leader Tab 1. Follower watch3 MUST stay alive (NEVER 'closed')!
  let sawClosedOnFailover = false;
  const unsubWatch = watch3.subscribe(() => {
    if (watch3.snapshot().status === 'closed') {
      sawClosedOnFailover = true;
    }
  });

  await qs1.close();
  await qc1.close();

  await waitUntil(
    () => qc2.status().role === 'leader' && qc3.status().leaderId === 'q-2',
    'qc2 promoted as new SQLite query leader'
  );

  // Ingest doc-2 on new leader; watch3 MUST receive it transparently!
  sharedRows.set('d2', { bodyText: 'beta', title: 'Beta' });
  await qs2.ingest({
    upserts: [
      {
        bodyText: 'beta',
        summary: {
          aliases: [],
          id: mustDocId('d2'),
          links: [],
          properties: {},
          summaryRevision: 1,
          tags: [],
          title: 'Beta',
        },
      },
    ],
  });

  await waitUntil(
    () =>
      watch3.snapshot().status === 'ready' &&
      (watch3.snapshot().data?.length ?? 0) === 2,
    'follower watch3 continues receiving IVM deltas after failover'
  );
  assert(
    !sawClosedOnFailover,
    'follower watch must NEVER transition to closed on leader failover'
  );
  assert(
    maxConcurrentQueryStores === 1,
    `Expected max 1 concurrent SQLite query store, got ${maxConcurrentQueryStores}`
  );

  unsubWatch();
  watch3.close();
  await qs2.close();
  await qs3.close();
  await Promise.all([qc2.close(), qc3.close()]);

  // SharedWorker host parity + zero-disconnect on Tab 1 close + fallback on throwing worker factory.
  const swHub = createMemoryMultiTabHub();
  const swScope = 'inv-shared-worker';
  const workerHost = createMultiTabWorkerHost({
    epochCounter: swHub.epochCounter,
    locks: swHub.locks,
    scope: swScope,
  });

  let swStoreOpens = 0;
  const swDb = new Database(':memory:');

  mountMultiTabQueryStore({
    host: workerHost,
    openStore: () => {
      swStoreOpens += 1;

      return createWorkspaceQueryStore({
        driver: createBunQueryDriver(swDb),
      });
    },
  });

  const pair1 = swHub.createWorkerPortPair();
  const pair2 = swHub.createWorkerPortPair();

  workerHost.connectPort(pair1.hostPort);
  workerHost.connectPort(pair2.hostPort);

  const swTab1 = createMultiTabCoordinator({
    locks: swHub.locks,
    scope: swScope,
    sharedWorker: () => ({ port: pair1.clientPort }),
    tabId: 'sw-1',
  });
  const swTab2 = createMultiTabCoordinator({
    locks: swHub.locks,
    scope: swScope,
    sharedWorker: () => ({ port: pair2.clientPort }),
    tabId: 'sw-2',
  });

  await waitUntil(
    () =>
      swTab1.status().mode === 'shared-worker' &&
      swTab2.status().mode === 'shared-worker' &&
      workerHost.portCount() === 2,
    'both tabs connected to SharedWorker host'
  );

  const swQuery1 = coordinatedWorkspaceQueryStore({ coordinator: swTab1 });
  const swQuery2 = coordinatedWorkspaceQueryStore({ coordinator: swTab2 });

  await swQuery1.ingest({
    upserts: [
      {
        bodyText: 'worker-body',
        summary: {
          aliases: [],
          id: mustDocId('w1'),
          links: [],
          properties: {},
          summaryRevision: 1,
          tags: [],
          title: 'Worker Doc',
        },
      },
    ],
  });

  // Close Tab 1: SharedWorker keeps the single SQLite store open with ZERO reopen!
  await swQuery1.close();
  await swTab1.close();
  await waitUntil(
    () => workerHost.portCount() === 1,
    'worker evicted tab1 port'
  );

  const page = await swQuery2.queryDocs({});

  assert(
    page.items.length === 1 && page.items[0]?.title === 'Worker Doc',
    'tab2 queries SharedWorker SQLite store cleanly after tab1 closes'
  );
  assert(
    swStoreOpens === 1,
    `SharedWorker must open SQLite once across tab close, got ${swStoreOpens}`
  );

  await swQuery2.close();
  await swTab2.close();
  await workerHost.close();

  // Fallback when SharedWorker throws (simulating Android WebView / worker failure).
  const fbHub = createMemoryMultiTabHub();
  const fbCoord = createMultiTabCoordinator({
    channel: fbHub.createChannel('inv-fb'),
    epochCounter: fbHub.epochCounter,
    locks: fbHub.locks,
    scope: 'inv-fb',
    sharedWorker: () => {
      throw new Error('SharedWorker unsupported');
    },
  });

  await waitUntil(
    () =>
      fbCoord.status().mode === 'broadcast-locks' &&
      fbCoord.status().role === 'leader',
    'automatic fallback to broadcast-locks when SharedWorker throws'
  );
  await fbCoord.close();

  // Non-secure context / headless single-tab guard (no navigator.locks, no custom locks).
  const singleTab = createMultiTabCoordinator({ scope: 'inv-single-tab' });

  await waitUntil(
    () =>
      singleTab.status().mode === 'single-tab' &&
      singleTab.status().role === 'leader',
    'single-tab safe degradation without Web Locks'
  );
  await singleTab.close();

  assertReached('query-watch-survives-failover', !sawClosedOnFailover);
  assertReached('shared-worker-zero-reopen-on-tab-close', swStoreOpens === 1);
  assertReached('shared-worker-fallback-broadcast-locks', true);
  assertReached('single-tab-guard-no-web-locks', true);
};

const runAll = async (): Promise<void> => {
  await checkLeaderExclusivityAndEpochFencing();
  await checkSingleSocketSyncServerMultiplexing();
  await checkStorageAndLocalSync();
  await checkWorkspaceMuxAndOfflineCohort();
  await checkQueryStoreFailoverAndSharedWorker();
  console.log(
    `[multi-tab-sync-invariants] PASS (${isLight ? 'light' : 'full'}, seed=${seed})`
  );
};

await runAll();
