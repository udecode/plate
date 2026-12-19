import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  type Step,
} from '../core';

export { createTimeline } from './clock';
export * from './math';
export {
  bindTimelineRecordTrack,
  defineTimelineKeyframeRecordSet,
} from './records';
export * from './types';

/** Recorded revision entry capturing an actor's applied steps and timestamp. */
export interface TimelineEntry {
  readonly actorId: string;
  readonly revision: number;
  readonly steps: readonly Step[];
  readonly timestamp: number;
}

/** Append-only document revision timeline supporting step recording and time-travel replay. */
export class DocumentTimeline {
  private readonly base: DocumentValue;
  private readonly entries: TimelineEntry[] = [];

  constructor(initial: DocumentValue) {
    this.base = cloneValue(initial);
  }

  record(
    actorId: string,
    steps: readonly Step[],
    timestamp = Date.now()
  ): TimelineEntry {
    const entry: TimelineEntry = {
      actorId,
      revision: this.entries.length + 1,
      steps: cloneValue(steps),
      timestamp,
    };
    this.entries.push(entry);
    return entry;
  }

  list(): readonly TimelineEntry[] {
    return this.entries.slice();
  }

  materializeAt(revision: number): DocumentValue {
    let cur = cloneValue(this.base);
    if (!Number.isFinite(revision) || revision <= 0) return cur;
    const limit = Math.min(Math.floor(revision), this.entries.length);
    for (let i = 0; i < limit; i += 1) {
      cur = applyStepsToValue(cur, this.entries[i].steps);
    }
    return cur;
  }
}
