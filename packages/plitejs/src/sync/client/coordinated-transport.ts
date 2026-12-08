import { createCoordinatedMuxDial } from '../wire/multi-tab-mux';
import type {
  MultiTabCoordinator,
  MultiTabCoordinatorStatus,
  MultiTabMuxDial,
} from '../wire/multi-tab-types';
import {
  type SyncClock,
  socketTransport,
  type SyncTokenResult,
  type SyncTransport,
  systemClock,
} from '../wire/transport';

/** Options for `coordinatedSyncTransport`. */
export type CoordinatedSyncTransportOptions = Readonly<{
  clock?: SyncClock;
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

const activeLeaderKeyOf = (status: MultiTabCoordinatorStatus): string | null =>
  (status.role === 'leader' || status.role === 'follower') &&
  status.leaderId !== null &&
  status.epoch > 0
    ? `${status.epoch}:${status.leaderId}`
    : null;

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
}: CoordinatedSyncTransportOptions): SyncTransport => {
  const rawDial = createCoordinatedMuxDial({
    coordinator,
    meta: JSON.stringify({ room }),
    namespace,
    openSocket,
  });

  return {
    connect: (peer) => {
      let closed = false;
      let activeDials = 0;

      const link = socketTransport(
        (events) => {
          let dialEnded = false;
          const markEnded = () => {
            if (dialEnded) return;
            dialEnded = true;
            activeDials = Math.max(0, activeDials - 1);
          };

          activeDials += 1;

          try {
            const socket = rawDial({
              closed: (code) => {
                markEnded();
                events.closed(code);
              },
              open: events.open,
              text: events.text,
            });

            return {
              close: () => {
                markEnded();
                socket.close();
              },
              send: socket.send,
            };
          } catch (error) {
            markEnded();
            throw error;
          }
        },
        clock,
        { token }
      ).connect(peer);

      let lastLeaderKey = activeLeaderKeyOf(coordinator.status());

      const unsubStatus = coordinator.subscribeStatus((status) => {
        if (closed) return;
        const nextKey = activeLeaderKeyOf(status);

        if (nextKey === null) {
          lastLeaderKey = null;

          return;
        }
        if (nextKey === lastLeaderKey) return;
        lastLeaderKey = nextKey;
        queueMicrotask(() => {
          if (
            !closed &&
            activeDials === 0 &&
            activeLeaderKeyOf(coordinator.status()) === nextKey
          ) {
            link.wake?.();
          }
        });
      });

      return {
        ...link,
        close: () => {
          if (closed) return;
          closed = true;
          unsubStatus();
          link.close();
        },
      };
    },
  };
};
