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
  SyncServerRoomOptions,
};

const DEFAULT_MAX_LOG_SIZE = 10_000;

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isSuggestAllowedStep(step: Step): boolean {
  if (step.kind === 'setSelection') return true;
  if (step.kind === 'recordOp') {
    return (
      step.collection === 'suggestions' ||
      step.collection.startsWith('authored-')
    );
  }
  return false;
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

/**
 * Authoritative room state machine enforcing monotonic revisions, bounded
 * actor/clientSeq deduplication, compacted-log floor, grant/room/lens
 * confinement, explicit plaintext vs E2EE mode, and pipelined OT rebase.
 */
export class SyncServerRoom {
  private readonly admitHook?: SyncAdmitHook;
  private encryptedMode: boolean | null;
  private readonly lensResolver?: (
    grant: SyncGrant,
    ctx: SyncLensContext
  ) => EditorLensPort | null;
  private log: WireEnvelopeV4[] = [];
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
    this.lensResolver = options?.lens;
    this.roomName = options?.room;
    this.revision = options?.initialRevision ?? 0;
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
      for (const env of options.initialLog) {
        this.validateInitialLogEntry(env);
        const cloned = cloneValue(env);
        const envRev = cloned.revision ?? 0;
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

  private validateInitialLogEntry(env: WireEnvelopeV4): void {
    if (!env || typeof env !== 'object' || env.version !== 4) {
      throw new TypeError('Invalid initialLog entry: expected WireEnvelopeV4');
    }
    if (typeof env.actorId !== 'string' || env.actorId.length === 0) {
      throw new TypeError('Invalid initialLog entry: missing actorId');
    }
    if (
      typeof env.clientSeq !== 'number' ||
      !Number.isSafeInteger(env.clientSeq) ||
      env.clientSeq <= 0
    ) {
      throw new TypeError('Invalid initialLog entry: invalid clientSeq');
    }
    if (
      typeof env.baseRevision !== 'number' ||
      !Number.isSafeInteger(env.baseRevision) ||
      env.baseRevision < 0
    ) {
      throw new TypeError('Invalid initialLog entry: invalid baseRevision');
    }
    if (
      typeof env.timestamp !== 'number' ||
      !Number.isFinite(env.timestamp) ||
      env.timestamp < 0
    ) {
      throw new TypeError('Invalid initialLog entry: invalid timestamp');
    }
    if (
      env.revision !== undefined &&
      (!Number.isSafeInteger(env.revision) || env.revision < 0)
    ) {
      throw new TypeError('Invalid initialLog entry: invalid revision');
    }
    if (!isEncryptedEnvelope(env)) {
      validateWireSteps(env.steps);
    }
  }

  private activeLogLength(): number {
    return this.log.length - this.logHead;
  }

  private activeLogSlice(): WireEnvelopeV4[] {
    return this.logHead === 0 ? this.log : this.log.slice(this.logHead);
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
      this.logHead += 1;
      if (evicted) {
        const map = this.seenByActor.get(evicted.actorId);
        if (map) {
          map.delete(evicted.clientSeq);
          if (map.size === 0) {
            this.seenByActor.delete(evicted.actorId);
          }
        }
      }
    }
    if (this.logHead > 1024 && this.logHead * 2 >= this.log.length) {
      this.log = this.log.slice(this.logHead);
      this.logHead = 0;
    }
    if (this.activeLogLength() > 0) {
      const firstRev = this.log[this.logHead]?.revision ?? 1;
      if (firstRev > this.minLogRevision) this.minLogRevision = firstRev;
    }
  }

  private rebasePipelinedPlaintext(
    envelope: WireEnvelopeV4,
    incomingSteps: readonly Step[]
  ): readonly Step[] {
    return rebasePipelinedPlaintextSteps(
      this.activeLogSlice(),
      envelope,
      incomingSteps
    );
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
    const grant = options?.grant;
    if (!grant) return null;
    if (grant.expiresAt !== undefined) {
      const now = options?.now ?? Date.now();
      if (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
        return 'grant-expired';
      }
    }
    const expectedRoom = options?.room ?? this.roomName;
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
        room: options.room ?? this.roomName,
      });
    }
    return null;
  }

  getSnapshot(options?: SyncAdmitCallOptions): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    if (this.validateGrantScope(options) !== null) {
      return {
        revision: this.revision,
        value: { children: [] },
      };
    }
    if (
      this.lensResolver &&
      options?.grant === undefined &&
      options?.lens === undefined
    ) {
      return {
        revision: this.revision,
        value: { children: [] },
      };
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
    const lens = this.resolveLens(options);
    if (lens) {
      // Never leak raw unredacted steps/originalSteps past a configured lens
      return [];
    }
    return cloneValue(
      this.activeLogSlice().filter((e) => (e.revision ?? 0) > sinceRevision)
    );
  }

  private preflightAdmit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ):
    | { readonly ok: false; readonly result: ServerAdmissionResult }
    | {
        readonly encrypted: boolean;
        readonly existing?: WireEnvelopeV4;
        readonly grant?: SyncGrant;
        readonly lens: EditorLensPort | null;
        readonly ok: true;
        readonly principal: string;
        readonly resolvedRoom: string;
      } {
    if (!envelope || typeof envelope !== 'object') {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'invalid-envelope',
          revision: this.revision,
        },
      };
    }
    if (envelope.version !== 4) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'unsupported-wire-version',
          revision: this.revision,
        },
      };
    }
    if (typeof envelope.actorId !== 'string' || envelope.actorId.length === 0) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'invalid-actor-id',
          revision: this.revision,
        },
      };
    }
    if (
      typeof envelope.clientSeq !== 'number' ||
      !Number.isSafeInteger(envelope.clientSeq) ||
      envelope.clientSeq <= 0
    ) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'invalid-client-seq',
          revision: this.revision,
        },
      };
    }
    if (
      typeof envelope.timestamp !== 'number' ||
      !Number.isFinite(envelope.timestamp) ||
      envelope.timestamp < 0
    ) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'invalid-timestamp',
          revision: this.revision,
        },
      };
    }
    if (
      typeof envelope.baseRevision !== 'number' ||
      !Number.isSafeInteger(envelope.baseRevision) ||
      envelope.baseRevision < 0 ||
      envelope.baseRevision > this.revision
    ) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'invalid-base-revision',
          revision: this.revision,
        },
      };
    }

    const grantScopeErr = this.validateGrantScope(options);
    if (grantScopeErr) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: grantScopeErr,
          revision: this.revision,
        },
      };
    }

    const grant = options?.grant;
    const resolvedRoom = options?.room ?? this.roomName ?? grant?.room ?? '';
    const principal = grant?.actor ?? envelope.actorId;

    if (grant && grant.actor !== envelope.actorId) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'actor-mismatch',
          revision: this.revision,
        },
      };
    }

    const lens = this.resolveLens(options);

    const hasEncProp =
      Object.hasOwn(envelope, 'encryptedPayload') &&
      envelope.encryptedPayload !== undefined;
    if (
      hasEncProp &&
      (typeof envelope.encryptedPayload !== 'string' ||
        envelope.encryptedPayload.length === 0)
    ) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'invalid-encrypted-payload',
          revision: this.revision,
        },
      };
    }

    const existing = this.seenByActor
      .get(envelope.actorId)
      ?.get(envelope.clientSeq);

    return {
      encrypted: hasEncProp,
      existing,
      grant,
      lens,
      ok: true,
      principal,
      resolvedRoom,
    };
  }

  private evaluateSyncAdmitHook(ctx: SyncAdmitContext):
    | {
        readonly allow: true;
        readonly entryMeta?: Readonly<Record<string, unknown>>;
      }
    | { readonly allow: false; readonly result: ServerAdmissionResult } {
    if (!this.admitHook) return { allow: true };
    const raw = this.admitHook(ctx);
    if (isThenable(raw)) {
      return {
        allow: false,
        result: {
          accepted: false,
          reason: 'async-admit-requires-admitAsync',
          revision: this.revision,
        },
      };
    }
    if (!raw || typeof raw !== 'object' || typeof raw.allow !== 'boolean') {
      return {
        allow: false,
        result: {
          accepted: false,
          reason: 'invalid-admit-decision',
          revision: this.revision,
        },
      };
    }
    if (!raw.allow) {
      return { allow: false, result: decisionRejection(raw, this.revision) };
    }
    return { allow: true, entryMeta: raw.entryMeta };
  }

  private async evaluateAsyncAdmitHook(ctx: SyncAdmitContext): Promise<
    | {
        readonly allow: true;
        readonly entryMeta?: Readonly<Record<string, unknown>>;
      }
    | { readonly allow: false; readonly result: ServerAdmissionResult }
  > {
    if (!this.admitHook) return { allow: true };
    const raw = await this.admitHook(ctx);
    if (!raw || typeof raw !== 'object' || typeof raw.allow !== 'boolean') {
      return {
        allow: false,
        result: {
          accepted: false,
          reason: 'invalid-admit-decision',
          revision: this.revision,
        },
      };
    }
    if (!raw.allow) {
      return { allow: false, result: decisionRejection(raw, this.revision) };
    }
    return { allow: true, entryMeta: raw.entryMeta };
  }

  private preparePlaintextCandidate(
    envelope: WireEnvelopeV4,
    grant: SyncGrant | undefined
  ):
    | { readonly ok: false; readonly result: ServerAdmissionResult }
    | {
        readonly nextValue: DocumentValue;
        readonly ok: true;
        readonly rebasedSteps: readonly Step[];
        readonly validatedSteps: readonly Step[];
      } {
    if (envelope.baseRevision < this.revision) {
      const logFloor =
        this.activeLogLength() > 0 ? this.minLogRevision - 1 : this.revision;
      if (envelope.baseRevision < logFloor) {
        return {
          ok: false,
          result: {
            accepted: false,
            reason: 'base-revision-compacted',
            revision: this.revision,
          },
        };
      }
    }

    let validatedSteps: readonly Step[];
    try {
      validatedSteps = cloneValue(validateWireSteps(envelope.steps));
    } catch (error) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: error instanceof Error ? error.message : 'invalid-wire-steps',
          revision: this.revision,
        },
      };
    }

    if (
      grant?.access === 'suggest' &&
      validatedSteps.some((s) => !isSuggestAllowedStep(s))
    ) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'suggest-grant-direct-edit-denied',
          revision: this.revision,
        },
      };
    }

    const rebasedSteps = this.rebasePipelinedPlaintext(
      envelope,
      validatedSteps
    );

    let nextValue: DocumentValue;
    try {
      nextValue = applyStepsToValue(this.value, rebasedSteps);
    } catch (error) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: error instanceof Error ? error.message : 'apply-failed',
          revision: this.revision,
        },
      };
    }

    return { nextValue, ok: true, rebasedSteps, validatedSteps };
  }

  private commitPlaintext(
    envelope: WireEnvelopeV4,
    validatedSteps: readonly Step[],
    rebasedSteps: readonly Step[],
    nextValue: DocumentValue,
    lens: EditorLensPort | null,
    principal: string,
    entryMeta?: Readonly<Record<string, unknown>>
  ): ServerAdmissionResult {
    if (lens) {
      const writeCheck = lens.checkWrite({
        after: cloneValue(nextValue),
        before: cloneValue(this.value),
        meta: {
          origin: 'sync:server',
          userId: principal,
        },
        selectionAfter: null,
        selectionBefore: null,
        steps: rebasedSteps,
      });
      if (!writeCheck.allow) {
        return {
          accepted: false,
          reason: writeCheck.reason,
          revision: this.revision,
        };
      }
    }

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
  }

  admit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): ServerAdmissionResult {
    const pre = this.preflightAdmit(envelope, options);
    if (!pre.ok) return pre.result;
    const { encrypted, existing, grant, lens, principal, resolvedRoom } = pre;

    if (grant?.access === 'read') {
      const hookRes = this.evaluateSyncAdmitHook({
        after: cloneValue(this.value),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: [],
      });
      if (!hookRes.allow) return hookRes.result;
      return {
        accepted: false,
        reason: 'read-only-grant',
        revision: this.revision,
      };
    }

    if (lens?.readOnly) {
      return {
        accepted: false,
        reason: `lens-read-only:${lens.name}`,
        revision: this.revision,
      };
    }

    if (existing) {
      const hookRes = this.evaluateSyncAdmitHook({
        after: cloneValue(this.value),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: existing.steps,
      });
      if (!hookRes.allow) return hookRes.result;
      return {
        accepted: true,
        committed: cloneValue(existing),
        revision: existing.revision ?? this.revision,
      };
    }

    if (this.encryptedMode !== null && this.encryptedMode !== encrypted) {
      return {
        accepted: false,
        reason: this.encryptedMode
          ? 'plaintext-rejected-in-e2ee-room'
          : 'e2ee-rejected-in-plaintext-room',
        revision: this.revision,
      };
    }

    if (encrypted) {
      if (grant?.access === 'suggest') {
        return {
          accepted: false,
          reason: 'suggest-grant-e2ee-denied',
          revision: this.revision,
        };
      }
      const hookRes = this.evaluateSyncAdmitHook({
        after: cloneValue(this.value),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: [],
      });
      if (!hookRes.allow) return hookRes.result;
      if (envelope.baseRevision !== this.revision) {
        return {
          accepted: false,
          reason: 'e2ee-cas-conflict',
          revision: this.revision,
        };
      }
      if (this.encryptedMode === null) this.encryptedMode = true;
      const nextRev = this.revision + 1;
      const committed: WireEnvelopeV4 = {
        actorId: envelope.actorId,
        baseRevision: envelope.baseRevision,
        clientSeq: envelope.clientSeq,
        encryptedPayload: envelope.encryptedPayload,
        ...(hookRes.entryMeta
          ? { entryMeta: cloneValue(hookRes.entryMeta) }
          : {}),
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
    }

    const cand = this.preparePlaintextCandidate(envelope, grant);
    if (!cand.ok) return cand.result;

    const hookRes = this.evaluateSyncAdmitHook({
      after: cloneValue(cand.nextValue),
      before: cloneValue(this.value),
      envelope,
      grant,
      lens,
      principal,
      revision: this.revision,
      room: resolvedRoom,
      steps: cand.rebasedSteps,
    });
    if (!hookRes.allow) return hookRes.result;

    if (this.encryptedMode === null) this.encryptedMode = false;
    return this.commitPlaintext(
      envelope,
      cand.validatedSteps,
      cand.rebasedSteps,
      cand.nextValue,
      lens,
      principal,
      hookRes.entryMeta
    );
  }

  /** Async admission supporting Promise-returning admit hooks (e.g. policy/audit pipelines). */
  async admitAsync(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): Promise<ServerAdmissionResult> {
    const pre = this.preflightAdmit(envelope, options);
    if (!pre.ok) return pre.result;
    const { encrypted, existing, grant, lens, principal, resolvedRoom } = pre;

    if (grant?.access === 'read') {
      const hookRes = await this.evaluateAsyncAdmitHook({
        after: cloneValue(this.value),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: [],
      });
      if (!hookRes.allow) return hookRes.result;
      return {
        accepted: false,
        reason: 'read-only-grant',
        revision: this.revision,
      };
    }

    if (lens?.readOnly) {
      return {
        accepted: false,
        reason: `lens-read-only:${lens.name}`,
        revision: this.revision,
      };
    }

    if (existing) {
      const hookRes = await this.evaluateAsyncAdmitHook({
        after: cloneValue(this.value),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: existing.steps,
      });
      if (!hookRes.allow) return hookRes.result;
      return {
        accepted: true,
        committed: cloneValue(existing),
        revision: existing.revision ?? this.revision,
      };
    }

    if (this.encryptedMode !== null && this.encryptedMode !== encrypted) {
      return {
        accepted: false,
        reason: this.encryptedMode
          ? 'plaintext-rejected-in-e2ee-room'
          : 'e2ee-rejected-in-plaintext-room',
        revision: this.revision,
      };
    }

    if (encrypted) {
      if (grant?.access === 'suggest') {
        return {
          accepted: false,
          reason: 'suggest-grant-e2ee-denied',
          revision: this.revision,
        };
      }
      const hookRes = await this.evaluateAsyncAdmitHook({
        after: cloneValue(this.value),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: [],
      });
      if (!hookRes.allow) return hookRes.result;
      if (envelope.baseRevision !== this.revision) {
        return {
          accepted: false,
          reason: 'e2ee-cas-conflict',
          revision: this.revision,
        };
      }
      if (this.encryptedMode === null) this.encryptedMode = true;
      const nextRev = this.revision + 1;
      const committed: WireEnvelopeV4 = {
        actorId: envelope.actorId,
        baseRevision: envelope.baseRevision,
        clientSeq: envelope.clientSeq,
        encryptedPayload: envelope.encryptedPayload,
        ...(hookRes.entryMeta
          ? { entryMeta: cloneValue(hookRes.entryMeta) }
          : {}),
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
    }

    const cand = this.preparePlaintextCandidate(envelope, grant);
    if (!cand.ok) return cand.result;

    const hookRes = await this.evaluateAsyncAdmitHook({
      after: cloneValue(cand.nextValue),
      before: cloneValue(this.value),
      envelope,
      grant,
      lens,
      principal,
      revision: this.revision,
      room: resolvedRoom,
      steps: cand.rebasedSteps,
    });
    if (!hookRes.allow) return hookRes.result;

    // Re-check room revision in case another admit ran while awaiting admitHook
    const finalCand =
      cand.rebasedSteps.length > 0 && envelope.baseRevision <= this.revision
        ? this.preparePlaintextCandidate(envelope, grant)
        : cand;
    if (!finalCand.ok) return finalCand.result;

    if (this.encryptedMode === null) this.encryptedMode = false;
    return this.commitPlaintext(
      envelope,
      finalCand.validatedSteps,
      finalCand.rebasedSteps,
      finalCand.nextValue,
      lens,
      principal,
      hookRes.entryMeta
    );
  }
}
