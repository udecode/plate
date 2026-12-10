import type { EditorJsonValue } from '../../interfaces/json';
import { createCoordinatedMuxDial } from '../../sync/wire/multi-tab-mux';
import {
  getMultiTabHostInternal,
  type MultiTabCoordinator,
  type MultiTabMuxDial,
} from '../../sync/wire/multi-tab-types';
import { SYNC_CLOSE } from '../../sync/wire/protocol';
import {
  createWorkspaceSocketCodec,
  type WorkspaceSocketCodec,
} from '../socket-codec';
import type {
  DocId,
  ShapeCursor,
  ShapeSpec,
  WorkspaceTransport,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';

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
  const coordClock = getMultiTabHostInternal(options.coordinator).clock;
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
      let activeCodec: WorkspaceSocketCodec | null = null;
      let cancelReconnectTimer: (() => void) | null = null;
      let currentReconnectDelayMs = reconnectDelayMs;
      let grantGenOffset = 0;
      let maxSeenGrantGen = 0;
      const queuedMessages: WorkspaceWireClientMessage[] = [];
      const activeShapes = new Map<
        string,
        { cursor?: ShapeCursor; spec: ShapeSpec }
      >();
      const activeDocs = new Set<DocId>();
      const activeSkeletonDocs = new Set<DocId>();
      const projectedDocs = new Set<DocId>();
      const reopenedDocsOnReconnect = new Set<DocId>();
      const replayedProjectedTxids = new Map<string, Set<DocId>>();
      const pendingSkeletonRpcs = new Map<
        string,
        Extract<WorkspaceWireClientMessage, { type: 'doc-skeleton' }>
      >();
      const pendingBlocksRpcs = new Map<
        string,
        Extract<WorkspaceWireClientMessage, { type: 'doc-blocks' }>
      >();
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
        if (!activeLink || !activeCodec || !linkOpen) {
          queuedMessages.push(message);

          return;
        }
        activeCodec.sendMessage(message);
      };

      const startChannel = (isReconnect: boolean): void => {
        if (closed || options.coordinator.status().role === 'closed') return;
        linkOpen = false;
        activeCodec?.close('reconnect');
        activeCodec = null;
        if (isReconnect && maxSeenGrantGen > grantGenOffset) {
          grantGenOffset = maxSeenGrantGen;
        }
        let channelLink: Readonly<{
          close: () => void;
          send: (data: string) => void;
        }> | null = null;
        let channelDisconnected = false;

        const handleChannelDisconnect = (
          code: number | undefined,
          closeLocalLink: boolean
        ): void => {
          if (channelDisconnected) return;
          channelDisconnected = true;
          if (activeCodec === channelCodec) {
            activeCodec = null;
          }
          channelCodec.close(closeLocalLink ? 'protocol' : 'closed');
          const linkToClose = closeLocalLink ? channelLink : null;

          if (activeLink === channelLink) {
            activeLink = null;
          }
          linkOpen = false;
          linkToClose?.close();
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
          if (cancelReconnectTimer !== null) {
            cancelReconnectTimer();
            cancelReconnectTimer = null;
          }
          const delayMs = currentReconnectDelayMs;

          currentReconnectDelayMs = Math.min(2000, currentReconnectDelayMs * 2);
          cancelReconnectTimer = coordClock.wait(delayMs, () => {
            cancelReconnectTimer = null;
            startChannel(true);
          });
        };

        const channelCodec = createWorkspaceSocketCodec({
          idPrefix: 'wc',
          now: coordClock.now,
          onMessage: (raw) => {
            if (closed || activeCodec !== channelCodec) return;
            const parsed = raw as WorkspaceWireServerMessage;

            if (parsed.type === 'workspace-receipt') {
              const pendingProjected = replayedProjectedTxids.get(
                parsed.receipt.txid
              );

              if (
                pendingProjected !== undefined &&
                parsed.receipt.status === 'refused' &&
                parsed.receipt.reason === 'stale-base'
              ) {
                if (pendingProjected.size === 0) {
                  replayedProjectedTxids.delete(parsed.receipt.txid);
                }
                // On a projected (lens) reconnect, the new peer starts at projectedVersion 1.
                // Suppress expected stale-base refusals for the unacked pre-reconnect replay
                // until every projected doc in the submit has received its reconnect snapshot.
                return;
              }
              replayedProjectedTxids.delete(parsed.receipt.txid);
              unackedSubmits.delete(parsed.receipt.txid);
              if (
                parsed.receipt.status === 'accepted' ||
                parsed.receipt.status === 'duplicate'
              ) {
                for (const createdId of Object.values(parsed.receipt.created)) {
                  activeDocs.add(createdId);
                }
              }
            } else if (parsed.type === 'doc-skeleton-data') {
              pendingSkeletonRpcs.delete(parsed.requestId);
              if (parsed.requestId.startsWith('__resub_')) {
                if (parsed.skeleton === null) {
                  activeSkeletonDocs.delete(parsed.docId);
                  handlers.onMessage(
                    remapInboundGrantGen({
                      docId: parsed.docId,
                      grantGeneration: parsed.grantGeneration,
                      type: 'doc-revoked',
                    })
                  );
                }

                return;
              }
            } else if (parsed.type === 'doc-blocks-data') {
              pendingBlocksRpcs.delete(parsed.requestId);
            } else if (
              parsed.type === 'doc-revoked' ||
              parsed.type === 'doc-unavailable'
            ) {
              activeSkeletonDocs.delete(parsed.docId);
            } else if (parsed.type === 'doc-cohort') {
              for (const op of parsed.ops) {
                if (op.op === 'revoked') {
                  activeSkeletonDocs.delete(op.docId);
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
              for (const pendingSet of replayedProjectedTxids.values()) {
                pendingSet.delete(outbound.docId);
              }
              // On transport reconnect, converge the already-open live editor in place
              // instead of destroying the editor instance or dropping queued submits.
              outbound = {
                ...outbound,
                replace: false,
              };
            }
            handlers.onMessage(outbound);
          },
          onProtocolError: () => {
            handleChannelDisconnect(undefined, true);
          },
          sendFrame: (frame) => {
            if (closed || activeCodec !== channelCodec) return;
            channelLink?.send(frame);
          },
        });

        activeCodec = channelCodec;
        channelLink = dial({
          closed: (code) => {
            handleChannelDisconnect(code, false);
          },
          open: () => {
            if (closed || !activeLink || activeCodec !== channelCodec) return;
            linkOpen = true;
            currentReconnectDelayMs = reconnectDelayMs;
            // Replay active shapes, then unacked submits BEFORE doc-open so any fresh doc-snapshot
            // includes our pending edits rather than overwriting optimistic local state.
            for (const [subscriptionId, entry] of activeShapes) {
              channelCodec.sendMessage({
                ...(entry.cursor ? { cursor: entry.cursor } : {}),
                spec: entry.spec,
                subscriptionId,
                type: 'shape-subscribe',
              } satisfies WorkspaceWireClientMessage);
            }
            replayedProjectedTxids.clear();
            for (const submit of unackedSubmits.values()) {
              if (closed || !activeLink) break;
              if (isReconnect) {
                const pendingProjected = new Set<DocId>();

                for (const item of submit.docs) {
                  if (projectedDocs.has(item.docId)) {
                    pendingProjected.add(item.docId);
                  }
                }
                if (pendingProjected.size > 0) {
                  replayedProjectedTxids.set(submit.txid, pendingProjected);
                }
              }
              channelCodec.sendMessage(adjustOutboundSubmit(submit));
            }
            for (const docId of activeDocs) {
              if (closed || !activeLink) break;
              if (isReconnect) {
                reopenedDocsOnReconnect.add(docId);
              }
              channelCodec.sendMessage({
                docId,
                type: 'doc-open',
              } satisfies WorkspaceWireClientMessage);
            }
            const pendingSkeletonDocIds = new Set<DocId>();

            for (const req of pendingSkeletonRpcs.values()) {
              if (closed || !activeLink) break;
              pendingSkeletonDocIds.add(req.docId);
              channelCodec.sendMessage(req);
            }
            for (const req of pendingBlocksRpcs.values()) {
              if (closed || !activeLink) break;
              channelCodec.sendMessage(req);
            }
            if (isReconnect) {
              for (const docId of activeSkeletonDocs) {
                if (closed || !activeLink) break;
                if (!pendingSkeletonDocIds.has(docId)) {
                  channelCodec.sendMessage({
                    docId,
                    limit: 1,
                    requestId: `__resub_${docId}`,
                    start: 0,
                    type: 'doc-skeleton',
                  } satisfies WorkspaceWireClientMessage);
                }
                handlers.onMessage({
                  docId,
                  grantGeneration: Math.max(1, maxSeenGrantGen),
                  type: 'doc-skeleton-invalidated',
                  viewRevision: '',
                });
              }
            }
            const pending = queuedMessages.splice(0);

            for (const msg of pending) {
              if (closed || !activeLink) break;
              channelCodec.sendMessage(msg);
            }
          },
          text: (data) => {
            if (closed || activeCodec !== channelCodec) return;
            channelCodec.receiveFrame(data);
          },
        });
        activeLink = channelLink;
      };

      startChannel(false);

      return Object.freeze({
        close: () => {
          if (closed) return;
          closed = true;
          if (cancelReconnectTimer !== null) {
            cancelReconnectTimer();
            cancelReconnectTimer = null;
          }
          queuedMessages.length = 0;
          activeShapes.clear();
          activeDocs.clear();
          activeSkeletonDocs.clear();
          projectedDocs.clear();
          reopenedDocsOnReconnect.clear();
          replayedProjectedTxids.clear();
          pendingSkeletonRpcs.clear();
          pendingBlocksRpcs.clear();
          unackedSubmits.clear();
          const current = activeLink;
          const currentCodec = activeCodec;

          activeLink = null;
          activeCodec = null;
          linkOpen = false;
          currentCodec?.close('closed');
          current?.close();
        },
        send: (message) => {
          if (closed) return;
          if (message.type === 'shape-subscribe') {
            activeShapes.set(message.subscriptionId, {
              cursor: message.cursor,
              spec: message.spec,
            });
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'shape-unsubscribe') {
            activeShapes.delete(message.subscriptionId);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'doc-open') {
            activeDocs.add(message.docId);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'doc-close') {
            activeDocs.delete(message.docId);
            projectedDocs.delete(message.docId);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'doc-skeleton') {
            activeSkeletonDocs.add(message.docId);
            pendingSkeletonRpcs.set(message.requestId, message);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'doc-skeleton-close') {
            activeSkeletonDocs.delete(message.docId);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'doc-blocks') {
            pendingBlocksRpcs.set(message.requestId, message);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(message);
            }

            return;
          }
          if (message.type === 'workspace-submit') {
            for (const delId of message.deletes ?? []) {
              activeDocs.delete(delId);
            }
            unackedSubmits.set(message.txid, message);
            if (activeLink && activeCodec && linkOpen) {
              activeCodec.sendMessage(adjustOutboundSubmit(message));
            }

            return;
          }
          sendRaw(message);
        },
      });
    },
  });
};
