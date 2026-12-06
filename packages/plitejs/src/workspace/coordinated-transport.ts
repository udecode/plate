import type { EditorJsonValue } from '../interfaces/json';
import { createCoordinatedMuxDial } from '../sync/wire/multi-tab-mux';
import type {
  MultiTabCoordinator,
  MultiTabMuxDial,
} from '../sync/wire/multi-tab-types';
import { SYNC_CLOSE } from '../sync/wire/protocol';
import type {
  DocId,
  ShapeCursor,
  ShapeSpec,
  WorkspaceTransport,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from './types';

/** Auth metadata presented when opening a coordinated workspace virtual channel. */
export type CoordinatedWorkspaceAuth = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, EditorJsonValue>>;
  token?: string;
}>;

/** Options for `coordinatedWorkspaceTransport`. */
export type CoordinatedWorkspaceTransportOptions = Readonly<{
  /** Authentication payload presented for this tab's isolated `WorkspaceSyncServer` peer. */
  auth: CoordinatedWorkspaceAuth;
  /** Multi-tab coordinator (or `SharedWorker`-backed coordinator) owning the shared physical socket. */
  coordinator: MultiTabCoordinator;
  /** Optional namespace discriminator matching `mountMultiTabSocket` (default `'workspace'`). */
  namespace?: string;
  /**
   * Optional fallback physical socket dial auto-mounted on `coordinator` when not
   * already mounted (ignored when connected to a `SharedWorker` host).
   */
  openSocket?: MultiTabMuxDial;
  /** Reconnect delay in ms after a transient leader failover (default `50`). */
  reconnectDelayMs?: number;
}>;

/**
 * Creates a `WorkspaceTransport` routing this tab as an isolated
 * `WorkspaceSyncServer` peer over the host's ONE shared physical multiplexed
 * socket, automatically reconnecting and replaying active Shape subscriptions
 * and open documents across leader failovers.
 */
export const coordinatedWorkspaceTransport = (
  options: CoordinatedWorkspaceTransportOptions
): WorkspaceTransport => {
  const namespace = options.namespace ?? 'workspace';
  const reconnectDelayMs = options.reconnectDelayMs ?? 50;
  const dial = createCoordinatedMuxDial({
    coordinator: options.coordinator,
    meta: JSON.stringify(options.auth),
    namespace,
    openSocket: options.openSocket,
  });

  return Object.freeze({
    connect: (handlers) => {
      let closed = false;
      let linkOpen = false;
      let activeLink: Readonly<{
        close: () => void;
        send: (data: string) => void;
      }> | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let currentReconnectDelayMs = reconnectDelayMs;
      let grantGenOffset = 0;
      let maxSeenGrantGen = 0;
      const queuedMessages: WorkspaceWireClientMessage[] = [];
      const activeShapes = new Map<
        string,
        { cursor?: ShapeCursor; spec: ShapeSpec }
      >();
      const activeDocs = new Set<DocId>();
      const projectedDocs = new Set<DocId>();
      const reopenedDocsOnReconnect = new Set<DocId>();
      const replayedProjectedTxids = new Set<string>();
      const unackedSubmits = new Map<
        string,
        Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
      >();

      const adjustOutboundSubmit = (
        msg: Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
      ): WorkspaceWireClientMessage => {
        if (msg.grantGeneration === undefined || grantGenOffset === 0) {
          return msg;
        }

        return {
          ...msg,
          grantGeneration: Math.max(1, msg.grantGeneration - grantGenOffset),
        };
      };

      const remapInboundGrantGen = (
        msg: WorkspaceWireServerMessage
      ): WorkspaceWireServerMessage => {
        if (msg.type === 'workspace-receipt') {
          const remapped = msg.receipt.grantGeneration + grantGenOffset;

          maxSeenGrantGen = Math.max(maxSeenGrantGen, remapped);
          if (grantGenOffset === 0) return msg;

          return {
            ...msg,
            receipt: {
              ...msg.receipt,
              grantGeneration: remapped,
            },
          };
        }
        const remapped = msg.grantGeneration + grantGenOffset;

        maxSeenGrantGen = Math.max(maxSeenGrantGen, remapped);
        if (grantGenOffset === 0) return msg;

        return {
          ...msg,
          grantGeneration: remapped,
        };
      };

      const sendRaw = (message: WorkspaceWireClientMessage): void => {
        if (closed) return;
        if (!activeLink || !linkOpen) {
          queuedMessages.push(message);

          return;
        }
        activeLink.send(JSON.stringify(message));
      };

      const startChannel = (isReconnect: boolean): void => {
        if (closed || options.coordinator.status().role === 'closed') return;
        linkOpen = false;
        if (isReconnect && maxSeenGrantGen > grantGenOffset) {
          grantGenOffset = maxSeenGrantGen;
        }
        activeLink = dial({
          closed: (code) => {
            activeLink = null;
            linkOpen = false;
            if (closed) return;
            if (code === SYNC_CLOSE.unauthorized) {
              closed = true;
              handlers.onClose('unauthorized');

              return;
            }
            if (options.coordinator.status().role === 'closed') {
              closed = true;
              handlers.onClose('coordinator-closed');

              return;
            }
            if (reconnectTimer !== null) clearTimeout(reconnectTimer);
            const delayMs = currentReconnectDelayMs;

            currentReconnectDelayMs = Math.min(
              2000,
              currentReconnectDelayMs * 2
            );
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              startChannel(true);
            }, delayMs);
          },
          open: () => {
            if (closed || !activeLink) return;
            linkOpen = true;
            currentReconnectDelayMs = reconnectDelayMs;
            // Replay active shapes, then unacked submits BEFORE doc-open so any fresh doc-snapshot
            // includes our pending edits rather than overwriting optimistic local state.
            for (const [subscriptionId, entry] of activeShapes) {
              activeLink.send(
                JSON.stringify({
                  ...(entry.cursor ? { cursor: entry.cursor } : {}),
                  spec: entry.spec,
                  subscriptionId,
                  type: 'shape-subscribe',
                } satisfies WorkspaceWireClientMessage)
              );
            }
            replayedProjectedTxids.clear();
            for (const submit of unackedSubmits.values()) {
              if (closed || !activeLink) break;
              if (
                isReconnect &&
                submit.docs.some((item) => projectedDocs.has(item.docId))
              ) {
                replayedProjectedTxids.add(submit.txid);
              }
              activeLink.send(JSON.stringify(adjustOutboundSubmit(submit)));
            }
            for (const docId of activeDocs) {
              if (closed || !activeLink) break;
              if (isReconnect) {
                reopenedDocsOnReconnect.add(docId);
              }
              activeLink.send(
                JSON.stringify({
                  docId,
                  type: 'doc-open',
                } satisfies WorkspaceWireClientMessage)
              );
            }
            const pending = queuedMessages.splice(0);

            for (const msg of pending) {
              if (closed || !activeLink) break;
              activeLink.send(JSON.stringify(msg));
            }
          },
          text: (data) => {
            if (closed) return;
            let parsed: WorkspaceWireServerMessage;

            try {
              parsed = JSON.parse(data) as WorkspaceWireServerMessage;
            } catch {
              return;
            }
            if (parsed.type === 'workspace-receipt') {
              const wasProjectedReplay = replayedProjectedTxids.delete(
                parsed.receipt.txid
              );

              unackedSubmits.delete(parsed.receipt.txid);
              if (
                wasProjectedReplay &&
                parsed.receipt.status === 'refused' &&
                parsed.receipt.reason === 'stale-base'
              ) {
                // On a projected (lens) reconnect, the new peer starts at projectedVersion 1.
                // Suppress the expected stale-base refusal for the unacked pre-reconnect replay
                // so workspace.ts keeps inFlightSubmit, rebases it onto the incoming reconnect
                // doc-snapshot, and resubmits it with the same txid and fresh baseVersion.
                return;
              }
              if (
                parsed.receipt.status === 'accepted' ||
                parsed.receipt.status === 'duplicate'
              ) {
                for (const createdId of Object.values(parsed.receipt.created)) {
                  activeDocs.add(createdId);
                }
              }
            } else if (parsed.type === 'doc-snapshot') {
              if (parsed.projected) {
                projectedDocs.add(parsed.docId);
              } else {
                projectedDocs.delete(parsed.docId);
              }
            } else if (parsed.type === 'shape-data') {
              const tracked = activeShapes.get(parsed.subscriptionId);

              if (tracked) {
                tracked.cursor = {
                  handle: parsed.handle,
                  offset: parsed.offset,
                };
              }
            } else if (
              parsed.type === 'shape-control' &&
              parsed.kind === 'must-refetch'
            ) {
              const tracked = activeShapes.get(parsed.subscriptionId);

              if (tracked) {
                tracked.cursor = undefined;
              }
            }
            let outbound = remapInboundGrantGen(parsed);

            if (
              outbound.type === 'doc-snapshot' &&
              reopenedDocsOnReconnect.delete(outbound.docId)
            ) {
              // On transport reconnect, converge the already-open live editor in place
              // instead of destroying the editor instance or dropping queued submits.
              outbound = {
                ...outbound,
                replace: false,
              };
            }
            handlers.onMessage(outbound);
          },
        });
      };

      startChannel(false);

      return Object.freeze({
        close: () => {
          if (closed) return;
          closed = true;
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          queuedMessages.length = 0;
          activeShapes.clear();
          activeDocs.clear();
          projectedDocs.clear();
          reopenedDocsOnReconnect.clear();
          replayedProjectedTxids.clear();
          unackedSubmits.clear();
          const current = activeLink;

          activeLink = null;
          linkOpen = false;
          current?.close();
        },
        send: (message) => {
          if (closed) return;
          if (message.type === 'shape-subscribe') {
            activeShapes.set(message.subscriptionId, {
              cursor: message.cursor,
              spec: message.spec,
            });
            if (activeLink && linkOpen) {
              activeLink.send(JSON.stringify(message));
            }

            return;
          }
          if (message.type === 'shape-unsubscribe') {
            activeShapes.delete(message.subscriptionId);
            if (activeLink && linkOpen) {
              activeLink.send(JSON.stringify(message));
            }

            return;
          }
          if (message.type === 'doc-open') {
            activeDocs.add(message.docId);
            if (activeLink && linkOpen) {
              activeLink.send(JSON.stringify(message));
            }

            return;
          }
          if (message.type === 'doc-close') {
            activeDocs.delete(message.docId);
            projectedDocs.delete(message.docId);
            if (activeLink && linkOpen) {
              activeLink.send(JSON.stringify(message));
            }

            return;
          }
          if (message.type === 'workspace-submit') {
            for (const delId of message.deletes ?? []) {
              activeDocs.delete(delId);
            }
            unackedSubmits.set(message.txid, message);
            if (activeLink && linkOpen) {
              activeLink.send(JSON.stringify(adjustOutboundSubmit(message)));
            }

            return;
          }
          sendRaw(message);
        },
      });
    },
  });
};
