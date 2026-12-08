import type { AnyEditor, Editor } from '../../interfaces/editor';
import { createMemoryStorageWithClock } from '../../sync/server/memory-storage';
import { multiplexWebSocketHandler } from '../../sync/server/multiplex';
import type {
  SyncConnection,
  SyncConnectionSnapshot,
  SyncConnectRequest,
  SyncServer,
} from '../../sync/server/server';
import type { SyncStorage } from '../../sync/server/storage';
import type { MultiTabMuxDial } from '../../sync/wire/multi-tab-types';
import {
  bindTransportClock,
  type Dial,
  socketTransport,
  type SyncTransport,
} from '../../sync/wire/transport';
import type {
  WorkspaceAuthRequest,
  WorkspaceSyncServer,
} from '../../workspace/server/index';
import { createWorkspaceSocketCodec } from '../../workspace/socket-codec';
import type {
  WorkspaceTransport,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../../workspace/types';
import { createSimRng, type SimRng } from '../core/rng';
import { createSimClock, type SimClockScope } from './clock';
import { createSimRelaySubsystem } from './network-relay';
import { createSimTabGroup } from './network-tabs';
import {
  type ConnectSimSyncPeerOptions,
  type CreateSimNetworkOptions,
  type DatagramFaultProfile,
  pickRange,
  type SimNetwork,
  type SimNetworkCounters,
  type SimServerHandle,
  type SimTabGroupHandle,
  type SimWorkspaceServerHandle,
  type SocketFaultProfile,
} from './network-types';
import { wrapSyncStorage } from './storage';
import { flushAsyncTurns } from './turn';

export type {
  ConnectSimSyncPeerOptions,
  CreateSimNetworkOptions,
  DatagramFaultProfile,
  SimBlindRelayHandle,
  SimNetwork,
  SimNetworkStats,
  SimServerHandle,
  SimTabGroupHandle,
  SimTabHandle,
  SimWorkspaceServerHandle,
  SocketFaultProfile,
} from './network-types';

const pairKey = (a: string, b: string): string =>
  a < b ? `${a}\0${b}` : `${b}\0${a}`;

const wrapGenerationFencedStorage = (
  backing: SyncStorage,
  getGeneration: () => number,
  expectedGeneration: number,
  trackPending: <T>(promise: Promise<T>) => Promise<T>
): SyncStorage => {
  const guard = <T>(op: () => Promise<T>): Promise<T> => {
    if (getGeneration() !== expectedGeneration) {
      return Promise.reject(
        new Error('sim-network: server generation fenced after crash')
      );
    }

    return trackPending(
      op().then((value) => {
        if (getGeneration() !== expectedGeneration) {
          throw new Error(
            'sim-network: server generation fenced before storage reply'
          );
        }

        return value;
      })
    );
  };

  return wrapSyncStorage(backing, {
    read: guard,
    write: guard,
  });
};

type AttachedServerSocket = {
  blackhole: () => void;
  closeClient: (code?: number) => void;
  connection: SyncConnection;
  deliverToClient: (data: string) => void;
  host: Readonly<{
    close: (code?: number, reason?: string) => void;
    onSnapshot: (snapshot: SyncConnectionSnapshot) => void;
    send: (data: string) => void;
  }>;
  peerId: string;
  request: SyncConnectRequest;
  snapshot: SyncConnectionSnapshot | undefined;
};

type AttachedServerEntry<TEditor extends AnyEditor = AnyEditor> = {
  factory: (storage: SyncStorage, clock: SimClockScope) => SyncServer<TEditor>;
  generation: number;
  id: string;
  muxConnections: Set<Readonly<{ close: () => void }>>;
  scope: SimClockScope;
  server: SyncServer<TEditor>;
  sockets: Set<AttachedServerSocket>;
  storage: SyncStorage;
};

type AttachedWorkspaceEntry<TEditor extends AnyEditor = AnyEditor> = {
  factory: () => WorkspaceSyncServer<TEditor>;
  id: string;
  peers: Set<Readonly<{ closeAll: (reason?: string) => void }>>;
  server: WorkspaceSyncServer<TEditor>;
};

/**
 * Creates a FoundationDB-style deterministic virtual network fabric driving real
 * `SyncServer`, `SyncClient`, `WorkspaceSyncServer`, `BlindRelay`, and
 * `MultiTabCoordinator` instances over a single scoped `SimClock`.
 */
export const createSimNetwork = (
  options: CreateSimNetworkOptions = {}
): SimNetwork => {
  const rootRng = createSimRng(options.seed ?? 1);
  const clock = createSimClock({
    rng: rootRng.fork('clock'),
    startMs: options.startMs,
  });
  let defaultFaults: SocketFaultProfile = { ...options.faults };
  const linkFaults = new Map<string, SocketFaultProfile>();
  const linkRngs = new Map<string, SimRng>();
  const partitions = new Set<string>();
  const stalledPeers = new Set<string>();
  const servers = new Map<string, AttachedServerEntry>();
  const workspaceServers = new Map<string, AttachedWorkspaceEntry>();
  const allScopes = new Set<SimClockScope>();
  const tabGroups = new Set<SimTabGroupHandle>();
  let pendingOps = 0;
  const counters: SimNetworkCounters = {
    delivered: 0,
    disconnects: 0,
    dropped: 0,
    duplicated: 0,
    inFlight: 0,
    muxSocketsOpened: 0,
    reordered: 0,
    sent: 0,
  };

  const trackPending = <T>(promise: Promise<T>): Promise<T> => {
    pendingOps += 1;

    return promise.finally(() => {
      pendingOps = Math.max(0, pendingOps - 1);
    });
  };

  const rngForLink = (from: string, to: string): SimRng => {
    const key = `${from}->${to}`;
    let stream = linkRngs.get(key);

    if (!stream) {
      stream = rootRng.fork(`link:${key}`);
      linkRngs.set(key, stream);
    }

    return stream;
  };

  const faultsForLink = (from: string, to: string): SocketFaultProfile =>
    linkFaults.get(`${from}->${to}`) ??
    linkFaults.get(`${from}->*`) ??
    linkFaults.get(`*->${to}`) ??
    defaultFaults;

  const isPartitioned = (a: string, b: string): boolean =>
    partitions.has(pairKey(a, b));

  const newScope = (): SimClockScope => {
    const s = clock.scope();

    allScopes.add(s);

    return s;
  };

  const scheduleFifo = (
    linkScope: SimClockScope,
    from: string,
    to: string,
    lastDeliverAt: { value: number },
    deliver: () => void
  ): void => {
    const rng = rngForLink(from, to);
    const faults = faultsForLink(from, to);
    const delay = pickRange(faults.latencyMs, rng);
    const deliverAt = Math.max(lastDeliverAt.value, clock.now() + delay);

    lastDeliverAt.value = deliverAt;
    const waitMs = Math.max(0, deliverAt - clock.now());

    counters.sent += 1;
    counters.inFlight += 1;
    linkScope.wait(waitMs, () => {
      counters.inFlight = Math.max(0, counters.inFlight - 1);
      if (isPartitioned(from, to)) {
        counters.dropped += 1;

        return;
      }
      counters.delivered += 1;
      deliver();
    });
  };

  const attachServer = <TEditor extends AnyEditor = Editor>(
    id: string,
    factory: (
      storage: SyncStorage,
      clock: SimClockScope
    ) => SyncServer<TEditor>,
    storage?: SyncStorage
  ): SimServerHandle<TEditor> => {
    const durableStorage = storage ?? createMemoryStorageWithClock({}, clock);
    const entry: AttachedServerEntry<TEditor> = {
      factory,
      generation: 1,
      id,
      muxConnections: new Set(),
      scope: newScope(),
      server: null as unknown as SyncServer<TEditor>,
      sockets: new Set(),
      storage: durableStorage,
    };

    const buildServer = (): SyncServer<TEditor> => {
      const gen = entry.generation;
      const fenced = wrapGenerationFencedStorage(
        durableStorage,
        () => entry.generation,
        gen,
        trackPending
      );

      return factory(fenced, entry.scope);
    };

    entry.server = buildServer();
    servers.set(id, entry);

    return Object.freeze({
      crash: async () => {
        entry.generation += 1;
        entry.scope.kill();
        allScopes.delete(entry.scope);
        for (const mux of [...entry.muxConnections]) {
          mux.close();
        }
        entry.muxConnections.clear();
        for (const sock of [...entry.sockets]) {
          entry.sockets.delete(sock);
          sock.connection.close();
          counters.disconnects += 1;
          sock.closeClient(1006);
        }
        entry.scope = newScope();
        entry.server = buildServer();
        await flushAsyncTurns(() => pendingOps > 0);
      },
      hibernate: async () => {
        await flushAsyncTurns(() => pendingOps > 0);
        const saved = [...entry.sockets].map((sock) => ({
          snapshot: sock.snapshot,
          sock,
        }));

        entry.scope.kill();
        allScopes.delete(entry.scope);
        entry.scope = newScope();
        entry.server = buildServer();

        for (const { snapshot, sock } of saved) {
          const oldHost = sock.host;

          sock.connection.close();
          sock.snapshot = snapshot;
          if (!snapshot || snapshot.kind === 'closed') {
            entry.sockets.delete(sock);
            continue;
          }
          sock.connection = entry.server.connect(
            oldHost,
            sock.request,
            snapshot
          );
        }
        await flushAsyncTurns(() => pendingOps > 0);
      },
      get server() {
        return entry.server;
      },
      storage: durableStorage,
    });
  };

  const connectSyncPeer = (
    peerId: string,
    serverId: string,
    peerOptions: ConnectSimSyncPeerOptions
  ): SyncTransport => {
    const peerScope = newScope();
    const dial: Dial = (events) => {
      const entry = servers.get(serverId);

      if (!entry) {
        throw new Error(`sim-network: unknown server "${serverId}".`);
      }
      const socketScope = newScope();
      let closed = false;
      let socketStalled = false;
      const c2sLast = { value: clock.now() };
      const s2cLast = { value: clock.now() };

      const closeBoth = (code?: number) => {
        if (closed) return;
        closed = true;
        socketScope.kill();
        allScopes.delete(socketScope);
        entry.sockets.delete(attached);
        events.closed(code);
      };

      const deliverToClient = (data: string) => {
        if (closed || socketStalled || stalledPeers.has(peerId)) {
          socketStalled = true;
          counters.dropped += 1;

          return;
        }
        if (isPartitioned(serverId, peerId)) {
          socketStalled = true;
          counters.dropped += 1;

          return;
        }
        scheduleFifo(socketScope, serverId, peerId, s2cLast, () => {
          if (closed || socketStalled || stalledPeers.has(peerId)) {
            socketStalled = true;
            counters.dropped += 1;

            return;
          }
          events.text(data);
        });
      };

      const host = {
        close: (code?: number) => {
          closeBoth(code);
        },
        onSnapshot: (snapshot: SyncConnectionSnapshot) => {
          attached.snapshot = snapshot;
        },
        send: deliverToClient,
      };
      const request: SyncConnectRequest = { room: peerOptions.room };
      const attached: AttachedServerSocket = {
        blackhole: () => {
          socketStalled = true;
        },
        closeClient: closeBoth,
        connection: null as unknown as SyncConnection,
        deliverToClient,
        host,
        peerId,
        request,
        snapshot: undefined,
      };

      if (isPartitioned(peerId, serverId)) {
        counters.disconnects += 1;
        socketScope.wait(1, () => closeBoth(1006));

        return {
          close: () => closeBoth(1000),
          send: () => {
            counters.dropped += 1;
          },
        };
      }

      attached.connection = entry.server.connect(host, request);
      entry.sockets.add(attached);
      socketScope.wait(0, () => {
        if (!closed) events.open();
      });

      return {
        close: () => {
          if (closed) return;
          closed = true;
          socketScope.kill();
          allScopes.delete(socketScope);
          entry.sockets.delete(attached);
          attached.connection.close();
        },
        send: (data) => {
          if (closed) return;
          if (socketStalled || stalledPeers.has(peerId)) {
            counters.dropped += 1;

            return;
          }
          const rng = rngForLink(peerId, serverId);
          const faults = faultsForLink(peerId, serverId);

          if (
            (faults.disconnectRate ?? 0) > 0 &&
            rng.bool(faults.disconnectRate)
          ) {
            counters.disconnects += 1;
            attached.connection.close();
            closeBoth(1006);

            return;
          }
          if ((faults.stallRate ?? 0) > 0 && rng.bool(faults.stallRate)) {
            socketStalled = true;
            counters.dropped += 1;

            return;
          }
          if (isPartitioned(peerId, serverId)) {
            socketStalled = true;
            counters.dropped += 1;

            return;
          }
          scheduleFifo(socketScope, peerId, serverId, c2sLast, () => {
            if (closed || socketStalled || stalledPeers.has(peerId)) {
              socketStalled = true;
              counters.dropped += 1;

              return;
            }
            void trackPending(attached.connection.receive(data)).catch(
              () => {}
            );
          });
        },
      };
    };

    const transport = socketTransport(dial, peerScope, {
      maxDocumentBytes: peerOptions.maxDocumentBytes,
      token: peerOptions.token,
    });

    bindTransportClock(transport, peerScope, {
      coalesceMs: peerOptions.coalesceMs ?? 180,
    });

    return transport;
  };

  const dialMux =
    (peerId: string, serverId: string): MultiTabMuxDial =>
    (events) => {
      const entry = servers.get(serverId);

      if (!entry) {
        throw new Error(`sim-network: unknown server "${serverId}".`);
      }
      counters.muxSocketsOpened += 1;
      const socketScope = newScope();
      let closed = false;
      const c2sLast = { value: clock.now() };
      const s2cLast = { value: clock.now() };
      let serverSideClose: (() => void) | null = null;

      const closeClient = (code?: number) => {
        if (closed) return;
        closed = true;
        socketScope.kill();
        allScopes.delete(socketScope);
        if (muxRecord) entry.muxConnections.delete(muxRecord);
        events.closed(code);
      };

      const muxRecord = {
        close: () => {
          serverSideClose?.();
          counters.disconnects += 1;
          closeClient(1006);
        },
      };

      if (isPartitioned(peerId, serverId)) {
        counters.disconnects += 1;
        socketScope.wait(1, () => closeClient(1006));

        return {
          close: () => closeClient(1000),
          send: () => {
            counters.dropped += 1;
          },
        };
      }

      const mux = multiplexWebSocketHandler(entry.server)({
        close: (code?: number) => {
          closeClient(code);
        },
        send: (data: string) => {
          if (closed || stalledPeers.has(peerId)) {
            counters.dropped += 1;

            return;
          }
          scheduleFifo(socketScope, serverId, peerId, s2cLast, () => {
            if (!closed && !stalledPeers.has(peerId)) {
              events.text(data);
            }
          });
        },
      });

      serverSideClose = mux.close;
      entry.muxConnections.add(muxRecord);
      socketScope.wait(0, () => {
        if (!closed) events.open();
      });

      return {
        close: () => {
          if (closed) return;
          closed = true;
          socketScope.kill();
          allScopes.delete(socketScope);
          entry.muxConnections.delete(muxRecord);
          mux.close();
        },
        send: (data) => {
          if (closed || stalledPeers.has(peerId)) {
            counters.dropped += 1;

            return;
          }
          if (isPartitioned(peerId, serverId)) {
            counters.dropped += 1;

            return;
          }
          scheduleFifo(socketScope, peerId, serverId, c2sLast, () => {
            if (!closed && !stalledPeers.has(peerId)) {
              mux.receive(data);
            }
          });
        },
      };
    };

  const attachWorkspaceServer = <TEditor extends AnyEditor = Editor>(
    id: string,
    factory: () => WorkspaceSyncServer<TEditor>
  ): SimWorkspaceServerHandle<TEditor> => {
    const entry: AttachedWorkspaceEntry<TEditor> = {
      factory,
      id,
      peers: new Set(),
      server: factory(),
    };

    workspaceServers.set(id, entry);

    return Object.freeze({
      crash: async () => {
        for (const peer of [...entry.peers]) {
          peer.closeAll('server-crash');
        }
        entry.peers.clear();
        entry.server.destroy();
        entry.server = factory();
        await flushAsyncTurns(() => pendingOps > 0);
      },
      get server() {
        return entry.server;
      },
    });
  };

  const connectWorkspacePeer = (
    peerId: string,
    serverId: string,
    auth: WorkspaceAuthRequest
  ): WorkspaceTransport =>
    Object.freeze({
      connect: (handlers) => {
        const entry = workspaceServers.get(serverId);

        if (!entry) {
          throw new Error(
            `sim-network: unknown workspace server "${serverId}".`
          );
        }
        const socketScope = newScope();
        let closed = false;
        const c2sLast = { value: clock.now() };
        const s2cLast = { value: clock.now() };

        const closeAll = (reason?: string) => {
          if (closed) return;
          closed = true;
          socketScope.kill();
          allScopes.delete(socketScope);
          entry.peers.delete(peerRecord);
          clientCodec.close(reason);
          serverCodec.close(reason);
          serverConn?.close();
          handlers.onClose(reason);
        };
        const peerRecord = { closeAll };

        const clientCodec = createWorkspaceSocketCodec({
          idPrefix: `wc-${peerId}`,
          now: clock.now,
          onMessage: (raw) => {
            if (!closed) {
              handlers.onMessage(raw as WorkspaceWireServerMessage);
            }
          },
          onProtocolError: (reason) => closeAll(reason),
          sendFrame: (frame) => {
            if (closed || stalledPeers.has(peerId)) {
              counters.dropped += 1;

              return;
            }
            if (isPartitioned(peerId, serverId)) {
              counters.dropped += 1;

              return;
            }
            scheduleFifo(socketScope, peerId, serverId, c2sLast, () => {
              if (!closed && !stalledPeers.has(peerId)) {
                serverCodec.receiveFrame(frame);
              }
            });
          },
        });

        let serverConn: ReturnType<WorkspaceSyncServer['connect']> | null =
          null;

        const serverCodec = createWorkspaceSocketCodec({
          idPrefix: `ws-${serverId}`,
          now: clock.now,
          onMessage: (raw) => {
            if (!closed && serverConn) {
              serverConn.send(raw as WorkspaceWireClientMessage);
            }
          },
          onProtocolError: (reason) => closeAll(reason),
          sendFrame: (frame) => {
            if (closed || stalledPeers.has(peerId)) {
              counters.dropped += 1;

              return;
            }
            if (isPartitioned(serverId, peerId)) {
              counters.dropped += 1;

              return;
            }
            scheduleFifo(socketScope, serverId, peerId, s2cLast, () => {
              if (!closed && !stalledPeers.has(peerId)) {
                clientCodec.receiveFrame(frame);
              }
            });
          },
        });

        if (isPartitioned(peerId, serverId)) {
          counters.disconnects += 1;
          socketScope.wait(1, () => closeAll('partitioned'));

          return {
            close: () => closeAll('closed'),
            send: () => {
              counters.dropped += 1;
            },
          };
        }

        serverConn = entry.server.connect(auth, {
          onClose: (reason) => closeAll(reason),
          onMessage: (message) => {
            if (!closed) serverCodec.sendMessage(message);
          },
        });
        entry.peers.add(peerRecord);

        return {
          close: () => closeAll('closed'),
          send: (message: WorkspaceWireClientMessage) => {
            if (closed) return;
            const rng = rngForLink(peerId, serverId);
            const faults = faultsForLink(peerId, serverId);

            if (
              (faults.disconnectRate ?? 0) > 0 &&
              rng.bool(faults.disconnectRate)
            ) {
              counters.disconnects += 1;
              closeAll('disconnect-fault');

              return;
            }
            clientCodec.sendMessage(message);
          },
        };
      },
    });

  const relaySubsystem = createSimRelaySubsystem({
    counters,
    isPartitioned,
    newScope,
    rootRng,
    trackPending,
  });

  const createTabGroup = (
    scope: string,
    faults: DatagramFaultProfile = {}
  ): SimTabGroupHandle => {
    const groupHandle = createSimTabGroup(scope, faults, {
      allScopes,
      counters,
      newScope,
      rootRng,
    });

    tabGroups.add(groupHandle);

    return groupHandle;
  };

  const quiesce = async (
    quiesceOptions: Readonly<{ maxMs?: number; maxTicks?: number }> = {}
  ): Promise<Readonly<{ settled: boolean; ticks: number }>> => {
    const maxTicks = Math.max(1, Math.floor(quiesceOptions.maxTicks ?? 10_000));
    const maxMs = Math.max(0, quiesceOptions.maxMs ?? 120_000);
    const startNow = clock.now();
    let ticks = 0;

    while (ticks < maxTicks) {
      await flushAsyncTurns(() => pendingOps > 0);
      const remainingMs = Math.max(0, startNow + maxMs - clock.now());
      const drained = await clock.drain({
        maxMs: remainingMs,
        maxTicks: maxTicks - ticks,
      });

      ticks += drained;
      await flushAsyncTurns(() => pendingOps > 0);
      if (counters.inFlight === 0 && pendingOps === 0 && drained === 0) {
        return Object.freeze({ settled: true, ticks });
      }
      if (drained === 0) {
        return Object.freeze({
          settled: counters.inFlight === 0 && pendingOps === 0,
          ticks,
        });
      }
    }

    return Object.freeze({
      settled: counters.inFlight === 0 && pendingOps === 0,
      ticks,
    });
  };

  return Object.freeze({
    attachBlindRelay: relaySubsystem.attachBlindRelay,
    attachServer,
    attachWorkspaceServer,
    clock,
    connectBlindRelayPeer: relaySubsystem.connectBlindRelayPeer,
    connectSyncPeer,
    connectWorkspacePeer,
    createTabGroup,
    destroy: () => {
      for (const s of [...allScopes]) {
        s.kill();
      }
      allScopes.clear();
      for (const entry of servers.values()) {
        for (const mux of [...entry.muxConnections]) mux.close();
        for (const sock of [...entry.sockets]) sock.connection.close();
        entry.sockets.clear();
        entry.muxConnections.clear();
      }
      for (const ws of workspaceServers.values()) {
        ws.server.destroy();
      }
      servers.clear();
      workspaceServers.clear();
      relaySubsystem.clear();
      for (const group of [...tabGroups]) {
        void group.destroy();
      }
      tabGroups.clear();
    },
    dialMux,
    heal: (a, b) => {
      partitions.delete(pairKey(a, b));
    },
    partition: (a, b) => {
      partitions.add(pairKey(a, b));
      for (const entry of servers.values()) {
        for (const sock of entry.sockets) {
          if (pairKey(sock.peerId, entry.id) === pairKey(a, b)) {
            sock.blackhole();
          }
        }
      }
    },
    quiesce,
    rng: rootRng,
    setFaults: (profile, scope) => {
      if (!scope || (!scope.from && !scope.to)) {
        defaultFaults = { ...profile };

        return;
      }
      linkFaults.set(`${scope.from ?? '*'}->${scope.to ?? '*'}`, {
        ...profile,
      });
    },
    stallPeer: (peerId, stalled) => {
      if (stalled) stalledPeers.add(peerId);
      else stalledPeers.delete(peerId);
    },
    stats: () => Object.freeze({ ...counters }),
  });
};
