import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  type Step,
} from '../../core';
import {
  rebaseStepsOverRemote,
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

/**
 * DOM-free & React-free authoritative sync server room log.
 * Validates wire envelopes, deduplicates (actorId, clientSeq), enforces CAS on
 * encrypted envelopes, rebases stale plaintext envelopes, and applies steps deterministically.
 */
export class SyncServerRoom {
  private readonly authorize?: (envelope: WireEnvelopeV4) => boolean;
  private readonly log: WireEnvelopeV4[] = [];
  private revision = 0;
  private readonly seenByActor = new Map<string, WireEnvelopeV4>();
  private value: DocumentValue;

  constructor(initial: DocumentValue, options?: SyncServerRoomOptions) {
    this.value = cloneValue(initial);
    this.authorize = options?.authorize;
    if (
      typeof options?.initialRevision === 'number' &&
      Number.isSafeInteger(options.initialRevision) &&
      options.initialRevision >= 0
    ) {
      this.revision = options.initialRevision;
    }
    if (options?.initialLog) {
      for (const env of options.initialLog) {
        const cloned = cloneValue(env);
        this.log.push(cloned);
        this.seenByActor.set(`${cloned.actorId}:${cloned.clientSeq}`, cloned);
        if (
          typeof cloned.revision === 'number' &&
          cloned.revision > this.revision
        ) {
          this.revision = cloned.revision;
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

    let steps: readonly Step[];
    try {
      steps = validateWireSteps(envelope.steps);
    } catch (error) {
      return {
        accepted: false,
        reason: error instanceof Error ? error.message : 'invalid-wire-steps',
        revision: this.revision,
      };
    }

    if (envelope.baseRevision < this.revision) {
      const intervening = this.log
        .filter((e) => (e.revision ?? 0) > envelope.baseRevision)
        .flatMap((e) => e.steps);
      steps = rebaseStepsOverRemote(steps, intervening, false);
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
      revision: this.revision,
      steps: cloneValue(steps),
    };
    this.log.push(committed);
    this.seenByActor.set(dedupKey, committed);
    return {
      accepted: true,
      committed,
      revision: this.revision,
    };
  }
}
