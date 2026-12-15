import {
  type CapabilitySlot,
  cloneValue,
  type Commit,
  definePlugin,
  type DocumentValue,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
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
  transformStepLists,
  unpackWireV4,
  type WireEnvelopeV4,
} from './protocol';

export {
  type E2EECipher,
  projectToWireV4,
  rebaseStepsOverRemote,
  transformStepLists,
  unpackWireV4,
  validateWireSteps,
  type WireEnvelopeV4,
} from './protocol';

export interface PersistedClientSyncState {
  readonly actorId: string;
  readonly committedLog: readonly WireEnvelopeV4[];
  readonly nextClientSeq: number;
  readonly pendingOutbound: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly seenKeys: readonly string[];
}

export interface SyncOptions {
  readonly actorId?: string;
  readonly cipher?: E2EECipher;
  readonly initialState?: PersistedClientSyncState;
  readonly readOnly?: boolean;
}

interface BufferedServerEnvelope {
  readonly cipher?: E2EECipher;
  readonly envelope: WireEnvelopeV4;
  readonly isAck: boolean;
}

export interface SyncState {
  readonly actorId: string;
  readonly bufferedEnvelopes: Map<number, BufferedServerEnvelope>;
  readonly committedLog: WireEnvelopeV4[];
  nextClientSeq: number;
  readonly pendingOutbound: WireEnvelopeV4[];
  readOnly: boolean;
  revision: number;
  readonly seenKeys: Set<string>;
}

export const SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.sync');

export interface SyncControllerApi extends SyncPolicyPortApi {
  readonly acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => void;
  readonly applyRemoteEnvelope: (
    envelope: WireEnvelopeV4,
    cipher?: E2EECipher
  ) => Commit | null;
  readonly flushOutbound: () => WireEnvelopeV4[];
  readonly getPersistedState: () => PersistedClientSyncState;
  readonly selectiveUndoForActor: (actorId?: string) => boolean;
  readonly setReadOnly: (readOnly: boolean) => void;
}

let defaultActorCounter = 0;

function createDefaultActorId(): string {
  defaultActorCounter += 1;
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `actor-${defaultActorCounter}-${rand}`;
}

function envelopeDedupKey(
  env: Pick<WireEnvelopeV4, 'actorId' | 'clientSeq'>
): string {
  return `${env.actorId}:${env.clientSeq}`;
}

export function createSyncCapability(
  options: SyncOptions = {}
): CapabilitySlot<SyncState, SyncControllerApi> {
  return {
    createSessionState: (host) => {
      const restored = options.initialState;
      const actorId =
        options.actorId ??
        restored?.actorId ??
        host.userId ??
        createDefaultActorId();
      const seenKeys = new Set<string>(restored?.seenKeys);
      const committedLog: WireEnvelopeV4[] = restored
        ? [...cloneValue(restored.committedLog)]
        : [];
      const pendingOutbound: WireEnvelopeV4[] = restored
        ? [...cloneValue(restored.pendingOutbound)]
        : [];
      for (const entry of committedLog) {
        if (entry.revision !== undefined) {
          seenKeys.add(envelopeDedupKey(entry));
        }
      }
      const state: SyncState = {
        actorId,
        bufferedEnvelopes: new Map(),
        committedLog,
        nextClientSeq: restored?.nextClientSeq ?? 1,
        pendingOutbound,
        readOnly: options.readOnly === true,
        revision: restored?.revision ?? 0,
        seenKeys,
      };
      // Unforgeable per-session remote-apply gate so public callers cannot bypass readOnly via origin: 'sync:remote'
      let applyingTrustedRemote = false;
      let stagedCommit: {
        readonly env: WireEnvelopeV4;
        readonly isSelectiveUndo: boolean;
        readonly seq: number;
      } | null = null;

      const processAckNow = (env: WireEnvelopeV4): void => {
        const key = envelopeDedupKey(env);
        state.revision = Math.max(
          state.revision,
          env.revision ?? state.revision + 1
        );
        state.seenKeys.add(key);
        const idx = state.pendingOutbound.findIndex(
          (p) => p.actorId === env.actorId && p.clientSeq === env.clientSeq
        );
        if (idx !== -1) {
          state.pendingOutbound.splice(idx, 1);
          for (let i = 0; i < state.pendingOutbound.length; i += 1) {
            const pending = state.pendingOutbound[i];
            if (pending.baseRevision < state.revision) {
              state.pendingOutbound[i] = {
                ...pending,
                baseRevision: state.revision,
              };
            }
          }
        }
        // Preserve local applied coordinate space in committedLog for selective undo;
        // only record if not already present (never overwrite earlier local steps with server-rebased steps).
        const alreadyLogged = state.committedLog.some(
          (e) => e.actorId === env.actorId && e.clientSeq === env.clientSeq
        );
        if (!alreadyLogged) {
          state.committedLog.push(cloneValue(env));
        }
      };

      const processRemoteNow = (
        env: WireEnvelopeV4,
        cipherOverride?: E2EECipher
      ): Commit | null => {
        const key = envelopeDedupKey(env);
        if (state.seenKeys.has(key)) {
          return null;
        }
        const ownPendingIdx = state.pendingOutbound.findIndex(
          (p) => p.actorId === env.actorId && p.clientSeq === env.clientSeq
        );
        if (ownPendingIdx !== -1) {
          processAckNow(env);
          return null;
        }

        const activeCipher = cipherOverride ?? options.cipher;
        const steps = unpackWireV4(env, activeCipher);

        // Server-committed remote envelopes always precede unacked local pending envelopes
        // in canonical admission order, so remote wins ties against local pending.
        let curRemoteSteps: Step[] = steps.slice();
        const rebasedPendingSteps: Step[][] = [];
        for (const pending of state.pendingOutbound) {
          const pendingSteps = unpackWireV4(pending, activeCipher);
          const { aPrime, bPrime } = transformStepLists(
            curRemoteSteps,
            pendingSteps,
            true
          );
          curRemoteSteps = aPrime;
          rebasedPendingSteps.push(bPrime);
        }

        let commit: Commit | null = null;
        if (curRemoteSteps.length > 0) {
          applyingTrustedRemote = true;
          try {
            commit = host.applySteps(curRemoteSteps, {
              origin: 'sync:remote',
              save: false,
              userId: env.actorId,
            });
          } finally {
            applyingTrustedRemote = false;
          }
          if (!commit) return null;
        }

        state.revision = Math.max(
          state.revision,
          env.revision ?? state.revision + 1
        );
        state.seenKeys.add(key);

        if (state.pendingOutbound.length > 0) {
          const nextPending: WireEnvelopeV4[] = [];
          for (let i = 0; i < state.pendingOutbound.length; i += 1) {
            const p = state.pendingOutbound[i];
            nextPending.push(
              projectToWireV4(
                rebasedPendingSteps[i],
                p.actorId,
                state.revision,
                p.clientSeq,
                activeCipher
              )
            );
          }
          state.pendingOutbound.splice(
            0,
            state.pendingOutbound.length,
            ...nextPending
          );
        }

        state.committedLog.push({ ...cloneValue(env), steps: curRemoteSteps });
        return commit;
      };

      const drainBuffered = (): Commit | null => {
        let lastCommit: Commit | null = null;
        while (state.bufferedEnvelopes.has(state.revision + 1)) {
          const nextRev = state.revision + 1;
          const buffered = state.bufferedEnvelopes.get(nextRev);
          state.bufferedEnvelopes.delete(nextRev);
          if (!buffered) break;
          if (buffered.isAck) {
            processAckNow(buffered.envelope);
          } else {
            const c = processRemoteNow(buffered.envelope, buffered.cipher);
            if (c) lastCommit = c;
          }
        }
        return lastCommit;
      };

      const acknowledgeServerEnvelope = (env: WireEnvelopeV4): void => {
        const key = envelopeDedupKey(env);
        if (state.seenKeys.has(key)) return;
        // Strict contiguous revision ordering: buffer future acks until all preceding server revisions arrive
        // so unacked local pending envelopes are not dropped before rebasing earlier remote commits.
        if (env.revision !== undefined && env.revision > state.revision + 1) {
          state.bufferedEnvelopes.set(env.revision, {
            envelope: cloneValue(env),
            isAck: true,
          });
          return;
        }
        processAckNow(env);
        drainBuffered();
      };

      const api: SyncControllerApi = {
        acknowledgeServerEnvelope,
        applyRemoteEnvelope: (env, cipherOverride) => {
          const key = envelopeDedupKey(env);
          if (state.seenKeys.has(key)) {
            return null;
          }
          // Validate/decrypt eagerly so invalid cipher or tampered payloads fail immediately even if out-of-order.
          const ownPending = state.pendingOutbound.some(
            (p) => p.actorId === env.actorId && p.clientSeq === env.clientSeq
          );
          if (!ownPending) {
            const activeCipher = cipherOverride ?? options.cipher;
            unpackWireV4(env, activeCipher);
          }
          if (env.revision !== undefined && env.revision > state.revision + 1) {
            state.bufferedEnvelopes.set(env.revision, {
              cipher: cipherOverride,
              envelope: cloneValue(env),
              isAck: ownPending,
            });
            return null;
          }
          const commit = processRemoteNow(env, cipherOverride);
          const drained = drainBuffered();
          return commit ?? drained;
        },
        flushOutbound: () => cloneValue(state.pendingOutbound),
        getPersistedState: () => ({
          actorId: state.actorId,
          committedLog: cloneValue(state.committedLog),
          nextClientSeq: state.nextClientSeq,
          pendingOutbound: cloneValue(state.pendingOutbound),
          revision: state.revision,
          seenKeys: [...state.seenKeys],
        }),
        getRevision: () => state.revision,
        isReadOnly: () => state.readOnly,
        selectiveUndoForActor: (targetActor = state.actorId) => {
          for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
            const entry = state.committedLog[i];
            if (entry.actorId !== targetActor) continue;
            const entrySteps =
              entry.steps.length > 0
                ? entry.steps
                : options.cipher && entry.encryptedPayload
                  ? unpackWireV4(entry, options.cipher)
                  : [];
            if (entrySteps.length === 0) continue;
            const intervening: Step[] = [];
            for (let j = i + 1; j < state.committedLog.length; j += 1) {
              const e = state.committedLog[j];
              const eSteps =
                e.steps.length > 0
                  ? e.steps
                  : options.cipher && e.encryptedPayload
                    ? unpackWireV4(e, options.cipher)
                    : [];
              intervening.push(...eSteps);
            }
            const inverted = invertSteps(entrySteps);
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
            !applyingTrustedRemote &&
            (draft.steps.length === 0 ||
              draft.steps.some((s) => s.kind !== 'setSelection'))
          ) {
            return { allow: false, reason: 'sync-readonly' };
          }
          return { allow: true };
        },
        onAbort: () => {
          stagedCommit = null;
        },
        onCommit: () => {
          if (applyingTrustedRemote || !stagedCommit) {
            stagedCommit = null;
            return;
          }
          const committed = stagedCommit;
          stagedCommit = null;
          state.nextClientSeq = committed.seq + 1;
          state.pendingOutbound.push(committed.env);
          if (!committed.isSelectiveUndo) {
            state.committedLog.push(committed.env);
          }
        },
        prepareCommit: (draft) => {
          stagedCommit = null;
          if (applyingTrustedRemote) return;
          const docSteps = draft.steps.filter((s) => s.kind !== 'setSelection');
          if (docSteps.length === 0) return;
          const seq = state.nextClientSeq;
          // Encode and encrypt BEFORE local publish so cipher/encoder failures roll back atomically.
          const env = projectToWireV4(
            docSteps,
            draft.meta.userId ?? state.actorId,
            state.revision,
            seq,
            options.cipher
          );
          stagedCommit = {
            env,
            isSelectiveUndo: draft.meta.origin === 'sync:selective-undo',
            seq,
          };
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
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
      getPersistedState: () => getPort()?.getPersistedState(),
      getRevision: () => getPort()?.getRevision() ?? 0,
      isReadOnly: () => getPort()?.isReadOnly() ?? false,
      selectiveUndoForActor: (actorId?: string) =>
        getPort()?.selectiveUndoForActor(actorId) ?? false,
      setReadOnly: (readOnly: boolean) => {
        getPort()?.setReadOnly(readOnly);
      },
    };
  },
  capabilities: (options) => [createSyncCapability(options)],
  dependencies: [HistoryPlugin],
  key: 'sync',
  options: {
    actorId: undefined as string | undefined,
    readOnly: false,
  } satisfies SyncOptions,
});

export type SyncSnapshot = Readonly<{
  revision: number;
  value: DocumentValue;
}>;
