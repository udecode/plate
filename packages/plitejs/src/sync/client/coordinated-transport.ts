import { createCoordinatedMuxDial } from '../wire/multi-tab-mux';
import type {
  MultiTabCoordinator,
  MultiTabMuxDial,
} from '../wire/multi-tab-types';
import {
  type Clock,
  socketTransport,
  type SyncTokenResult,
  type SyncTransport,
  systemClock,
} from '../wire/transport';

/** Options for `coordinatedSyncTransport`. */
export type CoordinatedSyncTransportOptions = Readonly<{
  clock?: Clock;
  /** Multi-tab coordinator (or `SharedWorker`-backed coordinator) owning the shared physical socket. */
  coordinator: MultiTabCoordinator;
  /** Optional namespace discriminator matching `mountMultiTabSocket` (default `'default'`). */
  namespace?: string;
  /**
   * Optional fallback physical socket dial auto-mounted on `coordinator` when not
   * already mounted (ignored when connected to a `SharedWorker` host that mounted its own socket).
   */
  openSocket?: MultiTabMuxDial;
  /** Room name opened on this tab's isolated virtual channel. */
  room: string;
  /** Auth token or token factory carried inside this tab's own protocol v2 `hello` and `reauth` frames. */
  token: string | (() => Promise<SyncTokenResult> | SyncTokenResult);
}>;

/**
 * Creates a `SyncTransport` routing this tab as an isolated `SyncServer` peer
 * over a single shared physical multiplexed socket owned by the elected leader
 * or `SharedWorker` host.
 */
export const coordinatedSyncTransport = ({
  clock = systemClock,
  coordinator,
  namespace,
  openSocket,
  room,
  token,
}: CoordinatedSyncTransportOptions): SyncTransport =>
  socketTransport(
    createCoordinatedMuxDial({
      coordinator,
      meta: JSON.stringify({ room }),
      namespace,
      openSocket,
    }),
    clock,
    { token }
  );
