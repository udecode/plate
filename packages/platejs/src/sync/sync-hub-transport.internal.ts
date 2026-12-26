import type {
  SyncConnectionState,
  SyncControllerApi,
  SyncRoomEvent,
  WireEnvelopeV4,
} from '.';
import {
  type ExtendedSyncTransport,
  isTransientRejection,
} from './sync-hub-presence.internal';
import { isWireEnvelopeV4 } from './wire';

export interface HubTransportBridgeOptions {
  readonly clearRemotePresence: () => void;
  readonly controllerOwnsTransport: () => boolean;
  readonly detectWipedPendingConflicts: (
    ctrl: SyncControllerApi | null
  ) => void;
  readonly emitEvent: (event: SyncRoomEvent) => void;
  readonly getConnection: () => SyncConnectionState;
  readonly getController: () => SyncControllerApi | null;
  readonly getTransport: () => ExtendedSyncTransport | undefined;
  readonly handlePermanentRejection: (
    envelope: WireEnvelopeV4,
    rec: Record<string, unknown>,
    ctrl: SyncControllerApi,
    key: string
  ) => void;
  readonly handlePresenceFrame: (raw: unknown) => boolean;
  readonly isDisposed: () => boolean;
  readonly recordPendingSnapshots: (ctrl: SyncControllerApi | null) => void;
  readonly refreshStatus: () => void;
  readonly republishLocalPresence: () => void;
  readonly setConnection: (next: SyncConnectionState) => void;
}

export interface HubTransportBridge {
  readonly attachTransportSubscriptions: () => void;
  readonly bumpFlushEpoch: () => void;
  readonly clearAwaitingHead: () => void;
  readonly detachTransportSubscriptions: () => void;
  readonly flushOutboundToTransport: () => void;
  readonly resetTransientFailures: () => void;
}

export function createHubTransportBridge(
  opts: HubTransportBridgeOptions
): HubTransportBridge {
  let flushEpoch = 0;
  let inFlightEpoch: number | null = null;
  let awaitingHeadKey: string | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveTransientFailures = 0;

  let transportEnvelopeUnsub: (() => void) | null = null;
  let transportEventUnsub: (() => void) | null = null;
  let transportPresenceUnsub: (() => void) | null = null;
  let transportStatusUnsub: (() => void) | null = null;

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const bumpFlushEpoch = () => {
    flushEpoch += 1;
    inFlightEpoch = null;
    awaitingHeadKey = null;
    clearRetryTimer();
  };

  const scheduleTransientRetry = (explicitDelayMs?: number) => {
    const conn = opts.getConnection();
    if (opts.isDisposed() || conn === 'offline' || conn === 'stopped') {
      return;
    }
    clearRetryTimer();
    const delayMs =
      explicitDelayMs !== undefined &&
      Number.isFinite(explicitDelayMs) &&
      explicitDelayMs >= 0
        ? Math.min(30_000, Math.max(1, Math.floor(explicitDelayMs)))
        : Math.min(5000, 50 * 2 ** Math.min(consecutiveTransientFailures, 6));
    consecutiveTransientFailures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      const cur = opts.getConnection();
      if (opts.isDisposed() || cur === 'offline' || cur === 'stopped') {
        return;
      }
      flushOutboundToTransport();
    }, delayMs);
  };

  const flushOutboundToTransport = () => {
    if (opts.controllerOwnsTransport()) return;
    if (
      opts.isDisposed() ||
      inFlightEpoch === flushEpoch ||
      retryTimer !== null ||
      opts.getConnection() !== 'connected'
    ) {
      return;
    }
    const transport = opts.getTransport();
    const ctrl = opts.getController();
    if (!transport || typeof transport.send !== 'function' || !ctrl) return;

    const head = ctrl.getPendingOutbound()[0];
    if (!head) {
      awaitingHeadKey = null;
      return;
    }

    const key = `${head.actorId}:${head.clientSeq}`;
    if (awaitingHeadKey === key) return;

    const originatingCtrl = ctrl;
    const sendEpoch = flushEpoch;
    inFlightEpoch = sendEpoch;

    Promise.resolve(transport.send(head))
      .then((response) => {
        if (opts.isDisposed() || sendEpoch !== flushEpoch) return;
        inFlightEpoch = null;
        const currentCtrl = opts.getController();
        if (!currentCtrl || currentCtrl !== originatingCtrl) return;
        const ackEnv = (target: WireEnvelopeV4) => {
          try {
            currentCtrl.acknowledgeServerEnvelope(target);
          } catch {
            // Ignore already-acknowledged envelope.
          }
        };
        let scheduledRetry = false;
        if (isWireEnvelopeV4(response)) {
          consecutiveTransientFailures = 0;
          ackEnv(response);
        } else if (typeof response === 'object' && response !== null) {
          const rec = response as Record<string, unknown>;
          if (
            rec.accepted === false ||
            rec.refused === true ||
            rec.kept === true
          ) {
            if (isTransientRejection(rec)) {
              const explicitRetry =
                typeof rec.retryAfterMs === 'number' &&
                Number.isFinite(rec.retryAfterMs)
                  ? rec.retryAfterMs
                  : undefined;
              opts.refreshStatus();
              scheduleTransientRetry(explicitRetry);
              scheduledRetry = true;
            } else {
              consecutiveTransientFailures = 0;
              opts.handlePermanentRejection(head, rec, currentCtrl, key);
            }
          } else if (isWireEnvelopeV4(rec.committed)) {
            consecutiveTransientFailures = 0;
            ackEnv(rec.committed);
          } else if (isWireEnvelopeV4(rec.envelope)) {
            consecutiveTransientFailures = 0;
            ackEnv(rec.envelope);
          } else if (rec.accepted === true || rec.ok === true) {
            consecutiveTransientFailures = 0;
            ackEnv({
              actorId: head.actorId,
              baseRevision: head.baseRevision,
              clientSeq: head.clientSeq,
              ...(typeof rec.revision === 'number'
                ? { revision: rec.revision }
                : {}),
              steps: [],
              timestamp: head.timestamp,
              version: 4,
            });
          }
        }
        opts.refreshStatus();
        if (!scheduledRetry) {
          const nextHead = currentCtrl.getPendingOutbound()[0];
          const nextKey = nextHead
            ? `${nextHead.actorId}:${nextHead.clientSeq}`
            : null;
          if (nextKey === key) {
            awaitingHeadKey = key;
          } else {
            awaitingHeadKey = null;
            if (nextKey !== null) {
              flushOutboundToTransport();
            }
          }
        }
      })
      .catch(() => {
        if (opts.isDisposed() || sendEpoch !== flushEpoch) return;
        inFlightEpoch = null;
        awaitingHeadKey = null;
        if (opts.getController() !== originatingCtrl) return;
        opts.refreshStatus();
        scheduleTransientRetry();
      });
  };

  const handleInboundEnvelope = (raw: unknown) => {
    if (opts.isDisposed()) return;
    if (opts.handlePresenceFrame(raw)) return;
    if (!isWireEnvelopeV4(raw)) return;
    const ctrl = opts.getController();
    if (!ctrl) return;
    try {
      const isPendingOwn = ctrl
        .getPendingOutbound()
        .some(
          (pending) =>
            pending.actorId === raw.actorId &&
            pending.clientSeq === raw.clientSeq
        );
      if (isPendingOwn) {
        ctrl.acknowledgeServerEnvelope(raw);
      } else {
        ctrl.applyRemoteEnvelope(raw);
      }
    } catch {
      // Ignore malformed/duplicate server envelopes while keeping status fresh.
    }
    opts.detectWipedPendingConflicts(ctrl);
    opts.recordPendingSnapshots(ctrl);
    const nextHead = ctrl.getPendingOutbound()[0];
    const nextKey = nextHead
      ? `${nextHead.actorId}:${nextHead.clientSeq}`
      : null;
    if (awaitingHeadKey !== null && nextKey !== awaitingHeadKey) {
      awaitingHeadKey = null;
    }
    opts.refreshStatus();
    if (nextKey !== null && nextKey !== awaitingHeadKey) {
      flushOutboundToTransport();
    }
  };

  const attachTransportSubscriptions = () => {
    const transport = opts.getTransport();
    if (!transport) return;
    if (!transportEnvelopeUnsub && typeof transport.onEnvelope === 'function') {
      transportEnvelopeUnsub = transport.onEnvelope((env) => {
        handleInboundEnvelope(env);
      });
    }
    if (
      !opts.controllerOwnsTransport() &&
      !transportEventUnsub &&
      typeof transport.onEvent === 'function'
    ) {
      transportEventUnsub = transport.onEvent((event) => {
        if (!opts.isDisposed()) opts.emitEvent(event);
      });
    }
    if (!transportPresenceUnsub && typeof transport.onPresence === 'function') {
      transportPresenceUnsub = transport.onPresence((frame) => {
        opts.handlePresenceFrame(frame);
      });
    }
    if (
      !transportStatusUnsub &&
      typeof transport.subscribeStatus === 'function'
    ) {
      transportStatusUnsub = transport.subscribeStatus(() => {
        const tStatus = transport.getStatus?.();
        if (tStatus) {
          opts.setConnection(tStatus.connection);
        }
        const conn = opts.getConnection();
        if (conn === 'offline' || conn === 'stopped') {
          opts.clearRemotePresence();
        }
        opts.refreshStatus();
        if (conn === 'connected') {
          flushOutboundToTransport();
          opts.republishLocalPresence();
        }
      });
    }
  };

  const detachTransportSubscriptions = () => {
    transportEnvelopeUnsub?.();
    transportEnvelopeUnsub = null;
    transportEventUnsub?.();
    transportEventUnsub = null;
    transportPresenceUnsub?.();
    transportPresenceUnsub = null;
    transportStatusUnsub?.();
    transportStatusUnsub = null;
  };

  return {
    attachTransportSubscriptions,
    bumpFlushEpoch,
    clearAwaitingHead: () => {
      awaitingHeadKey = null;
    },
    detachTransportSubscriptions,
    flushOutboundToTransport,
    resetTransientFailures: () => {
      consecutiveTransientFailures = 0;
    },
  };
}
