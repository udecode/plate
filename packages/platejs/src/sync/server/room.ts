import {
  applyStepsToValue,
  cloneValue,
  type CompiledSchema,
  type DocumentValue,
  type EditorLensPort,
  sameValue,
  type Step,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { decisionRepairs } from '../../core/element-ids';
import { getOrInit } from '../../core/plugin-utils';
import { validateRecordSets } from '../../core/schema';
import { isNonNegativeSafeInt } from '../../core/step-validate';
import { createAsyncQueue } from '../e2ee/utf8';
import {
  isEncryptedEnvelope,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../wire';
import {
  rebasePipelinedPlaintextSteps,
  type SymmetricCorrectionFn,
} from './rebase';
import {
  isPreservedStructuralLensReason,
  isStepBlockedByVisibleRange,
  redactWireEnvelope,
  validateAdmitDecisionShape,
  validateEnvelopeHeader,
  validateInitialLogEntry,
} from './room-guards';
import { areSuggestStepsAllowed, getServerDigitizations } from './room-suggest';
import {
  isThenable,
  isValidAccess,
  type PersistedSyncRoomState,
  type SyncAdmitCallOptions,
  type SyncAdmitHook,
  type SyncAdmitResult,
  type SyncGrant,
  type SyncLensContext,
  type SyncServerRoomOptions,
} from './types';

const DEFAULT_MAX_LOG_SIZE = 10_000;

interface PreparedAdmitPlan {
  readonly after: DocumentValue;
  readonly before: DocumentValue;
  readonly commit: (
    entryMeta?: Readonly<Record<string, unknown>>
  ) => SyncAdmitResult;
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
  private readonly correctFn?: SymmetricCorrectionFn;
  private readonly defaultEpoch: string;
  private encryptedMode: boolean | null;
  private readonly enqueueAdmit = createAsyncQueue();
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
  private readonly schema?: CompiledSchema;
  private readonly seenByActor = new Map<string, Map<number, WireEnvelopeV4>>();
  private value: DocumentValue;

  constructor(
    initialValue: DocumentValue,
    options?: SyncServerRoomOptions,
    schema?: CompiledSchema
  ) {
    validateRecordSets(initialValue.records, schema?.validateRecord);
    this.schema = schema;
    this.value = cloneDocument(initialValue);
    this.admitHook = options?.admit;
    this.correctFn = options?.correct;
    this.defaultEpoch = options?.epoch ?? 'epoch-1';
    this.lensResolver = options?.lens;
    this.roomName = options?.room;
    const initRev = options?.initialRevision ?? 0;
    if (!isNonNegativeSafeInt(initRev)) {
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
        validateInitialLogEntry(env, lastRev, seenInit);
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
        if (envRev > this.revision) {
          if (envRev !== this.revision + 1) {
            throw new TypeError(
              `Non-contiguous initialLog revision ${envRev}: expected ${this.revision + 1}`
            );
          }
          if (!encrypted && cloned.steps.length > 0) {
            this.value = applyStepsToValue(this.value, cloned.steps);
          }
          this.revision = envRev;
        }
        this.recordCommitted(cloned);
      }

      // Compute minLogRevision strictly from the contiguous suffix reaching this.revision
      // so gaps in initialLog never allow silent rebasing across missing revisions.
      const active = this.activeLogSlice();
      let expectedRev = this.revision;
      for (let i = active.length - 1; i >= 0; i -= 1) {
        if (active[i].revision === expectedRev && expectedRev > 0) {
          expectedRev -= 1;
        } else {
          break;
        }
      }
      this.minLogRevision = expectedRev + 1;
    }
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
    getOrInit(this.seenByActor, committed.actorId, () => new Map()).set(
      committed.clientSeq,
      committed
    );

    while (this.activeLogLength() > this.maxLogSize) {
      const evicted = this.log[this.logHead];
      this.log[this.logHead] = undefined;
      this.logHead += 1;
      if (evicted) {
        const map = this.seenByActor.get(evicted.actorId);
        if (map) {
          map.delete(evicted.clientSeq);
          if (!map.size) this.seenByActor.delete(evicted.actorId);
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

  getNextClientSeqForActor(actorId: string): number {
    const actorMap = this.seenByActor.get(actorId);
    if (!actorMap?.size) return 1;
    let maxSeq = 0;
    for (const seq of actorMap.keys()) {
      if (seq > maxSeq) maxSeq = seq;
    }
    return maxSeq + 1;
  }

  getPersistedState(): PersistedSyncRoomState {
    return {
      log: cloneValue(this.activeLogSlice()),
      revision: this.revision,
      value: cloneDocument(this.value),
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
    if (!isValidAccess(grant.access)) return 'invalid-grant-access';
    if (grant.expiresAt !== undefined) {
      const now = options?.now ?? Date.now();
      if (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt) {
        return 'grant-expired';
      }
    }
    const expectedRoom = this.roomName ?? options?.room;
    if (
      grant.room !== undefined &&
      expectedRoom &&
      grant.room !== expectedRoom
    ) {
      return 'room-mismatch';
    }
    return null;
  }

  private resolveLens(
    options?: SyncAdmitCallOptions
  ):
    | { readonly lens: EditorLensPort | null; readonly ok: true }
    | { readonly ok: false; readonly reason: string } {
    if (!this.lensResolver) return { lens: options?.lens ?? null, ok: true };
    if (!options?.grant) return { ok: false, reason: 'grant-required' };
    try {
      return {
        lens: this.lensResolver(options.grant, {
          room: this.roomName ?? options.room,
        }),
        ok: true,
      };
    } catch {
      return { ok: false, reason: 'lens-resolution-failed' };
    }
  }

  getRawSnapshot(): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    return { revision: this.revision, value: cloneDocument(this.value) };
  }

  getSnapshot(options?: SyncAdmitCallOptions): {
    readonly revision: number;
    readonly value: DocumentValue;
  } {
    const empty = () => ({ revision: this.revision, value: { children: [] } });
    if (this.validateGrantScope(options) !== null) return empty();
    const resolved = this.resolveLens(options);
    if (!resolved.ok) return empty();
    const cloned = cloneDocument(this.value);
    if (!resolved.lens) return { revision: this.revision, value: cloned };
    try {
      return {
        revision: this.revision,
        value: resolved.lens.projectValue(cloned),
      };
    } catch {
      return empty();
    }
  }

  getEnvelopesSince(
    sinceRevision: number,
    options?: SyncAdmitCallOptions
  ): readonly WireEnvelopeV4[] {
    if (
      !Number.isSafeInteger(sinceRevision) ||
      this.validateGrantScope(options) !== null
    ) {
      return [];
    }
    const resolved = this.resolveLens(options);
    if (!resolved.ok || resolved.lens !== null) return [];
    return cloneValue(
      this.activeLogSlice().filter((e) => (e.revision ?? 0) > sinceRevision)
    );
  }

  private commitEnvelope(
    encrypted: boolean,
    nextValue: DocumentValue | null,
    committed: WireEnvelopeV4
  ): SyncAdmitResult {
    if (this.encryptedMode === null) this.encryptedMode = encrypted;
    if (nextValue) this.value = nextValue;
    this.revision = committed.revision as number;
    this.recordCommitted(committed);
    return {
      accepted: true,
      committed: cloneValue(committed),
      revision: this.revision,
    };
  }

  private buildAdmitPlan(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ):
    | { readonly kind: 'done'; readonly result: SyncAdmitResult }
    | { readonly kind: 'plan'; readonly plan: PreparedAdmitPlan } {
    const reject = (reason: string) => ({
      kind: 'done' as const,
      result: { accepted: false, reason, revision: this.revision },
    });

    const headerErr = validateEnvelopeHeader(envelope, true, this.revision);
    if (headerErr) return reject(headerErr);
    const grantScopeErr = this.validateGrantScope(options);
    if (grantScopeErr) return reject(grantScopeErr);
    const lensResolved = this.resolveLens(options);
    if (!lensResolved.ok) return reject(lensResolved.reason);
    const { lens } = lensResolved;

    const grant = options?.grant;
    const resolvedRoom = this.roomName ?? options?.room ?? grant?.room ?? '';
    const principal = options?.principal ?? grant?.actor ?? envelope.actorId;
    const effectiveEpoch = options?.epoch ?? this.defaultEpoch;
    const effectiveSource = options?.source ?? 'peer';
    const effectiveGrant: SyncGrant = grant ?? {
      access: 'edit',
      actor: principal,
    };

    if (
      (options?.actorId !== undefined &&
        options.actorId !== envelope.actorId) ||
      (grant && grant.actor !== envelope.actorId)
    ) {
      return reject('actor-mismatch');
    }

    const makePlan = (
      after: DocumentValue,
      before: DocumentValue,
      steps: readonly Step[],
      commit: PreparedAdmitPlan['commit']
    ) => ({
      kind: 'plan' as const,
      plan: {
        after,
        before,
        commit,
        epoch: effectiveEpoch,
        grant: effectiveGrant,
        lens,
        principal,
        resolvedRoom,
        source: effectiveSource,
        steps,
      },
    });

    if (grant?.access === 'read') {
      const snap = cloneDocument(this.value);
      return makePlan(snap, snap, [], () => ({
        accepted: false,
        reason: 'read-only-grant',
        revision: this.revision,
      }));
    }
    if (lens?.readOnly) return reject(`lens-read-only:${lens.name}`);

    const existing = this.seenByActor
      .get(envelope.actorId)
      ?.get(envelope.clientSeq);
    if (existing) {
      const existingEncrypted = isEncryptedEnvelope(existing);
      if (existingEncrypted !== isEncryptedEnvelope(envelope)) {
        return reject('client-seq-conflict');
      }
      if (existingEncrypted) {
        if (existing.encryptedPayload !== envelope.encryptedPayload) {
          return reject('client-seq-conflict');
        }
      } else {
        let incomingSteps: readonly Step[];
        try {
          incomingSteps = validateWireSteps(envelope.steps);
        } catch (error) {
          return reject(
            error instanceof Error ? error.message : 'invalid-wire-steps'
          );
        }
        const baselineSteps = existing.originalSteps ?? existing.steps;
        if (
          !sameValue(baselineSteps, incomingSteps) &&
          !sameValue(existing.steps, incomingSteps)
        ) {
          return reject('client-seq-conflict');
        }
      }
      const restricted = lens !== null || grant?.access === 'suggest';
      const snap = cloneDocument(this.value);
      return makePlan(snap, snap, restricted ? [] : existing.steps, () => ({
        accepted: true,
        committed: restricted
          ? redactWireEnvelope(existing, 'self-ack-stripped')
          : cloneValue(existing),
        deduplicated: true,
        revision: existing.revision ?? this.revision,
      }));
    }

    const encrypted = isEncryptedEnvelope(envelope);
    if (this.encryptedMode !== null && this.encryptedMode !== encrypted) {
      return reject(
        this.encryptedMode
          ? 'plaintext-rejected-in-e2ee-room'
          : 'e2ee-rejected-in-plaintext-room'
      );
    }

    if (encrypted) {
      if (grant?.access === 'suggest') {
        return reject('suggest-grant-e2ee-denied');
      }
      if (lens !== null) return reject('e2ee-denied-under-lens');
      if (envelope.baseRevision !== this.revision) {
        return reject('e2ee-cas-conflict');
      }
      const snap = cloneDocument(this.value);
      return makePlan(snap, snap, [], (entryMeta) =>
        this.commitEnvelope(true, null, {
          actorId: envelope.actorId,
          baseRevision: envelope.baseRevision,
          clientSeq: envelope.clientSeq,
          encryptedPayload: envelope.encryptedPayload,
          ...(entryMeta && { entryMeta: cloneValue(entryMeta) }),
          revision: this.revision + 1,
          steps: [],
          timestamp: envelope.timestamp,
          version: 4,
        })
      );
    }

    const logFloor =
      this.activeLogLength() > 0 ? this.minLogRevision - 1 : this.revision;
    if (envelope.baseRevision < logFloor) {
      return reject('base-revision-compacted');
    }

    let validatedSteps: readonly Step[];
    try {
      validatedSteps = cloneValue(validateWireSteps(envelope.steps));
    } catch (error) {
      return reject(
        error instanceof Error ? error.message : 'invalid-wire-steps'
      );
    }

    const rebased = rebasePipelinedPlaintextSteps(
      this.activeLogSlice(),
      envelope,
      validatedSteps,
      this.revision,
      logFloor,
      this.correctFn ? { correct: this.correctFn } : undefined
    );
    if (!rebased.ok) return reject(rebased.reason);
    let rebasedSteps = rebased.steps;

    if (this.schema?.validateRecord) {
      try {
        for (const step of rebasedSteps) {
          if (step.kind === 'recordOp') {
            this.schema.validateRecord(step.collection, step.next);
          }
        }
      } catch {
        return reject(lens ? 'lens-write-denied' : 'invalid-record');
      }
    }
    const beforeClone = cloneDocument(this.value);

    const buildPlaintextCommitPlan = (nextValue: DocumentValue) =>
      makePlan(
        cloneDocument(nextValue),
        beforeClone,
        rebasedSteps,
        (entryMeta) =>
          this.commitEnvelope(false, nextValue, {
            actorId: envelope.actorId,
            baseRevision: this.revision,
            clientBaseRevision: envelope.baseRevision,
            clientSeq: envelope.clientSeq,
            ...(entryMeta && { entryMeta: cloneValue(entryMeta) }),
            originalSteps: validatedSteps,
            revision: this.revision + 1,
            steps: cloneValue(rebasedSteps),
            timestamp: envelope.timestamp,
            version: 4,
          })
      );

    const isSuggestDenied = (): boolean => {
      if (grant?.access !== 'suggest') return false;
      const proofs =
        effectiveSource === 'server'
          ? getServerDigitizations(envelope)
          : undefined;
      return (
        !areSuggestStepsAllowed(
          validatedSteps,
          grant,
          this.value,
          this.schema,
          proofs,
          lens
        ) ||
        !areSuggestStepsAllowed(
          rebasedSteps,
          grant,
          this.value,
          this.schema,
          proofs,
          lens
        )
      );
    };

    // Under a lens, enforce visible-block confinement BEFORE applying steps, never call
    // lens.checkWrite with after=beforeClone on apply failure, and run lens record checks
    // before suggest-grant authorship lookups to close plaintext and existence oracles.
    if (lens) {
      let nextValue: DocumentValue = beforeClone;
      try {
        for (const step of rebasedSteps) {
          if (isStepBlockedByVisibleRange(lens, nextValue, step)) {
            return reject('lens-write-denied');
          }
          nextValue = applyStepsToValue(nextValue, [step]);
        }
      } catch {
        return reject('lens-write-denied');
      }

      let writeCheck: { readonly allow: boolean; readonly reason?: string };
      try {
        writeCheck = lens.checkWrite({
          after: cloneDocument(nextValue),
          before: beforeClone,
          meta: { origin: 'sync:server', userId: principal },
          selectionAfter: null,
          selectionBefore: null,
          steps: rebasedSteps,
        });
      } catch {
        return reject('lens-check-failed');
      }
      if (!writeCheck || typeof writeCheck.allow !== 'boolean') {
        return reject('lens-check-failed');
      }
      if (!writeCheck.allow) {
        const reason = writeCheck.reason ?? 'lens-write-denied';
        return reject(
          reason.startsWith('lens-step-apply-failed') ||
            (lens.definition?.allowWrite !== undefined &&
              !isPreservedStructuralLensReason(reason))
            ? 'lens-write-denied'
            : reason
        );
      }
      if (isSuggestDenied()) return reject('suggest-grant-direct-edit-denied');
      return buildPlaintextCommitPlan(nextValue);
    }

    if (isSuggestDenied()) return reject('suggest-grant-direct-edit-denied');

    let nextValue: DocumentValue;
    try {
      nextValue = applyStepsToValue(this.value, rebasedSteps);
      if (this.schema) {
        const repairs = decisionRepairs(nextValue, rebasedSteps, this.schema);
        if (repairs.length) {
          nextValue = applyStepsToValue(nextValue, repairs);
          rebasedSteps = [...rebasedSteps, ...repairs];
        }
      }
    } catch (error) {
      return reject(error instanceof Error ? error.message : 'apply-failed');
    }

    return buildPlaintextCommitPlan(nextValue);
  }

  private buildAdmitHookContext(
    envelope: WireEnvelopeV4,
    plan: PreparedAdmitPlan,
    rev: number
  ) {
    return {
      after: plan.after,
      before: plan.before,
      change: {
        actorId: envelope.actorId,
        baseRevision: rev,
        clientSeq: envelope.clientSeq,
        ...(envelope.encryptedPayload !== undefined && {
          encryptedPayload: envelope.encryptedPayload,
        }),
        steps: plan.steps,
        timestamp: envelope.timestamp,
        version: 4 as const,
      },
      envelope,
      epoch: plan.epoch,
      grant: plan.grant,
      lens: plan.lens,
      principal: plan.principal,
      revision: rev,
      room: plan.resolvedRoom,
      source: plan.source,
      steps: plan.steps,
      version: rev + 1,
      writer: envelope.actorId,
    };
  }

  admit(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ): SyncAdmitResult {
    const startRev = this.revision;
    const prep = this.buildAdmitPlan(envelope, options);
    if (prep.kind === 'done') return prep.result;
    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    if (this.admitHook) {
      const raw = this.admitHook(
        this.buildAdmitHookContext(envelope, prep.plan, this.revision)
      );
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
    return this.revision !== startRev
      ? { accepted: false, reason: 'admit-contention', revision: this.revision }
      : prep.plan.commit(entryMeta);
  }

  /** Serialized async admission supporting Promise-returning admit hooks without race conditions. */
  admitAsync(
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions,
    validateBeforeCommit?: () => string | null
  ): Promise<SyncAdmitResult> {
    return this.enqueueAdmit(async (): Promise<SyncAdmitResult> => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const startRev = this.revision;
        const prep = this.buildAdmitPlan(envelope, options);
        if (prep.kind === 'done') return prep.result;
        let entryMeta: Readonly<Record<string, unknown>> | undefined;
        if (this.admitHook) {
          const raw = await this.admitHook(
            this.buildAdmitHookContext(envelope, prep.plan, startRev)
          );
          const checked = validateAdmitDecisionShape(raw, this.revision);
          if (!checked.allow) return checked.result;
          ({ entryMeta } = checked);
        }
        if (this.revision !== startRev) continue;
        const invalidReason =
          this.validateGrantScope(options) ?? validateBeforeCommit?.() ?? null;
        if (invalidReason !== null) {
          return {
            accepted: false,
            reason: invalidReason,
            revision: this.revision,
          };
        }
        return prep.plan.commit(entryMeta);
      }
      return {
        accepted: false,
        reason: 'admit-contention-retry-exhausted',
        revision: this.revision,
      };
    });
  }
}
