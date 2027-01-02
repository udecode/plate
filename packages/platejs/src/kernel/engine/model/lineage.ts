import type { Indexed, Conflict } from './anchor';
import {
  type Core,
  type Home,
  claimsOf,
  homeOf,
  recordAt,
  recordOf,
} from './core';
import { proposalAt } from './dependencies';
import { must } from './loom-helpers';
import { partsOf } from './op';
import { type Span, SETTLED, UNDONE } from './weave';

function* reasons(
  { ops, suggested }: Core,
  { writer, gone }: Pick<Span, 'writer' | 'gone'>,
  low: number,
  high: number
): Generator<readonly [from: number, to: number, by: readonly string[]]> {
  for (let from = low, to = high; from < high; from = to, to = high) {
    const token = [writer, from] as const;
    const op = gone.includes(UNDONE)
      ? (recordAt(ops, token) ?? proposalAt(suggested, ...token))?.op
      : undefined;
    if (op) to = Math.min(high, partsOf(op.id)[1] + op.size);
    yield [
      from,
      to,
      op ? gone.map((by) => (by === UNDONE ? `+${op.id}` : by)) : gone,
    ];
  }
}

/** An element that a checkpoint has given up, and that shows only because a repair needs it. */
function shownAgain({ base, lines }: Core, id: string): Home | undefined {
  const home = base.homes.get(id);
  return home && lines[home.root]?.weave.find(...home.token)?.value.shown
    ? home
    : undefined;
}
export function indexed(core: Core): Indexed {
  return {
    doc: core.doc,
    schema: core.schema,
    order: core.order,
    lines: core.lines,
    find: (id) => homeOf(core, id) ?? shownAgain(core, id),
    removal(root) {
      const line = core.lines[root];
      return line ? claimsOf(core.ops, line) : SETTLED;
    },
    reasons: (span, low, high) => reasons(core, span, low, high),
    waiting(root, pieces) {
      const { weave } = must(core.lines[root]);
      const conflicts: Conflict[] = [];
      for (const op of core.stuck) {
        if (
          must(recordOf(core.ops, op)).op.acts.some(
            (act) =>
              act.do === 'move' &&
              act.units.some(([token]) => {
                const pos = weave.positionOf(must(token))?.pos ?? -1;
                return pieces.some(({ from, to }) => pos >= from && pos < to);
              })
          )
        ) {
          conflicts.push({ kind: 'waiting-move', op });
        }
      }

      return conflicts;
    },
  };
}
