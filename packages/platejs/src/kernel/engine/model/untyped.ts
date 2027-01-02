// What documents of undeclared types (`*`) need besides.
import { birthOf, recordAt, recordOf, sourceOf } from './core';
import { isClose, isOpen, isShell, pieceSize } from './doc';
import type { Loom } from './loom';
import { isInline, must } from './loom-helpers';
import type { Gap, Token, TokenRun } from './op';
import type { Schema } from './schema';
import { type Place, NONE, REPAIR, UNDONE } from './weave';

export const isUntyped = ({ types }: Schema): boolean => types.has('*');
/**
 * What peers put into a block that goes away with it. An undo spares what has a place without the block: whole blocks
 * of theirs, all that stands in a block that stays, and what is older than the block.
 */
export function strays(
  loom: Loom,
  runs: readonly TokenRun[],
  name: string,
  on: boolean
): TokenRun[] {
  if (!isUntyped(loom.schema)) return [];
  const { run, root, weave } = loom;
  return runs.flatMap(([owner, first, size]) => {
    const last = first + size - 1;
    const left = weave.find(owner, first);
    const right = weave.find(owner, last);
    if (
      size < 2 ||
      !left ||
      !right ||
      left.key >= right.key ||
      !birthOf(run, root, [owner, first, 1]).some(isOpen) ||
      !birthOf(run, root, [owner, last, 1]).some(isClose)
    ) {
      return [];
    }
    const block = sourceOf(run, [owner, first]);
    const out: TokenRun[] = [];
    /** How many strays came before each block that is open here and stays. */
    const opened: number[] = [];
    for (
      let part = weave.spans.above(left.key);
      part && part.key < right.key;
      part = weave.spans.above(part.key)
    ) {
      const { value: span } = part;
      const { writer, at } = span;
      if (span.bracket) continue;
      if (name !== UNDONE) {
        if (writer !== owner) out.push([writer, at, span.size]);
        continue;
      }
      if (writer === owner && at >= first && at <= last) continue;
      if (writer === REPAIR) continue;
      for (const stroke of loom.strokes(span)) {
        const source = sourceOf(run, [writer, stroke.at]);
        // Redo leaves out what the peer took back
        const goes =
          source !== null &&
          block !== null &&
          source.order > block.order &&
          (on || recordAt(run.ops, [writer, stroke.at])?.on === true);
        let next = stroke.at;
        for (const piece of birthOf(run, root, [writer, next, stroke.size])) {
          const token: TokenRun = [writer, next, pieceSize(piece)];
          next += token[2];
          if (isClose(piece) && opened.length) out.length = must(opened.pop());
          else {
            if (isOpen(piece)) opened.push(out.length);
            const isBlock = !isShell(piece) && !isInline(loom.schema, piece);
            if (goes && !isBlock) out.push(token);
          }
        }
      }
    }
    return out;
  });
}
/** The next span, past the ends of moves that the author of the operation knew. */
function nextTo({ run, weave }: Loom, { key }: Place): Place | null {
  for (let at = weave.spans.above(key); at; at = weave.spans.above(at.key)) {
    const { bracket } = at.value;
    if (!bracket) return at;
    if (run.hasChanged(must(recordOf(run.ops, bracket.move)))) return null;
  }
  return null;
}
/** Whether an operation that this author had not seen deleted a token together with a shell. */
function wentWithShell(loom: Loom, id: string, [writer, at]: Token): boolean {
  const record = recordOf(loom.run.ops, id);
  if (!record || !loom.isNew(record)) return false;
  return record.op.acts.some(
    (act) =>
      act.do === 'delete' &&
      act.root === loom.root &&
      act.runs.some(
        (run) =>
          run[0] === writer &&
          run[1] <= at &&
          at < run[1] + run[2] &&
          !loom.holdsText(run)
      )
  );
}
/** Where text goes at the boundary of two joined blocks, and the deletions that hide it there. */
export function joinedAt(
  loom: Loom,
  gap: Gap
): { after?: number; gone: readonly string[] } | undefined {
  if (!isUntyped(loom.schema)) return undefined;
  const { weave, run } = loom;
  const wall = gap.before && weave.find(...gap.before);
  let after: number | undefined;
  // A caret at a joined boundary follows text already delivered at the
  // start of the right-hand block. Undo still separates the two blocks.
  let [closes, opens] = [false, false];
  let span: Place | null = wall && !wall.value.shown ? wall : null;
  for (; span && !span.value.shown; span = nextTo(loom, span)) {
    for (const stroke of loom.strokes(span.value)) {
      // A checkpoint can have dropped what the author knew to be gone.
      if (loom.isPast(stroke)) continue;
      const { writer, at, size } = stroke;
      const pieces = birthOf(run, loom.root, [writer, at, size]);
      closes ||= pieces.some(isClose);
      opens ||= closes && pieces.some(isOpen);
    }
  }
  if (opens) {
    for (; span?.value.shown; span = nextTo(loom, span)) {
      const { writer, at, size } = span.value;
      const record = recordAt(run.ops, [writer, at]);
      if (
        !record ||
        !loom.isNew(record) ||
        !loom.holdsText([writer, at, size])
      ) {
        break;
      }
      after = span.key;
    }
  }
  const [left, right] = [gap.after, gap.before].map((token) =>
    token ? (weave.find(...token)?.value.gone ?? NONE) : NONE
  );
  const gone = must(left).filter(
    (id) =>
      must(right).includes(id) &&
      [gap.after, gap.before].some((token) =>
        wentWithShell(loom, id, must(token))
      )
  );
  return { ...(after !== undefined && { after }), gone };
}
