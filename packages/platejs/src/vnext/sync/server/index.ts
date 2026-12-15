import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  type Step,
} from '../../core';
import { rebaseStepsOverRemote, type WireEnvelopeV4 } from '../protocol';

export interface ServerAdmissionResult {
  readonly accepted: boolean;
  readonly committed?: WireEnvelopeV4;
  readonly reason?: string;
  readonly revision: number;
}

/**
 * DOM-free & React-free authoritative sync server room log.
 * Rebases stale client envelopes over intervening committed revisions and
 * applies steps deterministically onto the authoritative document value.
 */
export class SyncServerRoom {
  private readonly log: WireEnvelopeV4[] = [];
  private revision = 0;
  private value: DocumentValue;

  constructor(initial: DocumentValue) {
    this.value = cloneValue(initial);
  }

  getRevision(): number {
    return this.revision;
  }

  getSnapshot(): { readonly revision: number; readonly value: DocumentValue } {
    return { revision: this.revision, value: cloneValue(this.value) };
  }

  getEnvelopesSince(sinceRevision: number): readonly WireEnvelopeV4[] {
    return this.log.filter((e) => (e.revision ?? 0) > sinceRevision);
  }

  admit(envelope: WireEnvelopeV4): ServerAdmissionResult {
    if (envelope.version !== 4) {
      return {
        accepted: false,
        reason: 'unsupported-wire-version',
        revision: this.revision,
      };
    }
    if (envelope.baseRevision < 0 || envelope.baseRevision > this.revision) {
      return {
        accepted: false,
        reason: 'invalid-base-revision',
        revision: this.revision,
      };
    }
    let steps: readonly Step[] = envelope.steps;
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

    this.revision += 1;
    const committed: WireEnvelopeV4 = {
      ...envelope,
      revision: this.revision,
      steps: cloneValue(steps),
    };
    this.log.push(committed);
    return {
      accepted: true,
      committed,
      revision: this.revision,
    };
  }
}
