import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  type Step,
} from '../../core';
import {
  transformStepLists,
  validateWireSteps,
  type WireEnvelopeV4,
} from '../protocol';

export interface ServerAdmissionResult {
  readonly accepted: boolean;
  readonly committed?: WireEnvelopeV4;
  readonly reason?: string;
  readonly revision: number;
}

export interface SyncServerRoomOptions {
  readonly authorize?: (envelope: WireEnvelopeV4) => boolean;
  readonly initialLog?: readonly WireEnvelopeV4[];
  readonly initialRevision?: number;
}

export interface PersistedSyncRoomState {
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly value: DocumentValue;
}

interface ActorCausalBridge {
  readonly baseRevision: number;
  readonly clientSeq: number;
  readonly committedRevision: number;
  readonly pendingDelta: readonly Step[];
}

/**
 * DOM-free & React-free authoritative sync server room log.
 * Validates wire envelopes, deduplicates (actorId, clientSeq), enforces CAS on
 * encrypted envelopes, rebases stale plaintext envelopes (including pipelined
 * multi-envelope offline queues per actor via durable causal bridges), and applies steps deterministically.
 */
export class SyncServerRoom {
  private readonly actorBridges = new Map<string, ActorCausalBridge>();
  private readonly authorize?: (envelope: WireEnvelopeV4) => boolean;
  private readonly log: WireEnvelopeV4[] = [];
  private revision = 0;
  private readonly seenByActor = new Map<string, WireEnvelopeV4>();
  private value: DocumentValue;

  constructor(initial: DocumentValue, options?: SyncServerRoomOptions) {
    this.value = cloneValue(initial);
    this.authorize = options?.authorize;
    const snapshotRevision =
      typeof options?.initialRevision === 'number' &&
      Number.isSafeInteger(options.initialRevision) &&
      options.initialRevision >= 0
        ? options.initialRevision
        : 0;
    this.revision = snapshotRevision;
    if (options?.initialLog) {
      const sortedLog = options.initialLog
        .slice()
        .sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0));
      for (const env of sortedLog) {
        const cloned = cloneValue(env);
        const dedupKey = `${cloned.actorId}:${cloned.clientSeq}`;
        if (this.seenByActor.has(dedupKey)) continue;
        const envRev = cloned.revision ?? this.revision + 1;
        // Replay WAL tail entries written after the persisted snapshot revision.
        if (
          envRev > snapshotRevision &&
          cloned.encryptedPayload === undefined
        ) {
          const validSteps = validateWireSteps(cloned.steps);
          this.value = applyStepsToValue(this.value, validSteps);
        }
        this.log.push(cloned);
        this.seenByActor.set(dedupKey, cloned);
        // Restore durable per-actor causal bridge so pipelined offline queues survive crash/restart.
        if (cloned.encryptedPayload === undefined) {
          const origBase = cloned.clientBaseRevision ?? cloned.baseRevision;
          const delta = cloned.bridgeDelta
            ? validateWireSteps(cloned.bridgeDelta)
            : [];
          this.actorBridges.set(cloned.actorId, {
            baseRevision: origBase,
            clientSeq: cloned.clientSeq,
            committedRevision: envRev,
            pendingDelta: cloneValue(delta),
          });
        }
        if (envRev > this.revision) {
          this.revision = envRev;
        }
      }
    }
  }

  getPersistedState(): PersistedSyncRoomState {
    return {
      log: cloneValue(this.log),
      revision: this.revision,
      value: cloneValue(this.value),
    };
  }

  getRevision(): number {
    return this.revision;
  }

  getSnapshot(): { readonly revision: number; readonly value: DocumentValue } {
    return { revision: this.revision, value: cloneValue(this.value) };
  }

  getEnvelopesSince(sinceRevision: number): readonly WireEnvelopeV4[] {
    if (!Number.isSafeInteger(sinceRevision)) return [];
    return this.log.filter((e) => (e.revision ?? 0) > sinceRevision);
  }

  admit(envelope: WireEnvelopeV4): ServerAdmissionResult {
    if (!envelope || typeof envelope !== 'object') {
      return {
        accepted: false,
        reason: 'invalid-envelope',
        revision: this.revision,
      };
    }
    if (envelope.version !== 4) {
      return {
        accepted: false,
        reason: 'unsupported-wire-version',
        revision: this.revision,
      };
    }
    if (typeof envelope.actorId !== 'string' || envelope.actorId.length === 0) {
      return {
        accepted: false,
        reason: 'invalid-actor-id',
        revision: this.revision,
      };
    }
    if (
      typeof envelope.clientSeq !== 'number' ||
      !Number.isSafeInteger(envelope.clientSeq) ||
      envelope.clientSeq < 0
    ) {
      return {
        accepted: false,
        reason: 'invalid-client-seq',
        revision: this.revision,
      };
    }
    if (
      typeof envelope.baseRevision !== 'number' ||
      !Number.isSafeInteger(envelope.baseRevision) ||
      envelope.baseRevision < 0 ||
      envelope.baseRevision > this.revision
    ) {
      return {
        accepted: false,
        reason: 'invalid-base-revision',
        revision: this.revision,
      };
    }
    if (this.authorize && !this.authorize(envelope)) {
      return {
        accepted: false,
        reason: 'unauthorized',
        revision: this.revision,
      };
    }

    const dedupKey = `${envelope.actorId}:${envelope.clientSeq}`;
    const existing = this.seenByActor.get(dedupKey);
    if (existing) {
      return {
        accepted: true,
        committed: existing,
        revision: existing.revision ?? this.revision,
      };
    }

    // Encrypted envelopes cannot be server-rebased; enforce strict compare-and-swap on baseRevision
    if (envelope.encryptedPayload !== undefined) {
      if (envelope.baseRevision !== this.revision) {
        return {
          accepted: false,
          reason: 'e2ee-revision-conflict',
          revision: this.revision,
        };
      }
      this.revision += 1;
      const committed: WireEnvelopeV4 = {
        ...envelope,
        revision: this.revision,
        steps: [],
      };
      this.log.push(committed);
      this.seenByActor.set(dedupKey, committed);
      return {
        accepted: true,
        committed,
        revision: this.revision,
      };
    }

    let rawSteps: readonly Step[];
    try {
      rawSteps = validateWireSteps(envelope.steps);
    } catch (error) {
      return {
        accepted: false,
        reason: error instanceof Error ? error.message : 'invalid-wire-steps',
        revision: this.revision,
      };
    }

    // Determine exact intervening steps between this actor's causal base and server HEAD.
    const prevBridge = this.actorBridges.get(envelope.actorId);
    let interveningSteps: Step[] = [];
    let hasInterveningE2ee = false;

    if (
      prevBridge &&
      envelope.baseRevision === prevBridge.baseRevision &&
      envelope.clientSeq > prevBridge.clientSeq
    ) {
      const afterPrior = this.log.filter(
        (e) => (e.revision ?? 0) > prevBridge.committedRevision
      );
      hasInterveningE2ee = afterPrior.some(
        (e) => e.encryptedPayload !== undefined
      );
      interveningSteps = [
        ...prevBridge.pendingDelta,
        ...afterPrior.flatMap((e) => e.steps),
      ];
    } else if (envelope.baseRevision < this.revision) {
      const interveningEntries = this.log.filter(
        (e) => (e.revision ?? 0) > envelope.baseRevision
      );
      hasInterveningE2ee = interveningEntries.some(
        (e) => e.encryptedPayload !== undefined
      );
      interveningSteps = interveningEntries.flatMap((e) => e.steps);
    }

    if (hasInterveningE2ee) {
      return {
        accepted: false,
        reason: 'e2ee-intervening-envelope',
        revision: this.revision,
      };
    }

    let steps: readonly Step[] = rawSteps;
    let nextPendingDelta: readonly Step[] = [];
    if (interveningSteps.length > 0) {
      const { aPrime, bPrime } = transformStepLists(
        rawSteps,
        interveningSteps,
        false
      );
      steps = aPrime;
      nextPendingDelta = bPrime;
    }

    try {
      this.value = applyStepsToValue(this.value, steps);
    } catch (error) {
      return {
        accepted: false,
        reason: error instanceof Error ? error.message : 'step-apply-failed',
        revision: this.revision,
      };
    }

    const admittedBaseRevision = this.revision;
    this.revision += 1;
    const committed: WireEnvelopeV4 = {
      ...envelope,
      baseRevision: admittedBaseRevision,
      ...(nextPendingDelta.length > 0
        ? { bridgeDelta: cloneValue(nextPendingDelta) }
        : {}),
      clientBaseRevision: envelope.baseRevision,
      revision: this.revision,
      steps: cloneValue(steps),
    };
    this.log.push(committed);
    this.seenByActor.set(dedupKey, committed);
    this.actorBridges.set(envelope.actorId, {
      baseRevision: envelope.baseRevision,
      clientSeq: envelope.clientSeq,
      committedRevision: this.revision,
      pendingDelta: nextPendingDelta,
    });
    return {
      accepted: true,
      committed,
      revision: this.revision,
    };
  }
}
