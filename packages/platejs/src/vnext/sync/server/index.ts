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

const SUGGEST_RECORD_COLLECTIONS = new Set([
  'authored-contexts',
  'authored-events',
  'authored-meta',
  'authored-reserves',
  'suggestions',
]);

const SUGGEST_DECIDE_COLLECTIONS = new Set([
  'authored-landed',
  'authored-verdicts',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateSuggestStep(
  step: Step,
  principal: string,
  grant: SyncGrant,
  value: DocumentValue
): string | null {
  if (step.kind === 'setSelection') return null;
  if (step.kind !== 'recordOp') return 'suggest-grant-direct-edit-denied';

  if (SUGGEST_DECIDE_COLLECTIONS.has(step.collection)) {
    return grant.decide === true ? null : 'suggest-grant-decide-required';
  }
  if (!SUGGEST_RECORD_COLLECTIONS.has(step.collection)) {
    return 'suggest-grant-direct-edit-denied';
  }

  const existing = value.records?.[step.collection]?.[step.id];
  const existingAuthor =
    isPlainRecord(existing) && typeof existing.authorId === 'string'
      ? existing.authorId
      : undefined;

  if (
    existingAuthor !== undefined &&
    existingAuthor !== principal &&
    grant.decide !== true
  ) {
    return 'suggest-grant-author-mismatch';
  }

  if (step.next !== undefined) {
    if (
      step.collection === 'suggestions' ||
      step.collection === 'authored-events'
    ) {
      if (!isPlainRecord(step.next) || typeof step.next.authorId !== 'string') {
        return 'suggest-grant-author-mismatch';
      }
      if (existingAuthor === undefined) {
        if (step.next.authorId !== principal) {
          return 'suggest-grant-author-mismatch';
        }
      } else if (step.next.authorId !== existingAuthor) {
        return 'suggest-grant-author-mismatch';
      }
      if (
        step.next.status !== undefined &&
        step.next.status !== 'pending' &&
        grant.decide !== true
      ) {
        return 'suggest-grant-decide-required';
      }
    } else if (
      isPlainRecord(step.next) &&
      typeof step.next.authorId === 'string' &&
      step.next.authorId !== principal &&
      grant.decide !== true
    ) {
      return 'suggest-grant-author-mismatch';
    }
  }

  return null;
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
  private admitQueue: Promise<unknown> = Promise.resolve();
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
      for (const rawEnv of options.initialLog) {
        const env: WireEnvelopeV4 =
          rawEnv &&
          typeof rawEnv === 'object' &&
          (rawEnv as { wireVersion?: unknown }).wireVersion === 4
            ? { ...(rawEnv as unknown as WireEnvelopeV4), version: 4 }
            : (rawEnv as WireEnvelopeV4);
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

    if (
      this.lensResolver &&
      options?.grant === undefined &&
      options?.lens === undefined
    ) {
      return {
        ok: false,
        result: {
          accepted: false,
          reason: 'missing-grant-for-lens',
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
    grant: SyncGrant | undefined,
    principal: string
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

    if (grant?.access === 'suggest') {
      for (const step of validatedSteps) {
        const err = validateSuggestStep(step, principal, grant, this.value);
        if (err) {
          return {
            ok: false,
            result: {
              accepted: false,
              reason: err,
              revision: this.revision,
            },
          };
        }
      }
    }

    const rebasedSteps = this.rebasePipelinedPlaintext(
      envelope,
      validatedSteps
    );

    if (grant?.access === 'suggest') {
      for (const step of rebasedSteps) {
        const err = validateSuggestStep(step, principal, grant, this.value);
        if (err) {
          return {
            ok: false,
            result: {
              accepted: false,
              reason: err,
              revision: this.revision,
            },
          };
        }
      }
    }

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

  private commitEncrypted(
    envelope: WireEnvelopeV4,
    entryMeta?: Readonly<Record<string, unknown>>
  ): ServerAdmissionResult {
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
  }

  private prepareAdmissionPlan(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ):
    | { readonly kind: 'reject'; readonly result: ServerAdmissionResult }
    | {
        readonly ctx: SyncAdmitContext;
        readonly existing: WireEnvelopeV4;
        readonly kind: 'dedup';
      }
    | {
        readonly ctx: SyncAdmitContext;
        readonly kind: 'read-only';
      }
    | {
        readonly ctx: SyncAdmitContext;
        readonly kind: 'encrypted';
      }
    | {
        readonly cand: {
          readonly nextValue: DocumentValue;
          readonly rebasedSteps: readonly Step[];
          readonly validatedSteps: readonly Step[];
        };
        readonly ctx: SyncAdmitContext;
        readonly kind: 'plaintext';
        readonly lens: EditorLensPort | null;
        readonly principal: string;
      } {
    const pre = this.preflightAdmit(envelope, options);
    if (!pre.ok) return { kind: 'reject', result: pre.result };
    const { encrypted, existing, grant, lens, principal, resolvedRoom } = pre;

    if (grant?.access === 'read') {
      return {
        ctx: {
          after: cloneValue(this.value),
          before: cloneValue(this.value),
          envelope,
          grant,
          lens,
          principal,
          revision: this.revision,
          room: resolvedRoom,
          steps: [],
        },
        kind: 'read-only',
      };
    }

    if (lens?.readOnly) {
      return {
        kind: 'reject',
        result: {
          accepted: false,
          reason: `lens-read-only:${lens.name}`,
          revision: this.revision,
        },
      };
    }

    if (existing) {
      return {
        ctx: {
          after: cloneValue(this.value),
          before: cloneValue(this.value),
          envelope,
          grant,
          lens,
          principal,
          revision: this.revision,
          room: resolvedRoom,
          steps: existing.steps,
        },
        existing,
        kind: 'dedup',
      };
    }

    if (this.encryptedMode !== null && this.encryptedMode !== encrypted) {
      return {
        kind: 'reject',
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
          kind: 'reject',
          result: {
            accepted: false,
            reason: 'suggest-grant-e2ee-denied',
            revision: this.revision,
          },
        };
      }
      if (lens !== null) {
        return {
          kind: 'reject',
          result: {
            accepted: false,
            reason: 'e2ee-denied-under-lens',
            revision: this.revision,
          },
        };
      }
      return {
        ctx: {
          after: cloneValue(this.value),
          before: cloneValue(this.value),
          envelope,
          grant,
          lens,
          principal,
          revision: this.revision,
          room: resolvedRoom,
          steps: [],
        },
        kind: 'encrypted',
      };
    }

    const cand = this.preparePlaintextCandidate(envelope, grant, principal);
    if (!cand.ok) return { kind: 'reject', result: cand.result };

    return {
      cand,
      ctx: {
        after: cloneValue(cand.nextValue),
        before: cloneValue(this.value),
        envelope,
        grant,
        lens,
        principal,
        revision: this.revision,
        room: resolvedRoom,
        steps: cand.rebasedSteps,
      },
      kind: 'plaintext',
      lens,
      principal,
    };
  }

  private finalizeAdmissionPlan(
    plan: Exclude<
      ReturnType<SyncServerRoom['prepareAdmissionPlan']>,
      { readonly kind: 'reject' }
    >,
    envelope: WireEnvelopeV4,
    entryMeta?: Readonly<Record<string, unknown>>
  ): ServerAdmissionResult {
    switch (plan.kind) {
      case 'read-only': {
        return {
          accepted: false,
          reason: 'read-only-grant',
          revision: this.revision,
        };
      }
      case 'dedup': {
        return {
          accepted: true,
          committed: cloneValue(plan.existing),
          revision: plan.existing.revision ?? this.revision,
        };
      }
      case 'encrypted': {
        return this.commitEncrypted(envelope, entryMeta);
      }
      case 'plaintext': {
        return this.commitPlaintext(
          envelope,
          plan.cand.validatedSteps,
          plan.cand.rebasedSteps,
          plan.cand.nextValue,
          plan.lens,
          plan.principal,
          entryMeta
        );
      }
      default: {
        return {
          accepted: false,
          reason: 'invalid-admission-plan',
          revision: this.revision,
        };
      }
    }
  }

  admit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): ServerAdmissionResult {
    const plan = this.prepareAdmissionPlan(envelope, options);
    if (plan.kind === 'reject') return plan.result;
    const hookRes = this.evaluateSyncAdmitHook(plan.ctx);
    if (!hookRes.allow) return hookRes.result;
    return this.finalizeAdmissionPlan(plan, envelope, hookRes.entryMeta);
  }

  private async admitAsyncSerialized(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): Promise<ServerAdmissionResult> {
    const maxAttempts = 4;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const startRevision = this.revision;
      const plan = this.prepareAdmissionPlan(envelope, options);
      if (plan.kind === 'reject') return plan.result;
      const hookRes = await this.evaluateAsyncAdmitHook(plan.ctx);
      if (!hookRes.allow) return hookRes.result;
      // If a synchronous admit() raced while awaiting admitHook, re-evaluate against live state.
      if (
        this.revision !== startRevision &&
        (plan.kind === 'plaintext' || plan.kind === 'encrypted')
      ) {
        continue;
      }
      return this.finalizeAdmissionPlan(plan, envelope, hookRes.entryMeta);
    }
    return {
      accepted: false,
      reason: 'admit-concurrency-conflict',
      revision: this.revision,
    };
  }

  /** Async admission supporting Promise-returning admit hooks (e.g. policy/audit pipelines). */
  admitAsync(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): Promise<ServerAdmissionResult> {
    const run = () => this.admitAsyncSerialized(envelope, options);
    const next = this.admitQueue.then(run, run);
    this.admitQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
