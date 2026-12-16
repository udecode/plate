import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  type EditorLensPort,
  type Step,
} from '../../core';
import {
  isEncryptedEnvelope,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';
import { rebasePipelinedPlaintextSteps } from './rebase';
import type {
  PersistedSyncRoomState,
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncAdmitHook,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export type {
  PersistedSyncRoomState,
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncAdmitHook,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
};
export * from './server-api';

const DEFAULT_MAX_LOG_SIZE = 10_000;
const VALID_SYNC_ACCESS = new Set<SyncAccess>(['edit', 'read', 'suggest']);

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isSuggestAllowedStep(
  step: Step,
  grant: SyncGrant,
  doc: DocumentValue
): boolean {
  if (step.kind === 'setSelection') return true;
  if (step.kind !== 'recordOp') return false;
  if (
    step.collection === 'authored-verdicts' ||
    step.collection === 'authored-landed'
  ) {
    return grant.decide === true;
  }
  if (
    step.collection !== 'suggestions' &&
    !step.collection.startsWith('authored-')
  ) {
    return false;
  }
  if (grant.decide === true) return true;
  const existing = doc.records?.[step.collection]?.[step.id] as
    | { readonly authorId?: unknown }
    | undefined;
  if (
    existing &&
    typeof existing.authorId === 'string' &&
    existing.authorId !== grant.actor
  ) {
    return false;
  }
  if (step.next && typeof step.next === 'object' && !Array.isArray(step.next)) {
    const nextAuthor = (step.next as { readonly authorId?: unknown }).authorId;
    if (typeof nextAuthor === 'string' && nextAuthor !== grant.actor) {
      return false;
    }
  }
  return true;
}

function decisionRejection(
  decision: Extract<SyncAdmitDecision, { readonly allow: false }>,
  revision: number
): ServerAdmissionResult {
  return {
    accepted: false,
    ...(decision.code ? { code: decision.code } : {}),
    reason: decision.reason || 'admit-denied',
    ...(decision.retryAfterMs !== undefined
      ? { retryAfterMs: decision.retryAfterMs }
      : {}),
    revision,
  };
}

function validateAdmitDecisionShape(
  raw: unknown,
  revision: number
):
  | {
      readonly allow: true;
      readonly entryMeta?: Readonly<Record<string, unknown>>;
    }
  | { readonly allow: false; readonly result: ServerAdmissionResult } {
  if (
    !raw ||
    typeof raw !== 'object' ||
    typeof (raw as { allow?: unknown }).allow !== 'boolean'
  ) {
    return {
      allow: false,
      result: {
        accepted: false,
        reason: 'invalid-admit-decision',
        revision,
      },
    };
  }
  const decision = raw as SyncAdmitDecision;
  if (!decision.allow) {
    return { allow: false, result: decisionRejection(decision, revision) };
  }
  return { allow: true, entryMeta: decision.entryMeta };
}

function redactCommittedForRestrictedPeer(
  committed: WireEnvelopeV4,
  restricted: boolean
): WireEnvelopeV4 {
  const copy = cloneValue(committed);
  if (!restricted) return copy;
  return {
    actorId: copy.actorId,
    baseRevision: copy.baseRevision,
    clientSeq: copy.clientSeq,
    ...(copy.entryMeta ? { entryMeta: copy.entryMeta } : {}),
    ...(copy.revision !== undefined ? { revision: copy.revision } : {}),
    steps: [],
    timestamp: copy.timestamp,
    version: 4,
  };
}

interface PreparedAdmitPlan {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly commit: (
    entryMeta?: Readonly<Record<string, unknown>>
  ) => ServerAdmissionResult;
  readonly epoch: string;
  readonly grant: SyncGrant;
  readonly lens: EditorLensPort | null;
  readonly principal: string;
  readonly resolvedRoom: string;
  readonly source: 'peer' | 'server';
  readonly steps: readonly Step[];
}

/**
 * Authoritative room state machine enforcing monotonic revisions, bounded
 * actor/clientSeq deduplication, compacted-log floor, grant/room/lens
 * confinement, serialized async admission, explicit plaintext vs E2EE mode,
 * and pipelined OT rebase.
 */
export class SyncServerRoom {
  private readonly admitHook?: SyncAdmitHook;
  private admitQueue: Promise<unknown> = Promise.resolve();
  private readonly defaultEpoch: string;
  private encryptedMode: boolean | null;
  private readonly lensResolver?: (
    grant: SyncGrant,
    ctx: SyncLensContext
  ) => EditorLensPort | null;
  private log: Array<WireEnvelopeV4 | undefined> = [];
  private logHead = 0;
  private readonly maxLogSize: number;
  private minLogRevision: number;
  private revision: number;
  private readonly roomName?: string;
  private readonly seenByActor = new Map<string, Map<number, WireEnvelopeV4>>();
  private value: DocumentValue;

  constructor(initialValue: DocumentValue, options?: SyncServerRoomOptions) {
    this.value = cloneValue(initialValue);
    this.admitHook = options?.admit;
    this.defaultEpoch = options?.epoch ?? 'epoch-1';
    this.lensResolver = options?.lens;
    this.roomName = options?.room;
    const initRev = options?.initialRevision ?? 0;
    if (
      typeof initRev !== 'number' ||
      !Number.isSafeInteger(initRev) ||
      initRev < 0
    ) {
      throw new RangeError(`Invalid initialRevision "${String(initRev)}"`);
    }
    this.revision = initRev;
    const requestedMax = options?.maxLogSize ?? DEFAULT_MAX_LOG_SIZE;
    if (!Number.isFinite(requestedMax) || requestedMax < 1) {
      throw new RangeError(
        `Invalid maxLogSize "${String(requestedMax)}": expected positive finite number`
      );
    }
    this.maxLogSize = Math.floor(requestedMax);
    this.minLogRevision = this.revision + 1;
    this.encryptedMode =
      options?.mode === 'e2ee'
        ? true
        : options?.mode === 'plaintext'
          ? false
          : null;

    if (options?.initialLog) {
      let lastRev = 0;
      const seenInit = new Set<string>();
      for (const env of options.initialLog) {
        this.validateInitialLogEntry(env, lastRev, seenInit);
        const cloned = cloneValue(env);
        const envRev = cloned.revision ?? 0;
        if (envRev > 0) lastRev = envRev;
        const encrypted = isEncryptedEnvelope(cloned);
        if (this.encryptedMode === null) this.encryptedMode = encrypted;
        else if (this.encryptedMode !== encrypted) {
          throw new TypeError(
            'initialLog cannot mix plaintext and encrypted envelopes'
          );
        }
        if (envRev > 0 && envRev < this.minLogRevision) {
          this.minLogRevision = envRev;
        }
        this.recordCommitted(cloned);
        if (envRev > this.revision) {
          if (!encrypted && cloned.steps.length > 0) {
            this.value = applyStepsToValue(this.value, cloned.steps);
          }
          this.revision = envRev;
        }
      }
    }
  }

  private validateInitialLogEntry(
    env: WireEnvelopeV4,
    lastRev: number,
    seenInit: Set<string>
  ): void {
    const headerErr = this.validateEnvelopeHeader(env, false);
    if (headerErr) {
      throw new TypeError(`Invalid initialLog entry: ${headerErr}`);
    }
    const key = `${env.actorId}:${env.clientSeq}`;
    if (seenInit.has(key)) {
      throw new TypeError(`Duplicate initialLog entry for ${key}`);
    }
    seenInit.add(key);
    if (
      env.revision !== undefined &&
      (!Number.isSafeInteger(env.revision) ||
        env.revision <= 0 ||
        env.revision <= lastRev)
    ) {
      throw new TypeError('Invalid initialLog entry: non-monotonic revision');
    }
    if (
      env.clientBaseRevision !== undefined &&
      (!Number.isSafeInteger(env.clientBaseRevision) ||
        env.clientBaseRevision < 0)
    ) {
      throw new TypeError(
        'Invalid initialLog entry: invalid clientBaseRevision'
      );
    }
    if (!isEncryptedEnvelope(env)) {
      validateWireSteps(env.steps);
      if (env.originalSteps !== undefined) {
        validateWireSteps(env.originalSteps);
      }
    }
  }

  private validateEnvelopeHeader(
    envelope: WireEnvelopeV4,
    enforceUpperBase: boolean
  ): string | null {
    if (!envelope || typeof envelope !== 'object') return 'invalid-envelope';
    if (envelope.version !== 4) return 'unsupported-wire-version';
    if (typeof envelope.actorId !== 'string' || envelope.actorId.length === 0) {
      return 'invalid-actor-id';
    }
    if (
      typeof envelope.clientSeq !== 'number' ||
      !Number.isSafeInteger(envelope.clientSeq) ||
      envelope.clientSeq <= 0
    ) {
      return 'invalid-client-seq';
    }
    if (
      typeof envelope.timestamp !== 'number' ||
      !Number.isFinite(envelope.timestamp) ||
      envelope.timestamp < 0
    ) {
      return 'invalid-timestamp';
    }
    if (
      typeof envelope.baseRevision !== 'number' ||
      !Number.isSafeInteger(envelope.baseRevision) ||
      envelope.baseRevision < 0 ||
      (enforceUpperBase && envelope.baseRevision > this.revision)
    ) {
      return 'invalid-base-revision';
    }
    if (
      Object.hasOwn(envelope, 'encryptedPayload') &&
      envelope.encryptedPayload !== undefined &&
      (typeof envelope.encryptedPayload !== 'string' ||
        envelope.encryptedPayload.length === 0)
    ) {
      return 'invalid-encrypted-payload';
    }
    return null;
  }

  private activeLogLength(): number {
    return this.log.length - this.logHead;
  }

  private activeLogSlice(): WireEnvelopeV4[] {
    const out: WireEnvelopeV4[] = [];
    for (let i = this.logHead; i < this.log.length; i += 1) {
      const entry = this.log[i];
      if (entry) out.push(entry);
    }
    return out;
  }

  private recordCommitted(committed: WireEnvelopeV4): void {
    this.log.push(committed);
    let actorMap = this.seenByActor.get(committed.actorId);
    if (!actorMap) {
      actorMap = new Map<number, WireEnvelopeV4>();
      this.seenByActor.set(committed.actorId, actorMap);
    }
    actorMap.set(committed.clientSeq, committed);

    while (this.activeLogLength() > this.maxLogSize) {
      const evicted = this.log[this.logHead];
      this.log[this.logHead] = undefined;
      this.logHead += 1;
      if (evicted) {
        const map = this.seenByActor.get(evicted.actorId);
        if (map) {
          map.delete(evicted.clientSeq);
          if (map.size === 0) this.seenByActor.delete(evicted.actorId);
        }
      }
    }
    if (this.logHead > 256 && this.logHead * 2 >= this.log.length) {
      this.log = this.log.slice(this.logHead);
      this.logHead = 0;
    }
    if (this.activeLogLength() > 0) {
      const firstRev = this.log[this.logHead]?.revision ?? 1;
      if (firstRev > this.minLogRevision) this.minLogRevision = firstRev;
    }
  }

  getPersistedState(): PersistedSyncRoomState {
    return {
      log: cloneValue(this.activeLogSlice()),
      revision: this.revision,
      value: cloneValue(this.value),
    };
  }

  getRevision(): number {
    return this.revision;
  }

  private validateGrantScope(options?: SyncAdmitCallOptions): string | null {
    if (options?.now !== undefined && !Number.isFinite(options.now)) {
      return 'invalid-clock';
    }
    if (
      this.roomName &&
      options?.room !== undefined &&
      options.room !== this.roomName
    ) {
      return 'room-mismatch';
    }
    const grant = options?.grant;
    if (!grant) return null;
    if (!VALID_SYNC_ACCESS.has(grant.access)) {
      return 'invalid-grant-access';
    }
    if (grant.expiresAt !== undefined) {
      const now = options?.now ?? Date.now();
      if (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
        return 'grant-expired';
      }
    }
    const expectedRoom = this.roomName ?? options?.room;
    if (
      grant.room !== undefined &&
      expectedRoom !== undefined &&
      expectedRoom.length > 0 &&
      grant.room !== expectedRoom
    ) {
      return 'room-mismatch';
    }
    return null;
  }

  private resolveLens(options?: SyncAdmitCallOptions): EditorLensPort | null {
    if (options?.lens !== undefined) return options.lens;
    if (options?.grant && this.lensResolver) {
      return this.lensResolver(options.grant, {
        room: this.roomName ?? options.room,
      });
    }
    return null;
  }

  getSnapshot(options?: SyncAdmitCallOptions): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    if (
      this.validateGrantScope(options) !== null ||
      (this.lensResolver &&
        options?.grant === undefined &&
        options?.lens === undefined)
    ) {
      return { revision: this.revision, value: { children: [] } };
    }
    const cloned = cloneValue(this.value);
    const lens = this.resolveLens(options);
    return {
      revision: this.revision,
      value: lens ? lens.projectValue(cloned) : cloned,
    };
  }

  getEnvelopesSince(
    sinceRevision: number,
    options?: SyncAdmitCallOptions
  ): readonly WireEnvelopeV4[] {
    if (!Number.isSafeInteger(sinceRevision)) return [];
    if (this.validateGrantScope(options) !== null) return [];
    if (
      this.lensResolver &&
      options?.grant === undefined &&
      options?.lens === undefined
    ) {
      return [];
    }
    if (this.resolveLens(options)) return [];
    return cloneValue(
      this.activeLogSlice().filter((e) => (e.revision ?? 0) > sinceRevision)
    );
  }

  private buildAdmitPlan(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ):
    | { readonly kind: 'done'; readonly result: ServerAdmissionResult }
    | { readonly kind: 'plan'; readonly plan: PreparedAdmitPlan } {
    const headerErr = this.validateEnvelopeHeader(envelope, true);
    if (headerErr) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: headerErr,
          revision: this.revision,
        },
      };
    }

    const grantScopeErr = this.validateGrantScope(options);
    if (grantScopeErr) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: grantScopeErr,
          revision: this.revision,
        },
      };
    }

    if (
      this.lensResolver &&
      options?.grant === undefined &&
      options?.lens === undefined
    ) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: 'grant-required',
          revision: this.revision,
        },
      };
    }

    const grant = options?.grant;
    const resolvedRoom = this.roomName ?? options?.room ?? grant?.room ?? '';
    const principal = grant?.actor ?? envelope.actorId;
    const effectiveEpoch = options?.epoch ?? this.defaultEpoch;
    const effectiveSource = options?.source ?? 'peer';
    const effectiveGrant: SyncGrant = grant ?? {
      access: 'edit',
      actor: principal,
    };

    if (
      options?.actorId !== undefined &&
      options.actorId !== envelope.actorId
    ) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: 'actor-mismatch',
          revision: this.revision,
        },
      };
    }

    if (grant && grant.actor !== envelope.actorId) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: 'actor-mismatch',
          revision: this.revision,
        },
      };
    }

    const lens = this.resolveLens(options);

    if (grant?.access === 'read') {
      const snap = cloneValue(this.value);
      return {
        kind: 'plan',
        plan: {
          after: snap,
          before: snap,
          commit: () => ({
            accepted: false,
            reason: 'read-only-grant',
            revision: this.revision,
          }),
          epoch: effectiveEpoch,
          grant: effectiveGrant,
          lens,
          principal,
          resolvedRoom,
          source: effectiveSource,
          steps: [],
        },
      };
    }

    if (lens?.readOnly) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: `lens-read-only:${lens.name}`,
          revision: this.revision,
        },
      };
    }

    const existing = this.seenByActor
      .get(envelope.actorId)
      ?.get(envelope.clientSeq);
    if (existing) {
      const restricted = lens !== null || grant?.access === 'suggest';
      const snap = cloneValue(this.value);
      return {
        kind: 'plan',
        plan: {
          after: snap,
          before: snap,
          commit: () => ({
            accepted: true,
            committed: redactCommittedForRestrictedPeer(existing, restricted),
            revision: existing.revision ?? this.revision,
          }),
          epoch: effectiveEpoch,
          grant: effectiveGrant,
          lens,
          principal,
          resolvedRoom,
          source: effectiveSource,
          steps: restricted ? [] : existing.steps,
        },
      };
    }

    const encrypted = isEncryptedEnvelope(envelope);
    if (this.encryptedMode !== null && this.encryptedMode !== encrypted) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: this.encryptedMode
            ? 'plaintext-rejected-in-e2ee-room'
            : 'e2ee-rejected-in-plaintext-room',
          revision: this.revision,
        },
      };
    }

    if (encrypted) {
      if (grant?.access === 'suggest') {
        return {
          kind: 'done',
          result: {
            accepted: false,
            reason: 'suggest-grant-e2ee-denied',
            revision: this.revision,
          },
        };
      }
      if (lens !== null) {
        return {
          kind: 'done',
          result: {
            accepted: false,
            reason: 'e2ee-denied-under-lens',
            revision: this.revision,
          },
        };
      }
      if (envelope.baseRevision !== this.revision) {
        return {
          kind: 'done',
          result: {
            accepted: false,
            reason: 'e2ee-cas-conflict',
            revision: this.revision,
          },
        };
      }
      const snap = cloneValue(this.value);
      return {
        kind: 'plan',
        plan: {
          after: snap,
          before: snap,
          commit: (entryMeta) => {
            if (this.encryptedMode === null) this.encryptedMode = true;
            const nextRev = this.revision + 1;
            const committed: WireEnvelopeV4 = {
              actorId: envelope.actorId,
              baseRevision: envelope.baseRevision,
              clientSeq: envelope.clientSeq,
              encryptedPayload: envelope.encryptedPayload,
              ...(entryMeta ? { entryMeta: cloneValue(entryMeta) } : {}),
              revision: nextRev,
              steps: [],
              timestamp: envelope.timestamp,
              version: 4,
            };
            this.revision = nextRev;
            this.recordCommitted(committed);
            return {
              accepted: true,
              committed: cloneValue(committed),
              revision: nextRev,
            };
          },
          epoch: effectiveEpoch,
          grant: effectiveGrant,
          lens,
          principal,
          resolvedRoom,
          source: effectiveSource,
          steps: [],
        },
      };
    }

    const logFloor =
      this.activeLogLength() > 0 ? this.minLogRevision - 1 : this.revision;
    if (envelope.baseRevision < logFloor) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: 'base-revision-compacted',
          revision: this.revision,
        },
      };
    }

    let validatedSteps: readonly Step[];
    try {
      validatedSteps = cloneValue(validateWireSteps(envelope.steps));
    } catch (error) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: error instanceof Error ? error.message : 'invalid-wire-steps',
          revision: this.revision,
        },
      };
    }

    if (
      grant?.access === 'suggest' &&
      validatedSteps.some((s) => !isSuggestAllowedStep(s, grant, this.value))
    ) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: 'suggest-grant-direct-edit-denied',
          revision: this.revision,
        },
      };
    }

    const rebased = rebasePipelinedPlaintextSteps(
      this.activeLogSlice(),
      envelope,
      validatedSteps,
      this.revision,
      logFloor
    );
    if (!rebased.ok) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: rebased.reason,
          revision: this.revision,
        },
      };
    }
    const rebasedSteps = rebased.steps;

    let nextValue: DocumentValue;
    try {
      nextValue = applyStepsToValue(this.value, rebasedSteps);
    } catch (error) {
      return {
        kind: 'done',
        result: {
          accepted: false,
          reason: error instanceof Error ? error.message : 'apply-failed',
          revision: this.revision,
        },
      };
    }

    const beforeClone = cloneValue(this.value);
    const afterClone = cloneValue(nextValue);

    // Check lens write confinement BEFORE running admitHook.
    if (lens) {
      const writeCheck = lens.checkWrite({
        after: afterClone,
        before: beforeClone,
        meta: { origin: 'sync:server', userId: principal },
        selectionAfter: null,
        selectionBefore: null,
        steps: rebasedSteps,
      });
      if (!writeCheck.allow) {
        return {
          kind: 'done',
          result: {
            accepted: false,
            reason: writeCheck.reason,
            revision: this.revision,
          },
        };
      }
    }

    return {
      kind: 'plan',
      plan: {
        after: afterClone,
        before: beforeClone,
        commit: (entryMeta) => {
          if (this.encryptedMode === null) this.encryptedMode = false;
          const nextRev = this.revision + 1;
          const committed: WireEnvelopeV4 = {
            actorId: envelope.actorId,
            baseRevision: this.revision,
            clientBaseRevision: envelope.baseRevision,
            clientSeq: envelope.clientSeq,
            ...(entryMeta ? { entryMeta: cloneValue(entryMeta) } : {}),
            originalSteps: validatedSteps,
            revision: nextRev,
            steps: cloneValue(rebasedSteps),
            timestamp: envelope.timestamp,
            version: 4,
          };
          this.value = nextValue;
          this.revision = nextRev;
          this.recordCommitted(committed);
          return {
            accepted: true,
            committed: cloneValue(committed),
            revision: nextRev,
          };
        },
        epoch: effectiveEpoch,
        grant: effectiveGrant,
        lens,
        principal,
        resolvedRoom,
        source: effectiveSource,
        steps: rebasedSteps,
      },
    };
  }

  admit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): ServerAdmissionResult {
    const prep = this.buildAdmitPlan(envelope, options);
    if (prep.kind === 'done') return prep.result;
    const { plan } = prep;
    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    if (this.admitHook) {
      const raw = this.admitHook({
        after: plan.after,
        before: plan.before,
        change: envelope,
        envelope,
        epoch: plan.epoch,
        grant: plan.grant,
        lens: plan.lens,
        principal: plan.principal,
        revision: this.revision,
        room: plan.resolvedRoom,
        source: plan.source,
        steps: plan.steps,
        version: this.revision + 1,
        writer: envelope.actorId,
      });
      if (isThenable(raw)) {
        return {
          accepted: false,
          reason: 'async-admit-requires-admitAsync',
          revision: this.revision,
        };
      }
      const checked = validateAdmitDecisionShape(raw, this.revision);
      if (!checked.allow) return checked.result;
      ({ entryMeta } = checked);
    }
    return plan.commit(entryMeta);
  }

  /** Serialized async admission supporting Promise-returning admit hooks without race conditions. */
  admitAsync(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): Promise<ServerAdmissionResult> {
    const run = async (): Promise<ServerAdmissionResult> => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const startRev = this.revision;
        const prep = this.buildAdmitPlan(envelope, options);
        if (prep.kind === 'done') return prep.result;
        const { plan } = prep;
        let entryMeta: Readonly<Record<string, unknown>> | undefined;
        if (this.admitHook) {
          const raw = await this.admitHook({
            after: plan.after,
            before: plan.before,
            change: envelope,
            envelope,
            epoch: plan.epoch,
            grant: plan.grant,
            lens: plan.lens,
            principal: plan.principal,
            revision: startRev,
            room: plan.resolvedRoom,
            source: plan.source,
            steps: plan.steps,
            version: startRev + 1,
            writer: envelope.actorId,
          });
          const checked = validateAdmitDecisionShape(raw, this.revision);
          if (!checked.allow) return checked.result;
          ({ entryMeta } = checked);
        }
        // If a synchronous admit() intervened during await, rebuild the entire plan cleanly.
        if (this.revision !== startRev) continue;
        return plan.commit(entryMeta);
      }
      return {
        accepted: false,
        reason: 'admit-contention-retry-exhausted',
        revision: this.revision,
      };
    };

    const task = this.admitQueue.then(run);
    this.admitQueue = task.then(
      () => {},
      () => {}
    );
    return task;
  }
}
