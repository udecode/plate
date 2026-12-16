import {
  applyStepsToValue,
  type CapabilitySlot,
  cloneValue,
  type Commit,
  createPortToken,
  definePlugin,
  type Editor,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  invertSteps,
  pathEquals,
  sameValue,
  type Step,
  SyncPolicyPort,
} from '../core';
import { runWithTrustedRemote } from '../core/trusted-remote';
import { transformStepLists } from './ot';
import {
  type E2EECipher,
  isEncryptedEnvelope,
  packWireV4,
  unpackWireV4,
  type WireEnvelopeV4,
} from './wire';

export * from './compat-contracts';
export * from './ot';
export * from './wire';

export interface SyncPluginOptions {
  readonly actor?: string | ((editor: Editor) => string);
  readonly actorId?: string;
  readonly cipher?: E2EECipher;
  readonly delegatedActors?: ReadonlyArray<
    string | Readonly<{ readonly prefix: string }>
  >;
  readonly initial?: unknown;
  readonly initialState?: PersistedClientSyncState;
  readonly locks?: unknown;
  readonly maxBufferedEnvelopes?: number;
  readonly maxLogSize?: number;
  readonly readOnly?: boolean;
  readonly room?: string;
  readonly storage?: unknown;
  readonly transport?: import('./compat-contracts').SyncTransport;
}

export interface PersistedClientSyncState {
  readonly actorId: string;
  readonly clientSeq: number;
  readonly committedLog: readonly WireEnvelopeV4[];
  readonly pendingOutbound: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly selectiveUndoKeys?: readonly string[];
  readonly undoneKeys?: readonly string[];
}

interface BufferedServerEnvelope {
  readonly decodedSteps?: readonly Step[];
  readonly envelope: WireEnvelopeV4;
  readonly kind: 'ack' | 'remote';
}

export interface SyncState {
  readonly actorId: string;
  readonly bufferedEnvelopes: Map<number, BufferedServerEnvelope>;
  clientSeq: number;
  readonly committedLog: WireEnvelopeV4[];
  readonly pendingOutbound: WireEnvelopeV4[];
  readonly readOnly: boolean;
  revision: number;
  readonly seenKeys: Set<string>;
}

export interface SyncControllerApi {
  readonly acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => void;
  readonly applyRemoteEnvelope: (
    envelope: WireEnvelopeV4,
    cipher?: E2EECipher
  ) => Commit | null;
  readonly flushOutbound: () => readonly WireEnvelopeV4[];
  readonly getActorId: () => string;
  readonly getCommittedLog: () => readonly WireEnvelopeV4[];
  readonly getPendingOutbound: () => readonly WireEnvelopeV4[];
  readonly getPersistedState: () => PersistedClientSyncState;
  readonly getRevision: () => number;
  readonly receiveRemote: (
    envelope: WireEnvelopeV4,
    cipher?: E2EECipher
  ) => Commit | null;
  readonly rejectPendingEnvelope: (
    actorId: string,
    clientSeq: number
  ) => Readonly<{
    readonly rejected: boolean;
    readonly steps: readonly Step[];
  }>;
  readonly selectiveUndoForActor: (actorId: string) => boolean;
}

export interface SyncInternalPortApi {
  readonly api: SyncControllerApi;
  readonly state: SyncState;
}

export const SYNC_CAPABILITY_ID = Symbol.for('platejs.vnext.sync');
export const SYNC_INTERNAL_PORT =
  createPortToken<SyncInternalPortApi>('SyncInternalPort');
const DEFAULT_SYNC_OPTIONS: SyncPluginOptions = {};

let nextDefaultActorCounter = 0;
const DEFAULT_CLIENT_MAX_LOG_SIZE = 5000;
const DEFAULT_MAX_BUFFERED = 1024;

function allocateDefaultActorId(): string {
  nextDefaultActorCounter += 1;
  const cryptoObj = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  const suffix =
    typeof cryptoObj?.randomUUID === 'function'
      ? cryptoObj.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `session-${nextDefaultActorCounter}-${suffix}`;
}

function envelopeKey(actorId: string, clientSeq: number): string {
  return `${actorId}:${clientSeq}`;
}

function assertValidRevision(rev: unknown, label: string): number {
  if (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1) {
    throw new Error(`Invalid ${label} revision "${String(rev)}"`);
  }
  return rev;
}

function stripNoOpSteps(steps: readonly Step[]): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    if (s.kind === 'setSelection') continue;
    if (
      s.kind === 'spliceText' &&
      s.insert.length === 0 &&
      s.removed.length === 0
    ) {
      continue;
    }
    if (
      s.kind === 'spliceChildren' &&
      s.insert.length === 0 &&
      s.removed.length === 0
    ) {
      continue;
    }
    if (
      s.kind === 'moveNode' &&
      s.fromRoot === s.toRoot &&
      pathEquals(s.from, s.to)
    ) {
      continue;
    }
    out.push(s);
  }
  return out;
}

export function createSyncCapability(
  options: SyncPluginOptions = {}
): CapabilitySlot<SyncState, SyncControllerApi> {
  const maxLogSize = Math.max(
    100,
    options.maxLogSize ?? DEFAULT_CLIENT_MAX_LOG_SIZE
  );
  const maxBuffered = Math.max(
    16,
    options.maxBufferedEnvelopes ?? DEFAULT_MAX_BUFFERED
  );
  let initialStateConsumed = false;

  return {
    createSessionState: (host) => {
      const seed =
        !initialStateConsumed && options.initialState
          ? options.initialState
          : undefined;
      if (seed) initialStateConsumed = true;

      const actorId =
        options.actorId ?? seed?.actorId ?? allocateDefaultActorId();
      const state: SyncState = {
        actorId,
        bufferedEnvelopes: new Map(),
        clientSeq: seed?.clientSeq ?? 0,
        committedLog: seed ? cloneValue([...seed.committedLog]) : [],
        pendingOutbound: seed ? cloneValue([...seed.pendingOutbound]) : [],
        readOnly: options.readOnly ?? false,
        revision: seed?.revision ?? 0,
        seenKeys: new Set<string>(),
      };

      for (const env of state.committedLog) {
        state.seenKeys.add(envelopeKey(env.actorId, env.clientSeq));
      }

      const undoneKeys = new Set<string>(seed?.undoneKeys);
      const selectiveUndoKeys = new Set<string>(seed?.selectiveUndoKeys);

      let stagedOutbound: WireEnvelopeV4 | null = null;
      let stagedIsSelectiveUndo = false;
      let isReconciling = false;

      // Private unforgeable remote apply gate owned strictly by this session's SyncPlugin.
      let activeRemoteApply: {
        readonly applySyncState: () => void;
      } | null = null;

      host.registerPort(SyncPolicyPort, {
        getRevision: () => state.revision,
        isReadOnly: () => state.readOnly,
      });

      const trimLog = () => {
        while (state.committedLog.length > maxLogSize) {
          const evicted = state.committedLog.shift();
          if (evicted) {
            const k = envelopeKey(evicted.actorId, evicted.clientSeq);
            undoneKeys.delete(k);
            selectiveUndoKeys.delete(k);
          }
        }
        if (state.seenKeys.size > maxLogSize * 2) {
          const keep = new Set<string>();
          for (const env of state.committedLog) {
            keep.add(envelopeKey(env.actorId, env.clientSeq));
          }
          for (const env of state.pendingOutbound) {
            keep.add(envelopeKey(env.actorId, env.clientSeq));
          }
          state.seenKeys.clear();
          for (const k of keep) state.seenKeys.add(k);
        }
      };

      const normalizeCommittedLogEntry = (
        entry: WireEnvelopeV4
      ): WireEnvelopeV4 =>
        isEncryptedEnvelope(entry)
          ? {
              actorId: entry.actorId,
              baseRevision: entry.baseRevision,
              clientSeq: entry.clientSeq,
              encryptedPayload: entry.encryptedPayload,
              ...(entry.entryMeta !== undefined
                ? { entryMeta: cloneValue(entry.entryMeta) }
                : {}),
              ...(entry.revision !== undefined
                ? { revision: entry.revision }
                : {}),
              steps: [],
              timestamp: entry.timestamp,
              version: 4,
            }
          : cloneValue(entry);

      const recordCommittedLogEntry = (
        entry: WireEnvelopeV4,
        insertAt?: number
      ) => {
        const stored = normalizeCommittedLogEntry(entry);
        if (
          insertAt !== undefined &&
          insertAt >= 0 &&
          insertAt < state.committedLog.length
        ) {
          state.committedLog.splice(insertAt, 0, stored);
        } else {
          state.committedLog.push(stored);
        }
        trimLog();
      };

      const bufferEnvelope = (
        rev: number,
        entry: BufferedServerEnvelope
      ): void => {
        const existing = state.bufferedEnvelopes.get(rev);
        if (existing) {
          if (
            existing.envelope.actorId !== entry.envelope.actorId ||
            existing.envelope.clientSeq !== entry.envelope.clientSeq
          ) {
            throw new Error(`Conflicting envelope buffered at revision ${rev}`);
          }
          const prevEnv = existing.envelope;
          const nextEnv = entry.envelope;
          const useNextPayload = isEncryptedEnvelope(nextEnv)
            ? !isEncryptedEnvelope(prevEnv) ||
              nextEnv.baseRevision >= prevEnv.baseRevision
            : Array.isArray(nextEnv.steps) &&
              nextEnv.steps.length > 0 &&
              (prevEnv.steps.length === 0 ||
                nextEnv.baseRevision >= prevEnv.baseRevision);
          const mergedEnvelope: WireEnvelopeV4 = {
            ...prevEnv,
            ...(useNextPayload
              ? isEncryptedEnvelope(nextEnv)
                ? {
                    baseRevision: nextEnv.baseRevision,
                    encryptedPayload: nextEnv.encryptedPayload,
                    steps: [],
                  }
                : {
                    baseRevision: nextEnv.baseRevision,
                    steps: cloneValue(nextEnv.steps),
                  }
              : {}),
            ...(nextEnv.entryMeta !== undefined
              ? { entryMeta: cloneValue(nextEnv.entryMeta) }
              : {}),
            ...(nextEnv.revision !== undefined
              ? { revision: nextEnv.revision }
              : {}),
          };
          state.bufferedEnvelopes.set(rev, {
            decodedSteps: entry.decodedSteps ?? existing.decodedSteps,
            envelope: mergedEnvelope,
            kind:
              mergedEnvelope.actorId === state.actorId ? 'ack' : existing.kind,
          });
          return;
        }
        if (state.bufferedEnvelopes.size >= maxBuffered) {
          throw new Error(
            `Sync envelope buffer exceeded limit (${maxBuffered}); resync required`
          );
        }
        state.bufferedEnvelopes.set(rev, entry);
      };

      const processAckNow = (envelope: WireEnvelopeV4): void => {
        if (envelope.actorId !== state.actorId) {
          throw new Error(
            `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
          );
        }
        const key = envelopeKey(envelope.actorId, envelope.clientSeq);
        const idx = state.pendingOutbound.findIndex(
          (e) =>
            e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
        );
        if (idx === -1 && !state.seenKeys.has(key)) {
          throw new Error(`Ack for unknown local envelope "${key}"`);
        }
        const currentPending =
          idx !== -1 ? state.pendingOutbound[idx] : undefined;

        const nextRevision =
          typeof envelope.revision === 'number' &&
          envelope.revision > state.revision
            ? envelope.revision
            : state.revision;

        // Re-pack remaining pending envelopes atomically BEFORE mutating state so
        // encrypted pending envelopes always carry AAD matching their updated baseRevision.
        const nextPending: WireEnvelopeV4[] = [];
        for (let i = 0; i < state.pendingOutbound.length; i += 1) {
          if (i === idx) continue;
          const pending = state.pendingOutbound[i];
          if (
            nextRevision > state.revision &&
            pending.clientSeq > envelope.clientSeq
          ) {
            const nextBase = Math.max(pending.baseRevision, nextRevision);
            if (nextBase !== pending.baseRevision) {
              if (isEncryptedEnvelope(pending)) {
                const pendingSteps = unpackWireV4(pending, options.cipher);
                nextPending.push(
                  packWireV4({
                    actorId: pending.actorId,
                    baseRevision: nextBase,
                    cipher: options.cipher,
                    clientSeq: pending.clientSeq,
                    steps: pendingSteps,
                    timestamp: pending.timestamp,
                  })
                );
              } else {
                nextPending.push({ ...pending, baseRevision: nextBase });
              }
              continue;
            }
          }
          nextPending.push(pending);
        }

        state.seenKeys.add(key);
        state.pendingOutbound.length = 0;
        state.pendingOutbound.push(...nextPending);
        state.revision = nextRevision;

        let removedRedactedPlaceholder = false;
        if (envelope.revision !== undefined) {
          for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
            const item = state.committedLog[i];
            if (
              item.actorId === 'redacted' &&
              item.clientSeq === 0 &&
              item.revision === envelope.revision &&
              item.steps.length === 0
            ) {
              state.committedLog.splice(i, 1);
              removedRedactedPlaceholder = true;
            }
          }
        }

        const existingIdx = state.committedLog.findIndex(
          (e) =>
            e.actorId === envelope.actorId && e.clientSeq === envelope.clientSeq
        );
        if (existingIdx !== -1) {
          const prev = state.committedLog[existingIdx];
          let payloadPatch: Partial<WireEnvelopeV4> = {};
          if (isEncryptedEnvelope(prev)) {
            if (
              isEncryptedEnvelope(envelope) &&
              (currentPending === undefined ||
                removedRedactedPlaceholder ||
                envelope.baseRevision >= currentPending.baseRevision)
            ) {
              payloadPatch = {
                baseRevision: envelope.baseRevision,
                encryptedPayload: envelope.encryptedPayload,
                steps: [],
              };
            } else if (currentPending && isEncryptedEnvelope(currentPending)) {
              payloadPatch = {
                baseRevision: removedRedactedPlaceholder
                  ? envelope.baseRevision
                  : currentPending.baseRevision,
                encryptedPayload: currentPending.encryptedPayload,
                steps: [],
              };
            }
          } else if (
            !isEncryptedEnvelope(envelope) &&
            Array.isArray(envelope.steps) &&
            envelope.steps.length > 0 &&
            (currentPending === undefined ||
              removedRedactedPlaceholder ||
              envelope.baseRevision >= currentPending.baseRevision)
          ) {
            payloadPatch = {
              baseRevision: envelope.baseRevision,
              steps: cloneValue(envelope.steps),
            };
          } else if (
            currentPending &&
            !isEncryptedEnvelope(currentPending) &&
            currentPending.steps.length > 0
          ) {
            payloadPatch = {
              baseRevision: removedRedactedPlaceholder
                ? envelope.baseRevision
                : currentPending.baseRevision,
              steps: cloneValue(currentPending.steps),
            };
          }

          state.committedLog[existingIdx] = {
            ...prev,
            ...payloadPatch,
            ...(envelope.entryMeta !== undefined
              ? { entryMeta: cloneValue(envelope.entryMeta) }
              : {}),
            ...(envelope.revision !== undefined
              ? { revision: envelope.revision }
              : {}),
          };
        } else if (!selectiveUndoKeys.has(key) && !undoneKeys.has(key)) {
          recordCommittedLogEntry(envelope);
        }
      };

      const processRemoteNow = (
        envelope: WireEnvelopeV4,
        cipher?: E2EECipher,
        preDecodedSteps?: readonly Step[]
      ): Commit | null => {
        const key = envelopeKey(envelope.actorId, envelope.clientSeq);

        if (envelope.actorId === state.actorId) {
          const pendingIdx = state.pendingOutbound.findIndex(
            (e) =>
              e.actorId === envelope.actorId &&
              e.clientSeq === envelope.clientSeq
          );
          if (pendingIdx !== -1 || state.seenKeys.has(key)) {
            processAckNow(envelope);
            return null;
          }
        }

        if (state.seenKeys.has(key)) {
          if (
            typeof envelope.revision === 'number' &&
            envelope.revision > state.revision
          ) {
            state.revision = envelope.revision;
          }
          return null;
        }

        // Reject stale envelopes whose revision has already passed without being seen
        if (
          typeof envelope.revision === 'number' &&
          envelope.revision <= state.revision
        ) {
          return null;
        }

        const remoteCipher = cipher ?? options.cipher;
        const remoteSteps =
          preDecodedSteps ?? unpackWireV4(envelope, remoteCipher);

        let curRemoteSteps: Step[] = remoteSteps.slice();
        const rebasedPending: WireEnvelopeV4[] = [];
        for (const pending of state.pendingOutbound) {
          // Always decrypt/re-encrypt local pendingOutbound with options.cipher, never remote cipher override.
          const pendingSteps = isEncryptedEnvelope(pending)
            ? unpackWireV4(pending, options.cipher)
            : pending.steps;
          const { aPrime, bPrime } = transformStepLists(
            pendingSteps,
            curRemoteSteps,
            false
          );
          curRemoteSteps = bPrime;
          const nextBase =
            typeof envelope.revision === 'number'
              ? Math.max(pending.baseRevision, envelope.revision)
              : pending.baseRevision;
          rebasedPending.push(
            packWireV4({
              actorId: pending.actorId,
              baseRevision: nextBase,
              cipher: isEncryptedEnvelope(pending) ? options.cipher : undefined,
              clientSeq: pending.clientSeq,
              steps: aPrime,
              timestamp: pending.timestamp,
            })
          );
        }

        const effectiveSteps = stripNoOpSteps(curRemoteSteps);

        const applySyncState = () => {
          state.seenKeys.add(key);
          state.pendingOutbound.length = 0;
          state.pendingOutbound.push(...rebasedPending);
          if (
            typeof envelope.revision === 'number' &&
            envelope.revision > state.revision
          ) {
            state.revision = envelope.revision;
          }
          const rebasedByKey = new Map<string, WireEnvelopeV4>();
          for (const pending of rebasedPending) {
            rebasedByKey.set(
              envelopeKey(pending.actorId, pending.clientSeq),
              pending
            );
          }
          let insertIdx = state.committedLog.length;
          if (rebasedByKey.size > 0) {
            for (let i = 0; i < state.committedLog.length; i += 1) {
              const entry = state.committedLog[i];
              const rebased = rebasedByKey.get(
                envelopeKey(entry.actorId, entry.clientSeq)
              );
              if (!rebased) continue;
              if (insertIdx === state.committedLog.length) insertIdx = i;
              if (isEncryptedEnvelope(entry) && isEncryptedEnvelope(rebased)) {
                state.committedLog[i] = {
                  ...entry,
                  baseRevision: rebased.baseRevision,
                  encryptedPayload: rebased.encryptedPayload,
                  steps: [],
                };
              } else if (
                !isEncryptedEnvelope(entry) &&
                !isEncryptedEnvelope(rebased)
              ) {
                state.committedLog[i] = {
                  ...entry,
                  baseRevision: rebased.baseRevision,
                  steps: cloneValue(rebased.steps),
                };
              }
            }
          }
          const logEntry: WireEnvelopeV4 = isEncryptedEnvelope(envelope)
            ? {
                actorId: envelope.actorId,
                baseRevision: envelope.baseRevision,
                clientSeq: envelope.clientSeq,
                encryptedPayload: envelope.encryptedPayload,
                ...(envelope.entryMeta !== undefined
                  ? { entryMeta: cloneValue(envelope.entryMeta) }
                  : {}),
                ...(envelope.revision !== undefined
                  ? { revision: envelope.revision }
                  : {}),
                steps: [],
                timestamp: envelope.timestamp,
                version: 4,
              }
            : {
                ...cloneValue(envelope),
                steps: cloneValue(stripNoOpSteps(remoteSteps)),
              };
          recordCommittedLogEntry(logEntry, insertIdx);
        };

        // True no-op on current document (e.g. concurrent identical move or absent-record delete)
        // must still advance revision/seenKeys instead of deadlocking the client.
        if (effectiveSteps.length === 0) {
          applySyncState();
          return null;
        }
        const curDoc = host.getValue();
        const previewDoc = applyStepsToValue(curDoc, effectiveSteps);
        if (previewDoc === curDoc || sameValue(previewDoc, curDoc)) {
          applySyncState();
          return null;
        }

        const gate = { applySyncState };
        activeRemoteApply = gate;
        try {
          return runWithTrustedRemote(host, () =>
            host.applySteps(effectiveSteps, {
              origin: 'sync:remote',
              save: false,
            })
          );
        } finally {
          if (activeRemoteApply === gate) {
            activeRemoteApply = null;
          }
        }
      };

      const drainBuffered = (): Commit | null => {
        let lastCommit: Commit | null = null;
        while (true) {
          const nextRev = state.revision + 1;
          const buffered = state.bufferedEnvelopes.get(nextRev);
          if (!buffered) break;
          if (buffered.kind === 'ack') {
            processAckNow(buffered.envelope);
          } else {
            const c = processRemoteNow(
              buffered.envelope,
              undefined,
              buffered.decodedSteps
            );
            if (c !== null) lastCommit = c;
          }
          if (state.revision >= nextRev) {
            state.bufferedEnvelopes.delete(nextRev);
          } else {
            break;
          }
        }
        return lastCommit;
      };

      const api: SyncControllerApi = {
        acknowledgeServerEnvelope: (envelope) => {
          if (envelope.actorId !== state.actorId) {
            throw new Error(
              `Cannot acknowledge envelope from foreign actor "${envelope.actorId}"`
            );
          }
          const envRev =
            envelope.revision !== undefined
              ? assertValidRevision(envelope.revision, 'ack')
              : undefined;
          const key = envelopeKey(envelope.actorId, envelope.clientSeq);
          const isKnown =
            state.pendingOutbound.some(
              (e) =>
                e.actorId === envelope.actorId &&
                e.clientSeq === envelope.clientSeq
            ) || state.seenKeys.has(key);
          if (!isKnown) {
            throw new Error(`Ack for unknown local envelope "${key}"`);
          }
          if (envRev !== undefined && envRev > state.revision + 1) {
            bufferEnvelope(envRev, {
              envelope: cloneValue(envelope),
              kind: 'ack',
            });
            return;
          }
          processAckNow(envelope);
          drainBuffered();
        },
        applyRemoteEnvelope: (envelope, cipher) => {
          const envRev =
            envelope.revision !== undefined
              ? assertValidRevision(envelope.revision, 'remote')
              : undefined;
          if (envRev !== undefined && envRev > state.revision + 1) {
            const decodedSteps =
              envelope.actorId !== state.actorId
                ? unpackWireV4(envelope, cipher ?? options.cipher)
                : undefined;
            bufferEnvelope(envRev, {
              decodedSteps,
              envelope: cloneValue(envelope),
              kind: 'remote',
            });
            return null;
          }
          const commit = processRemoteNow(envelope, cipher);
          const drained = envRev !== undefined ? drainBuffered() : null;
          return drained ?? commit;
        },
        flushOutbound: () => cloneValue(state.pendingOutbound),
        getActorId: () => state.actorId,
        getCommittedLog: () => cloneValue(state.committedLog),
        getPendingOutbound: () => cloneValue(state.pendingOutbound),
        getPersistedState: () => ({
          actorId: state.actorId,
          clientSeq: state.clientSeq,
          committedLog: cloneValue(state.committedLog),
          pendingOutbound: cloneValue(state.pendingOutbound),
          revision: state.revision,
          ...(selectiveUndoKeys.size > 0
            ? { selectiveUndoKeys: [...selectiveUndoKeys] }
            : {}),
          ...(undoneKeys.size > 0 ? { undoneKeys: [...undoneKeys] } : {}),
        }),
        getRevision: () => state.revision,
        receiveRemote: (envelope, cipher) =>
          api.applyRemoteEnvelope(envelope, cipher),
        rejectPendingEnvelope: (targetActorId, targetClientSeq) => {
          const idx = state.pendingOutbound.findIndex(
            (item) =>
              item.actorId === targetActorId &&
              item.clientSeq === targetClientSeq
          );
          if (idx === -1) {
            return { rejected: false, steps: [] };
          }
          const currentPending = state.pendingOutbound[idx];
          let refusedSteps: readonly Step[] = [];
          try {
            refusedSteps = isEncryptedEnvelope(currentPending)
              ? unpackWireV4(currentPending, options.cipher)
              : Array.isArray(currentPending.steps)
                ? currentPending.steps
                : [];
          } catch {
            refusedSteps = [];
          }

          const subsequent = state.pendingOutbound.slice(idx + 1);
          let curUndo: Step[] =
            refusedSteps.length > 0 ? invertSteps(refusedSteps) : [];
          const transformedSubsequent: WireEnvelopeV4[] = [];

          for (const later of subsequent) {
            if (curUndo.length === 0) {
              transformedSubsequent.push(later);
              continue;
            }
            try {
              const laterEncrypted = isEncryptedEnvelope(later);
              const laterSteps = laterEncrypted
                ? unpackWireV4(later, options.cipher)
                : later.steps;
              const { aPrime, bPrime } = transformStepLists(
                laterSteps,
                curUndo,
                false
              );
              curUndo = bPrime;
              transformedSubsequent.push(
                packWireV4({
                  actorId: later.actorId,
                  baseRevision: later.baseRevision,
                  cipher: laterEncrypted ? options.cipher : undefined,
                  clientSeq: later.clientSeq,
                  steps: aPrime,
                  timestamp: later.timestamp,
                })
              );
            } catch {
              transformedSubsequent.push(later);
            }
          }

          const key = envelopeKey(targetActorId, targetClientSeq);
          state.pendingOutbound.splice(
            idx,
            state.pendingOutbound.length - idx,
            ...transformedSubsequent
          );
          undoneKeys.delete(key);
          selectiveUndoKeys.delete(key);
          state.seenKeys.delete(key);

          const committedIdx = state.committedLog.findIndex(
            (item) =>
              item.actorId === targetActorId &&
              item.clientSeq === targetClientSeq
          );
          if (committedIdx !== -1) {
            state.committedLog.splice(committedIdx, 1);
          }
          const transformedByKey = new Map<string, WireEnvelopeV4>();
          for (const item of transformedSubsequent) {
            transformedByKey.set(
              envelopeKey(item.actorId, item.clientSeq),
              item
            );
          }
          for (let i = 0; i < state.committedLog.length; i += 1) {
            const entry = state.committedLog[i];
            const updated = transformedByKey.get(
              envelopeKey(entry.actorId, entry.clientSeq)
            );
            if (!updated) continue;
            state.committedLog[i] = isEncryptedEnvelope(updated)
              ? {
                  ...entry,
                  baseRevision: updated.baseRevision,
                  encryptedPayload: updated.encryptedPayload,
                  steps: [],
                }
              : {
                  ...entry,
                  baseRevision: updated.baseRevision,
                  steps: cloneValue(updated.steps),
                };
          }

          const effectiveUndo = stripNoOpSteps(curUndo);
          if (effectiveUndo.length > 0) {
            isReconciling = true;
            try {
              host.applySteps(effectiveUndo, {
                merge: false,
                origin: 'sync:reconcile',
                save: false,
              });
            } catch {
              // Local state may have advanced past refused steps; caller kept item preserves user intent.
            } finally {
              isReconciling = false;
            }
          }
          return { rejected: true, steps: cloneValue(refusedSteps) };
        },
        selectiveUndoForActor: (targetActorId) => {
          for (let i = state.committedLog.length - 1; i >= 0; i -= 1) {
            const entry = state.committedLog[i];
            if (entry.actorId !== targetActorId) continue;
            const entryKey = envelopeKey(entry.actorId, entry.clientSeq);
            if (undoneKeys.has(entryKey) || selectiveUndoKeys.has(entryKey)) {
              continue;
            }
            if (isEncryptedEnvelope(entry)) return false;
            const entrySteps = entry.steps;
            if (entrySteps.length === 0) continue;

            // Invert first on the post-entry state, then transform the inverse
            // forward across each subsequent committed entry (genuinely concurrent).
            let inverseSteps: Step[] = invertSteps(entrySteps);
            for (let j = i + 1; j < state.committedLog.length; j += 1) {
              const later = state.committedLog[j];
              if (isEncryptedEnvelope(later)) return false;
              if (later.steps.length === 0) continue;
              inverseSteps = transformStepLists(
                inverseSteps,
                later.steps,
                false
              ).aPrime;
              if (inverseSteps.length === 0) break;
            }
            const effectiveInverse = stripNoOpSteps(inverseSteps);
            if (effectiveInverse.length === 0) {
              undoneKeys.add(entryKey);
              continue;
            }
            const committed = host.applySteps(effectiveInverse, {
              origin: 'sync:selective-undo',
              save: false,
            });
            if (committed !== null) {
              undoneKeys.add(entryKey);
              return true;
            }
            return false;
          }
          return false;
        },
      };

      host.registerPort(SYNC_INTERNAL_PORT, { api, state });

      return {
        api,
        beforeCommit: (draft) => {
          const isTrustedRemote =
            draft.meta.origin === 'sync:remote' && activeRemoteApply !== null;
          const isTrustedReconcile =
            draft.meta.origin === 'sync:reconcile' && isReconciling;
          if (state.readOnly && !isTrustedRemote && !isTrustedReconcile) {
            return { allow: false, reason: 'sync-read-only' };
          }
          return { allow: true };
        },
        onAbort: () => {
          stagedOutbound = null;
          stagedIsSelectiveUndo = false;
        },
        onCommit: (commit: Commit) => {
          // Commit sync state and clear activeRemoteApply BEFORE editor.subscribe listeners run!
          if (
            commit.meta.origin === 'sync:remote' &&
            activeRemoteApply !== null
          ) {
            const gate = activeRemoteApply;
            activeRemoteApply = null;
            gate.applySyncState();
            return;
          }
          if (stagedOutbound) {
            const key = envelopeKey(
              stagedOutbound.actorId,
              stagedOutbound.clientSeq
            );
            state.clientSeq = stagedOutbound.clientSeq;
            state.pendingOutbound.push(stagedOutbound);
            if (stagedIsSelectiveUndo) {
              selectiveUndoKeys.add(key);
            }
            recordCommittedLogEntry(stagedOutbound);
            state.seenKeys.add(key);
            stagedOutbound = null;
            stagedIsSelectiveUndo = false;
          }
        },
        onDestroy: () => {
          state.bufferedEnvelopes.clear();
          state.pendingOutbound.length = 0;
          state.committedLog.length = 0;
          state.seenKeys.clear();
          undoneKeys.clear();
          selectiveUndoKeys.clear();
          stagedOutbound = null;
          activeRemoteApply = null;
        },
        prepareCommit: (draft) => {
          if (
            (draft.meta.origin === 'sync:remote' &&
              activeRemoteApply !== null) ||
            draft.meta.origin === 'authored:remap' ||
            draft.meta.origin === 'read:invalidate' ||
            draft.meta.origin === 'sync:reconcile'
          ) {
            return;
          }
          const docSteps = draft.steps.filter((s) => s.kind !== 'setSelection');
          if (docSteps.length === 0) return;

          const nextSeq = state.clientSeq + 1;
          stagedOutbound = packWireV4({
            actorId: state.actorId,
            baseRevision: state.revision,
            cipher: options.cipher,
            clientSeq: nextSeq,
            steps: docSteps,
          });
          stagedIsSelectiveUndo = draft.meta.origin === 'sync:selective-undo';
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: SYNC_CAPABILITY_ID,
  };
}

export const SyncPlugin = definePlugin({
  api: ({ editor }) => {
    const getCtrl = (): SyncControllerApi | undefined =>
      editor.getPort(SYNC_INTERNAL_PORT)?.api;
    return {
      acknowledgeServerEnvelope: (envelope: WireEnvelopeV4) => {
        getCtrl()?.acknowledgeServerEnvelope(envelope);
      },
      applyRemoteEnvelope: (envelope: WireEnvelopeV4, cipher?: E2EECipher) =>
        getCtrl()?.applyRemoteEnvelope(envelope, cipher) ?? null,
      flushOutbound: (): readonly WireEnvelopeV4[] =>
        getCtrl()?.flushOutbound() ?? [],
      getActorId: (): string => getCtrl()?.getActorId() ?? '',
      getCommittedLog: (): readonly WireEnvelopeV4[] =>
        getCtrl()?.getCommittedLog() ?? [],
      getPendingOutbound: (): readonly WireEnvelopeV4[] =>
        getCtrl()?.getPendingOutbound() ?? [],
      getPersistedState: (): PersistedClientSyncState | null =>
        getCtrl()?.getPersistedState() ?? null,
      getRevision: (): number => getCtrl()?.getRevision() ?? 0,
      receiveRemote: (envelope: WireEnvelopeV4, cipher?: E2EECipher) =>
        getCtrl()?.receiveRemote(envelope, cipher) ?? null,
      rejectPendingEnvelope: (actorId: string, clientSeq: number) =>
        getCtrl()?.rejectPendingEnvelope(actorId, clientSeq) ?? {
          rejected: false,
          steps: [],
        },
      selectiveUndoForActor: (actorId: string): boolean =>
        getCtrl()?.selectiveUndoForActor(actorId) ?? false,
    };
  },
  capabilities: (options) => [createSyncCapability(options)],
  key: 'sync',
  options: DEFAULT_SYNC_OPTIONS,
});

export function sync(options?: SyncPluginOptions) {
  return options ? SyncPlugin.configure(options) : SyncPlugin;
}
