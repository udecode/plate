import type { AnyEditor, Editor } from '../../interfaces/editor';
import type { BlindRelay, BlindRelayTransport } from '../../sync/local/relay';
import type { SyncServer } from '../../sync/server/server';
import type { SyncStorage } from '../../sync/server/storage';
import type { SyncLocks } from '../../sync/wire/locks';
import type {
  CreateMultiTabCoordinatorOptions,
  MultiTabCoordinator,
  MultiTabMuxDial,
} from '../../sync/wire/multi-tab-types';
import type { SyncTokenResult, SyncTransport } from '../../sync/wire/transport';
import type {
  WorkspaceAuthRequest,
  WorkspaceSyncServer,
} from '../../workspace/server/index';
import type { WorkspaceTransport } from '../../workspace/types';
import type { SimRng } from '../core/rng';
import type { SimClock, SimClockScope } from './clock';

/** Fault profile for TCP/WebSocket links (strictly preserves per-direction FIFO order). */
export type SocketFaultProfile = Readonly<{
  /** Probability `[0..1]` of abruptly closing a live socket (`1006`) on send. */
  disconnectRate?: number;
  /** One-way delivery latency range `[minMs, maxMs]` clamped monotonically per socket direction. */
  latencyMs?: readonly [min: number, max: number];
  /** Probability `[0..1]` of stalling a socket (blackholing subsequent frames until close/timeout). */
  stallRate?: number;
}>;

/** Fault profile for unordered datagram links (`BlindRelay`, `BroadcastChannel`). */
export type DatagramFaultProfile = Readonly<{
  /** Probability `[0..1]` of silently dropping a datagram. */
  dropRate?: number;
  /** Probability `[0..1]` of delivering a duplicate copy of a datagram. */
  duplicateRate?: number;
  /** One-way delivery latency range `[minMs, maxMs]`. */
  latencyMs?: readonly [min: number, max: number];
  /** Probability `[0..1]` of delaying a datagram past subsequent frames (reordering). */
  reorderRate?: number;
}>;

/** Options for `createSimNetwork`. */
export type CreateSimNetworkOptions = Readonly<{
  /** Default TCP/WebSocket fault profile applied to links without a link-specific override. */
  faults?: SocketFaultProfile;
  /** Seed for all deterministic network, clock, and fault RNG streams (default `1`). */
  seed?: number;
  /** Initial virtual epoch timestamp in ms. */
  startMs?: number;
}>;

/** Options for `SimNetwork.connectSyncPeer`. */
export type ConnectSimSyncPeerOptions = Readonly<{
  /** Optional live-typing coalesce window in virtual ms (default `180`, matching production). */
  coalesceMs?: number;
  /** Optional local ceiling on reassembled inbound chunked messages (bytes). */
  maxDocumentBytes?: number;
  /** Room identifier shared with the server. */
  room: string;
  /** Auth token string or async token provider. */
  token: string | (() => Promise<SyncTokenResult> | SyncTokenResult);
}>;

/** Attached `SyncServer` handle supporting generation-fenced crashes and DO hibernation. */
export type SimServerHandle<TEditor extends AnyEditor = Editor> = Readonly<{
  /**
   * Simulates a hard server crash and restart: fences old-generation storage
   * ops, kills old server timers, drops active sockets with `1006`, and creates
   * a fresh server over the same durable `storage`.
   */
  crash: () => Promise<void>;
  /**
   * Simulates Cloudflare DO hibernation and wake at a clean host-turn boundary:
   * snapshots active connections BEFORE closing the old server, recreates the
   * server over durable `storage`, restores surviving connections via saved
   * `SyncConnectionSnapshot` (handling synchronous `installing: true` closes),
   * and delivers in-flight wire frames after wake.
   */
  hibernate: () => Promise<void>;
  /** Current live `SyncServer` instance (swaps on `crash()` and `hibernate()`). */
  readonly server: SyncServer<TEditor>;
  /** Durable backing `SyncStorage` shared across crashes and hibernations. */
  readonly storage: SyncStorage;
}>;

/** Attached `WorkspaceSyncServer` handle supporting simulated crashes. */
export type SimWorkspaceServerHandle<TEditor extends AnyEditor = Editor> =
  Readonly<{
    /** Drops all connected workspace peers and recreates the server instance. */
    crash: () => Promise<void>;
    /** Current live `WorkspaceSyncServer` instance. */
    readonly server: WorkspaceSyncServer<TEditor>;
  }>;

/** Attached `BlindRelay` handle supporting simulated crashes and restarts. */
export type SimBlindRelayHandle = Readonly<{
  /** Recreates the `BlindRelay` instance over its durable backing storage. */
  crash: () => void;
  /** Current live `BlindRelay` instance. */
  readonly relay: BlindRelay;
}>;

/** Tab handle created inside a `SimTabGroupHandle`. */
export type SimTabHandle = Readonly<{
  coordinator: MultiTabCoordinator;
  /** Crashable per-tab `SyncLocks` bound to the tab group's lock domain. */
  locks: SyncLocks;
  tabId: string;
}>;

/** Multi-tab coordinator group with crashable Web Locks and faultable BroadcastChannel. */
export type SimTabGroupHandle = Readonly<{
  /**
   * Forcefully crashes a tab without graceful drain: kills its clock scope,
   * detaches its channel, and immediately releases every Web Lock held by it.
   */
  crashTab: (tabId: string) => void;
  /** Creates a tab wired to this group's virtual clock, crashable locks, and channel bus. */
  createTab: (
    tabId: string,
    options?: Omit<
      CreateMultiTabCoordinatorOptions,
      'channel' | 'clock' | 'epochCounter' | 'locks' | 'scope' | 'tabId'
    >
  ) => SimTabHandle;
  /** Closes all active tabs in the group. */
  destroy: () => Promise<void>;
  /** Isolates or reconnects a tab's BroadcastChannel without releasing its locks. */
  isolateTab: (tabId: string, isolated: boolean) => void;
  /** Returns active tabs, observed leader transitions, and peak simultaneous leaders. */
  stats: () => Readonly<{
    activeTabs: readonly string[];
    leaderChanges: number;
    maxConcurrentLeaders: number;
  }>;
}>;

/** Network telemetry returned by `SimNetwork.stats()`. */
export type SimNetworkStats = Readonly<{
  delivered: number;
  disconnects: number;
  dropped: number;
  duplicated: number;
  inFlight: number;
  muxSocketsOpened: number;
  reordered: number;
  sent: number;
}>;

/** Deterministic virtual network, fault, partition, hibernation, crash, and multi-tab fabric. */
export type SimNetwork = Readonly<{
  /** Attaches a zero-knowledge `BlindRelay` for `#7`/`#25` E2EE offline/partition simulation. */
  attachBlindRelay: (
    id: string,
    factory?: () => BlindRelay
  ) => SimBlindRelayHandle;
  /** Attaches a `SyncServer` over durable storage with generation-fenced crash and DO hibernation. */
  attachServer: <TEditor extends AnyEditor = Editor>(
    id: string,
    factory: (
      storage: SyncStorage,
      clock: SimClockScope
    ) => SyncServer<TEditor>,
    storage?: SyncStorage
  ) => SimServerHandle<TEditor>;
  /** Attaches a `WorkspaceSyncServer` with deterministic FIFO links and crash simulation. */
  attachWorkspaceServer: <TEditor extends AnyEditor = Editor>(
    id: string,
    factory: () => WorkspaceSyncServer<TEditor>
  ) => SimWorkspaceServerHandle<TEditor>;
  /** Virtual clock driving all attached servers, transports, and tab groups. */
  readonly clock: SimClock;
  /** Connects a `#7`/`#25` `localSync` peer to an attached `BlindRelay` over a datagram fault link. */
  connectBlindRelayPeer: (
    peerId: string,
    relayId: string,
    options: Readonly<{
      docId: string;
      faults?: DatagramFaultProfile;
      spaceId: string;
    }>
  ) => BlindRelayTransport;
  /** Connects a `sync()` peer to an attached `SyncServer` over a TCP FIFO fault link. */
  connectSyncPeer: (
    peerId: string,
    serverId: string,
    options: ConnectSimSyncPeerOptions
  ) => SyncTransport;
  /** Connects a `Workspace` peer to an attached `WorkspaceSyncServer` via `createWorkspaceSocketCodec`. */
  connectWorkspacePeer: (
    peerId: string,
    serverId: string,
    auth: WorkspaceAuthRequest
  ) => WorkspaceTransport;
  /** Creates a multi-tab coordinator group with crashable Web Locks and faultable BroadcastChannel. */
  createTabGroup: (
    scope: string,
    faults?: DatagramFaultProfile
  ) => SimTabGroupHandle;
  /** Tears down all active sockets, servers, scopes, and tab groups. */
  destroy: () => void;
  /** Returns a `MultiTabMuxDial` routing one multiplexed physical socket to an attached `SyncServer`. */
  dialMux: (peerId: string, serverId: string) => MultiTabMuxDial;
  /** Restores connectivity between endpoints `a` and `b` (symmetric). */
  heal: (a: string, b: string) => void;
  /** Blocks connectivity between endpoints `a` and `b` (symmetric). */
  partition: (a: string, b: string) => void;
  /** Advances virtual time and drains queued frames + async turns until network and timers settle. */
  quiesce: (
    options?: Readonly<{ maxMs?: number; maxTicks?: number }>
  ) => Promise<Readonly<{ settled: boolean; ticks: number }>>;
  /** Root deterministic RNG for this network. */
  readonly rng: SimRng;
  /** Updates default or link-scoped TCP/WebSocket fault profile. */
  setFaults: (
    profile: SocketFaultProfile,
    scope?: Readonly<{ from?: string; to?: string }>
  ) => void;
  /** Enables or clears half-open socket blackhole stalling for `peerId`. */
  stallPeer: (peerId: string, stalled: boolean) => void;
  /** Returns deterministic packet and socket telemetry. */
  stats: () => SimNetworkStats;
}>;

/** Shared internal counters mutated by network submodules. */
export type SimNetworkCounters = {
  delivered: number;
  disconnects: number;
  dropped: number;
  duplicated: number;
  inFlight: number;
  muxSocketsOpened: number;
  reordered: number;
  sent: number;
};

export const pickRange = (
  bounds: readonly [min: number, max: number] | undefined,
  rng: SimRng
): number => {
  if (!bounds) return 0;
  const min = Math.max(0, Math.floor(bounds[0]));
  const max = Math.max(min, Math.floor(bounds[1]));

  return min === max ? min : rng.int(min, max);
};
