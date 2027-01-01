// Undo and redo of what somebody did to a thread. The kernel keeps the steps and runs them. Before it runs one of these,
// this asks whether the thread is still what the step left, and the app that stores it has to agree.
import {
  type CapabilitySlot,
  type Editor,
  historyOf,
  type Receipt,
  type Transaction,
  type Turn,
} from '../../core';
import { sameJsonValue } from './admission';
import type { CommentAnchor, CommentThread } from './types';

type Thread = CommentThread | null;
/** A thread before and after a step. */
export interface ThreadStep {
  readonly id: string;
  before: Thread;
  after: Thread;
  /** Where the thread was when an undo took it away. */
  anchor?: CommentAnchor;
  /** Something else changed the thread meanwhile, so every step about it leaves it alone from then on. */
  isDead?: boolean;
  /** The app has not answered yet. */
  isOpen?: boolean;
}
type Side = 'after' | 'before';

const HELD = new Error('A thread comes first');
/** Looks at what an undo is about to switch, and throws to stop it. */
let ask: ((ops: readonly string[]) => void) | undefined;
/** Hears of each undo before it is in the document. Nothing has changed yet when this throws. */
export const turnSlot: CapabilitySlot<null> = {
  key: Symbol('comment-turn'),
  initial: () => null,
  reduce(was, { effects }) {
    const turn = effects.find(({ key }) => key === 'switch');
    if (turn) ask?.((turn.value as Readonly<{ ops: string[] }>).ops);
    return was;
  },
};
/** Undo of a new thread needs all of it as it was. Any other step is only about whether it is done. */
const isLeft = ({ after, before }: ThreadStep, was: Thread, now: Thread) => {
  const partsOf = ({ data, messages, resolution }: CommentThread) =>
    before && after ? resolution : [data, messages, resolution];
  return now && was ? sameJsonValue(partsOf(now), partsOf(was)) : now === was;
};

export function followTurns(
  editor: Editor,
  {
    keep,
    read,
    replay,
  }: Readonly<{
    /** Writes a thread again as it is, and returns what does the same after the undo. */
    keep(id: string): () => void;
    read(id: string): Thread;
    /** Asks the app that stores the threads. `turn` runs the step in the document. Without an app nobody has to agree. */
    replay?: (
      step: ThreadStep,
      to: Side,
      turn: () => boolean
    ) => Promise<unknown>;
  }>
) {
  const steps = new Map<string, ThreadStep>();
  const wrapped = new WeakSet<object>();
  let made: ThreadStep | undefined;
  let last: Receipt;

  const wrap = (
    history: NonNullable<ReturnType<typeof historyOf>>,
    direction: 'redo' | 'undo',
    from: Side,
    to: Side
  ) => {
    const run = history[direction];
    /** With a step that the app agreed to, it is that one or nothing. */
    const turn = (agreed?: ThreadStep): Turn | null => {
      const passed = new Set(agreed && [agreed]);
      for (;;) {
        let own: ReadonlyArray<ThreadStep | undefined> = [];
        let held: readonly ThreadStep[] = [];
        ask = (ops) => {
          own = ops.map((id) => steps.get(id));
          held = own.flatMap((step) => (step && !passed.has(step) ? step : []));
          const isOther =
            agreed && !(own.includes(agreed) && own.every(Boolean));
          if (held.length || isOther) throw HELD;
        };
        try {
          const keeps = [...passed].flatMap(({ id, isDead }) =>
            isDead ? keep(id) : []
          );
          const result = run();
          for (const again of keeps) again();
          // A step that did nothing is none that somebody asked for.
          if (!own.length || !own.every((step) => step?.isDead)) return result;
          passed.clear();
        } catch (error) {
          if (error !== HELD) throw error;
          if (!held.length) return null;
        } finally {
          ask = undefined;
        }
        for (const step of held) {
          if (!step.isDead && !isLeft(step, step[from], read(step.id))) {
            for (const each of steps.values()) {
              each.isDead ||= each.id === step.id;
            }
          }
          if (!step.isDead && replay) {
            if (agreed) return null;
            if (!step.isOpen) {
              step.isOpen = true;
              replay(step, to, () => {
                const isDone = !!turn(step)?.ok;
                step.isDead = !isDone;
                return isDone;
              })
                .catch(console.error)
                .finally(() => {
                  step.isOpen = false;
                });
            }
            return { ok: true, receipt: last };
          }
          passed.add(step);
        }
      }
    };
    history[direction] = () => turn() as Turn;
  };
  return {
    /** Changes the document. With a `step`, undo can take it back. */
    write(run: (tx: Transaction) => void, step?: ThreadStep) {
      made = step;
      editor.update(run, { ...(!step && { save: false }), tags: ['comments'] });
      made = undefined;
    },
    hear(receipt: Receipt) {
      last = receipt;
      const history = made && historyOf(editor);
      if (!history || !made) return;
      steps.set(receipt.change.id, made);
      made = undefined;
      history.boundary();
      if (wrapped.has(history)) return;
      wrapped.add(history);
      wrap(history, 'undo', 'after', 'before');
      wrap(history, 'redo', 'before', 'after');
    },
  };
}
