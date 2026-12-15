import {
  type CapabilitySlot,
  type Commit,
  definePlugin,
  type DocumentValue,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  invertSteps,
  type Step,
  SyncPolicyPort,
  type SyncPolicyPortApi,
} from '../core';
import { HistoryPlugin } from '../history';
import {
  type E2EECipher,
  projectToWireV4,
  rebaseStepsOverRemote,
  unpackWireV4,
  type WireEnvelopeV4,
} from './protocol';

export {
  type E2EECipher,
  projectToWireV4,
  rebaseStepsOverRemote,
  unpackWireV4,
  type WireEnvelopeV4,
} from './protocol';

export interface SyncOptions {
  readonly actorId?: string;
  readonly cipher?: E2EECipher;
  readonly readOnly?: boolean;
}

export interface SyncState {
  readonly actorId: string;
  readonly committedLog: WireEnvelopeV4[];
  nextClientSeq: number;
  readonly pendingOutbound: WireEnvelopeV4[];
  readOnly: boolean;
  revision: number;
}

export const SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.sync');

export interface SyncControllerApi extends SyncPolicyPortApi {
  readonly acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => void;
  readonly applyRemoteEnvelope: (
    envelope: WireEnvelopeV4,
    cipher?: E2EECipher
  ) => Commit | null;
  readonly flushOutbound: () => WireEnvelopeV4[];
  readonly selectiveUndoForActor: (actorId?: string) => boolean;
  readonly setReadOnly: (readOnly: boolean) => void;
}

export function createSyncCapability(
  options: SyncOptions = {}
): CapabilitySlot<SyncState, SyncControllerApi> {
  return {
    createSessionState: (host) => {
      const actorId = options.actorId ?? host.userId ?? 'anon';
      const state: SyncState = {
        actorId,
        committedLog: [],
        nextClientSeq: 1,
        pendingOutbound: [],
        readOnly: options.readOnly === true,
        revision: 0,
      };

      const api: SyncControllerApi = {
        acknowledgeServerEnvelope: (env) => {
          state.revision = Math.max(
            state.revision,
            env.revision ?? state.revision + 1
          );
          const idx = state.pendingOutbound.findIndex(
            (p) => p.actorId === env.actorId && p.clientSeq === env.clientSeq
          );
          if (idx !== -1) state.pendingOutbound.splice(idx, 1);
          state.committedLog.push(env);
        },
        applyRemoteEnvelope: (env, cipherOverride) => {
          const steps = unpackWireV4(env, cipherOverride ?? options.cipher);
          if (steps.length === 0) return null;
          const localPendingSteps = state.pendingOutbound.flatMap((p) =>
            unpackWireV4(p, cipherOverride ?? options.cipher)
          );
          const rebasedRemote =
            localPendingSteps.length > 0
              ? rebaseStepsOverRemote(
                  steps,
                  localPendingSteps,
                  env.actorId < state.actorId
                )
              : steps;
          state.revision = Math.max(
            state.revision,
            env.revision ?? state.revision + 1
          );
          state.committedLog.push({ ...env, steps: rebasedRemote });
          return host.applySteps(rebasedRemote, {
            origin: 'sync:remote',
            save: false,
            userId: env.actorId,
          });
        },
        flushOutbound: () => state.pendingOutbound.splice(0),
        getRevision: () => state.revision,
        isReadOnly: () => state.readOnly,
        selectiveUndoForActor: (targetActor = state.actorId) => {
          for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
            const entry = state.committedLog[i];
            if (entry.actorId !== targetActor || entry.steps.length === 0) {
              continue;
            }
            const intervening: Step[] = [];
            for (let j = i + 1; j < state.committedLog.length; j += 1) {
              intervening.push(...state.committedLog[j].steps);
            }
            const inverted = invertSteps(entry.steps);
            const rebasedUndo =
              intervening.length > 0
                ? rebaseStepsOverRemote(inverted, intervening, false)
                : inverted;
            const res = host.applySteps(rebasedUndo, {
              origin: 'sync:selective-undo',
              save: false,
              userId: targetActor,
            });
            if (res) {
              state.committedLog.splice(i, 1);
              return true;
            }
          }
          return false;
        },
        setReadOnly: (flag) => {
          state.readOnly = flag;
        },
      };

      host.registerPort(SyncPolicyPort, api);

      return {
        api,
        beforeCommit: (draft) => {
          if (
            state.readOnly &&
            draft.meta.origin !== 'sync:remote' &&
            draft.steps.some((s) => s.kind !== 'setSelection')
          ) {
            return { allow: false, reason: 'sync-readonly' };
          }
          return { allow: true };
        },
        onCommit: (commit) => {
          if (commit.meta.origin === 'sync:remote') return;
          const docSteps = commit.steps.filter(
            (s) => s.kind !== 'setSelection'
          );
          if (docSteps.length === 0) return;
          const seq = state.nextClientSeq;
          state.nextClientSeq += 1;
          const env = projectToWireV4(
            docSteps,
            commit.meta.userId ?? state.actorId,
            state.revision,
            seq,
            options.cipher
          );
          state.pendingOutbound.push(env);
          state.committedLog.push(env);
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_ON_COMMIT,
    id: SYNC_CAPABILITY_ID,
    priority: 30,
  };
}

export const SyncPlugin = definePlugin({
  api: ({ editor }) => {
    const ed = editor;
    const getPort = () =>
      ed.getPort(SyncPolicyPort) as SyncControllerApi | undefined;
    return {
      acknowledgeServerEnvelope: (env: WireEnvelopeV4) => {
        getPort()?.acknowledgeServerEnvelope(env);
      },
      applyRemoteEnvelope: (env: WireEnvelopeV4, cipher?: E2EECipher) =>
        getPort()?.applyRemoteEnvelope(env, cipher) ?? null,
      flushOutbound: () => getPort()?.flushOutbound() ?? [],
      getRevision: () => getPort()?.getRevision() ?? 0,
      isReadOnly: () => getPort()?.isReadOnly() ?? false,
      selectiveUndoForActor: (actorId?: string) =>
        getPort()?.selectiveUndoForActor(actorId) ?? false,
      setReadOnly: (readOnly: boolean) => {
        getPort()?.setReadOnly(readOnly);
      },
    };
  },
  capabilities: [createSyncCapability()],
  dependencies: [HistoryPlugin],
  key: 'sync',
  options: {
    actorId: 'anon',
    readOnly: false,
  } satisfies SyncOptions,
});

export type SyncSnapshot = Readonly<{
  revision: number;
  value: DocumentValue;
}>;
