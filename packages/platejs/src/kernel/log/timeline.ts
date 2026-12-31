import type { Base, Core } from '../engine/model/core';
import { coreOf } from '../engine/model/core';
import type { Doc } from '../engine/model/doc';
import { type Folded, applyOp } from '../engine/model/fold';
import { must } from '../engine/model/loom-helpers';
import { type Op, ownOp, partsOf } from '../engine/model/op';
import type { Schema } from '../engine/model/schema';
import {
  type Paced,
  coreAt,
  marked,
  startAt,
  tried,
} from '../engine/model/settle';
import { type Sum, sumOf } from '../engine/model/sum';
import { BadBytesError } from './bytes';

export type Ends = ReadonlyMap<string, number>;
/** Edits of one writer in a row, with nothing but checkpoints in between. It starts right after the edit before them. */
export interface Run {
  readonly writer: string;
  readonly from: number;
  readonly to: number;
}
/** A checkpoint: the document at the horizon, the next free number of each writer there, and who had edited last. */
export interface Start {
  readonly base: Base;
  readonly ends: Ends;
  readonly run: Run | null;
}
/** An edit that the state on trial has not taken yet. */
interface Late {
  readonly op: Op;
  readonly order: number;
  /** What the document read after it. */
  sum: Sum | null;
}
/** Steps towards the state on trial with each edit. Together they take less time than the edit itself. */
const STEPS = 128;
/** Edits that the state on trial takes with each new one, until it has caught up. */
const CATCH_UP = 2;
/**
 * A document and the numbered events that lead to it. An event is an edit or a checkpoint. Every copy takes the same
 * events in the same order. Each keeps a second state on trial that started at the last checkpoint, and goes on with
 * that one when the horizon moves there. So a copy that has been here all along and one that has just come are the same.
 *
 * The first state on trial takes as long as all edits since the horizon, so each edit does a part of it. Every copy does
 * the same part with the same edit, so all of them are ready at once.
 */
export class Timeline {
  core: Core;
  /** The next free number of each writer. */
  readonly #ends: Map<string, number>;
  /** Runs since the horizon, oldest first. The first one can start before it. */
  #runs: Run[];
  #marked: Omit<Start, 'base'> | null = null;
  #settled: Omit<Start, 'base'>;
  /** The state that goes on from the last checkpoint, without the late edits. Null when it cannot take its place. */
  #other: Core | null = null;
  #making: Paced<Core | null> | null = null;
  #late: Late[] = [];
  constructor(core: Core, ends: Ends = new Map(), run: Run | null = null) {
    this.core = core;
    this.#ends = new Map(ends);
    this.#runs = run ? [run] : [];
    this.#settled = { ends, run };
  }
  /** A copy that goes its own way. */
  fork(): Timeline {
    const next = new Timeline(this.core, this.#ends);
    next.#runs = [...this.#runs];
    [next.#marked, next.#settled, next.#other] = [
      this.#marked,
      this.#settled,
      this.trial,
    ];
    return next;
  }
  /** Whether the state on trial is still being made. */
  get isBusy(): boolean {
    return this.#making !== null || this.#late.length > 0;
  }
  /** The state that goes on from the last checkpoint. Takes all the time that this still needs. */
  get trial(): Core | null {
    while (this.isBusy) this.#step(Infinity);
    return this.#other;
  }
  #step(steps: number): void {
    const making = this.#making;
    const late = this.#late;
    if (making) {
      for (let left = steps; left > 0; left -= 1) {
        const { done, value } = making.next();
        if (!done) continue;
        [this.#other, this.#making] = [value, null];
        break;
      }
    } else {
      const next = late.splice(0, steps === Infinity ? late.length : CATCH_UP);
      for (const { op, order, sum } of next) {
        this.#other = tried(this.#other, op, order);
        // Without a sum to compare it is read all the same. Later it would be everything at once.
        const own = this.#other && sumOf(this.#other);
        if (sum && own !== sum) this.#other = null;
      }
    }
    if (!this.#other && !this.#making) this.#late = [];
  }
  static of(schema: Schema, doc: Doc): Timeline {
    return new Timeline(coreOf(schema, doc));
  }
  static from(schema: Schema, { base, ends, run }: Start): Timeline {
    return new Timeline(coreAt(schema, base), ends, run);
  }
  get start(): Start {
    return { base: this.core.base, ...this.#settled };
  }
  get order(): number {
    return this.core.order;
  }
  get horizon(): number {
    return this.core.base.order;
  }
  /** The place of the last checkpoint. The next one moves the horizon here. */
  get floor(): number {
    return this.core.floor?.order ?? this.horizon;
  }
  endOf(writer: string): number {
    return this.#ends.get(writer) ?? 0;
  }
  /**
   * The last event that an edit knew. Its writer knows its own edits, so only one by somebody else is news. Without
   * this a long queue from a time offline would hold the horizon back until the end of it.
   */
  seenBy(writer: string, seen: number): number {
    const runs = this.#runs;
    let i = runs.length - 1;
    while (i > 0 && must(runs[i]).from > seen + 1) i -= 1;
    const run = runs[i];
    if (!run || run.writer !== writer || run.from > seen + 1) return seen;
    return Math.max(seen, (runs[i + 1]?.from ?? this.order + 1) - 1);
  }
  /** An edit that says so itself. */
  brought(op: Op): Op {
    const seen = this.seenBy(partsOf(op.id)[0], op.seen);
    return seen === op.seen ? op : ownOp({ ...op, seen });
  }
  apply(op: Op): Folded {
    const [writer, clock] = partsOf(op.id);
    if (clock !== this.endOf(writer)) {
      throw new BadBytesError('Edit out of order');
    }
    const folded = applyOp(this.core, op, this.order + 1);
    this.adopt(folded.core, op);
    return folded;
  }
  /** Takes over a state that somebody else computed for the next edit. */
  adopt(core: Core, op: Op): void {
    if (core.order !== this.order + 1) {
      throw new BadBytesError('State out of order');
    }
    const [writer, clock] = partsOf(op.id);
    if (this.#other || this.#making) {
      this.#late.push({ op, order: core.order, sum: null });
    }
    // First what can fail, so an edit counts as a whole or not at all.
    try {
      this.#step(STEPS);
    } catch (error) {
      [this.#other, this.#making, this.#late] = [null, null, []];
      throw error;
    }
    this.core = core;
    this.#ends.set(writer, clock + op.size);
    const last = this.#runs.at(-1);
    if (last?.writer === writer) this.#runs.pop();
    const from = last?.writer === writer ? last.from : (last?.to ?? 0) + 1;
    this.#runs.push({ writer, from, to: core.order });
  }
  /**
   * The checksum of the document now. The state on trial has to read the same after every single event, decisions about
   * suggestions included, because the log after the horizon is replayed on it. Once it differs, the horizon stays until
   * the next checkpoint starts another trial.
   */
  check(): Sum {
    const sum = sumOf(this.core);
    const last = this.#late.at(-1);
    if (last?.order === this.order) last.sum = sum;
    else if (this.#other && !this.isBusy && sumOf(this.#other) !== sum) {
      this.#other = null;
    }
    return sum;
  }
  /**
   * Takes a checkpoint. The horizon stays, or moves to the last one: the room says which. Returns whether it moved.
   */
  settle(horizon: number): boolean {
    const { core, trial } = this;
    const moves = horizon > this.horizon;
    if (moves && !trial) throw new BadBytesError('The horizon cannot move');
    const next = marked(moves ? must(trial) : core, core.order + 1);
    [this.#other, this.#making] = [null, startAt(must(next.floor))];
    this.core = next;
    if (moves) {
      this.#settled = must(this.#marked);
      const first = this.#runs.findLastIndex(({ from }) => from <= horizon);
      this.#runs = this.#runs.slice(Math.max(first, 0));
    }
    this.#marked = {
      ends: new Map(this.#ends),
      run: this.#runs.at(-1) ?? null,
    };
    return moves;
  }
}
