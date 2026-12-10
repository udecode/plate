import {
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
  type MultiTabHostInternal,
} from '../../sync/wire/multi-tab-types';
import type {
  CatchupRequest,
  CohortAuthorityInstance,
  CrossTabCohortCommitPayload,
  CrossTabCohortDeltaMessage,
} from './coordinated-cohort-authority';

const SUB_RPC_TIMEOUT_MS = 5000;

type SubAuthorityEnvelope =
  | Readonly<{
      kind: 'sub-probe';
      senderId: string;
    }>
  | Readonly<{
      epoch: number;
      kind: 'sub-ready';
      leaderId: string;
    }>
  | Readonly<{
      epoch: number;
      kind: 'sub-delta';
      leaderId: string;
      message: CrossTabCohortDeltaMessage;
    }>
  | Readonly<{
      epoch: number;
      kind: 'sub-rpc-req';
      method: 'catchup' | 'commit';
      payload: unknown;
      reqId: string;
      senderId: string;
    }>
  | Readonly<{
      epoch: number;
      errorCode?: string;
      errorMessage?: string;
      kind: 'sub-rpc-res';
      ok: boolean;
      reqId: string;
      result?: unknown;
      targetTabId: string;
    }>;

/**
 * Web-Lock sub-leader election and pub/sub RPC bus used when the host
 * `MultiTabCoordinator` runs in `'shared-worker'` mode without a workspace
 * cohort authority mounted in the worker.
 */
export const createSubAuthorityController = (params: {
  applyOrderedBatch: (epoch: number, batch: CrossTabCohortDeltaMessage) => void;
  coordinator: MultiTabCoordinator;
  createAuthority: (
    epoch: number,
    broadcastDelta: (msg: CrossTabCohortDeltaMessage) => void
  ) => Promise<CohortAuthorityInstance>;
  getLastAppliedEpoch: () => number;
  internal: MultiTabHostInternal;
  isDestroyed: () => boolean;
  onLeaderElected: () => void;
  onPeerReady: () => void;
  subBusTopic: string;
  subLockName: string;
}) => {
  const {
    applyOrderedBatch,
    coordinator,
    createAuthority,
    getLastAppliedEpoch,
    internal,
    isDestroyed,
    onLeaderElected,
    onPeerReady,
    subBusTopic,
    subLockName,
  } = params;

  let subModeActive = false;
  let subIsLeader = false;
  let subLeaderPeerId: string | null = null;
  let subEpoch = 0;
  let subLeaderAbort: AbortController | null = null;
  let subLockRelease: (() => void) | null = null;
  let subAuthority: CohortAuthorityInstance | null = null;
  let subReqCounter = 0;
  const pendingSubRpcs = new Map<
    string,
    {
      epoch: number;
      reject: (err: unknown) => void;
      resolve: (val: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const failPendingSubRpcs = (
    code: 'closed' | 'leader-changed',
    msg: string
  ) => {
    for (const [reqId, pending] of [...pendingSubRpcs]) {
      pendingSubRpcs.delete(reqId);
      clearTimeout(pending.timer);
      pending.reject(new MultiTabCoordinatorError(code, msg));
    }
  };

  const sendRpc = <TRes>(
    method: 'catchup' | 'commit',
    payload: unknown
  ): Promise<TRes> => {
    if (isDestroyed()) {
      return Promise.reject(
        new MultiTabCoordinatorError('closed', 'Workspace cohort closed.')
      );
    }
    if (subIsLeader && subAuthority) {
      return (
        method === 'commit'
          ? subAuthority.handleCommit(payload as CrossTabCohortCommitPayload)
          : subAuthority.handleCatchup(payload as CatchupRequest)
      ) as Promise<TRes>;
    }
    if (subIsLeader || subLeaderPeerId === null) {
      return Promise.reject(
        new MultiTabCoordinatorError(
          'leader-changed',
          'SharedWorker cohort sub-leader is electing.'
        )
      );
    }
    subReqCounter += 1;
    const reqId = `${coordinator.tabId}:sr:${subReqCounter}`;

    return new Promise<TRes>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingSubRpcs.delete(reqId);
        reject(
          new MultiTabCoordinatorError(
            'timeout',
            `SharedWorker cohort sub-RPC "${method}" timed out.`
          )
        );
      }, SUB_RPC_TIMEOUT_MS);

      const reqEpoch = subEpoch;

      pendingSubRpcs.set(reqId, {
        epoch: reqEpoch,
        reject,
        resolve: resolve as (v: unknown) => void,
        timer,
      });
      coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
        epoch: reqEpoch,
        kind: 'sub-rpc-req',
        method,
        payload,
        reqId,
        senderId: coordinator.tabId,
      });
    });
  };

  const stop = async (): Promise<void> => {
    subModeActive = false;
    subLeaderAbort?.abort();
    subLeaderAbort = null;
    const auth = subAuthority;

    subAuthority = null;
    subIsLeader = false;
    subLeaderPeerId = null;
    failPendingSubRpcs('leader-changed', 'Sub-authority stopped.');
    if (auth) {
      await auth.teardown().catch(() => {});
    }
    const rel = subLockRelease;

    subLockRelease = null;
    rel?.();
  };

  const start = (): void => {
    if (isDestroyed() || subModeActive) return;
    subModeActive = true;
    coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
      kind: 'sub-probe',
      senderId: coordinator.tabId,
    });
    const ac = new AbortController();

    subLeaderAbort = ac;
    void (async () => {
      const release = await internal.locks.hold(subLockName, ac.signal);

      if (!release) return;
      if (isDestroyed() || !subModeActive || ac.signal.aborted) {
        release();

        return;
      }
      subLockRelease = release;
      subEpoch =
        Math.max(subEpoch, getLastAppliedEpoch(), coordinator.status().epoch) +
        1;
      subIsLeader = true;
      const authority = await createAuthority(subEpoch, (msg) => {
        if (!isDestroyed() && subIsLeader) {
          coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
            epoch: subEpoch,
            kind: 'sub-delta',
            leaderId: coordinator.tabId,
            message: msg,
          });
        }
      });

      if (isDestroyed() || !subModeActive || ac.signal.aborted) {
        await authority.teardown().catch(() => {});
        subIsLeader = false;
        if (subLockRelease === release) {
          subLockRelease = null;
          release();
        }

        return;
      }
      subAuthority = authority;
      coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
        epoch: subEpoch,
        kind: 'sub-ready',
        leaderId: coordinator.tabId,
      });
      onLeaderElected();
    })();
  };

  const unsubscribe = coordinator.subscribe<SubAuthorityEnvelope>(
    subBusTopic,
    (msg) => {
      if (isDestroyed() || msg.source !== 'peer') return;
      const env = msg.payload;

      if (!env || typeof env !== 'object') return;
      if (env.kind === 'sub-probe') {
        if (subIsLeader && subAuthority) {
          coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
            epoch: subEpoch,
            kind: 'sub-ready',
            leaderId: coordinator.tabId,
          });
        }

        return;
      }
      if (env.kind === 'sub-ready') {
        subLeaderPeerId = env.leaderId;
        if (env.epoch > subEpoch) {
          subEpoch = env.epoch;
        }
        onPeerReady();

        return;
      }
      if (env.kind === 'sub-delta') {
        subLeaderPeerId = env.leaderId;
        if (env.epoch > subEpoch) {
          subEpoch = env.epoch;
        }
        applyOrderedBatch(env.epoch, env.message);

        return;
      }
      if (env.kind === 'sub-rpc-req') {
        if (!subIsLeader || !subAuthority) return;
        const reqEpoch = subEpoch;

        if (env.epoch > 0 && env.epoch !== reqEpoch) {
          coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
            epoch: reqEpoch,
            errorCode: 'leader-changed',
            errorMessage: 'Cohort sub-RPC epoch mismatch.',
            kind: 'sub-rpc-res',
            ok: false,
            reqId: env.reqId,
            targetTabId: env.senderId,
          });

          return;
        }
        const handler =
          env.method === 'commit'
            ? subAuthority.handleCommit(
                env.payload as CrossTabCohortCommitPayload
              )
            : subAuthority.handleCatchup(env.payload as CatchupRequest);

        void handler.then(
          (result) => {
            if (isDestroyed()) return;
            coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
              epoch: reqEpoch,
              kind: 'sub-rpc-res',
              ok: true,
              reqId: env.reqId,
              result,
              targetTabId: env.senderId,
            });
          },
          (error: unknown) => {
            if (isDestroyed()) return;
            coordinator.publish<SubAuthorityEnvelope>(subBusTopic, {
              epoch: reqEpoch,
              errorCode:
                error instanceof MultiTabCoordinatorError
                  ? error.code
                  : 'rpc-error',
              errorMessage:
                error instanceof Error ? error.message : String(error),
              kind: 'sub-rpc-res',
              ok: false,
              reqId: env.reqId,
              targetTabId: env.senderId,
            });
          }
        );

        return;
      }
      if (env.kind === 'sub-rpc-res') {
        if (env.targetTabId !== coordinator.tabId) return;
        const pending = pendingSubRpcs.get(env.reqId);

        if (!pending) return;
        if (env.epoch < pending.epoch || env.epoch < subEpoch) {
          return;
        }
        pendingSubRpcs.delete(env.reqId);
        clearTimeout(pending.timer);
        if (env.ok) {
          pending.resolve(env.result);
        } else {
          pending.reject(
            new MultiTabCoordinatorError(
              (env.errorCode as MultiTabCoordinatorError['code']) ??
                'rpc-error',
              env.errorMessage ?? 'Cohort sub-RPC failed.'
            )
          );
        }
      }
    }
  );

  return {
    isActive: () => subModeActive,
    isLeader: () => subIsLeader,
    sendRpc,
    start,
    stop,
    unsubscribe,
  };
};
