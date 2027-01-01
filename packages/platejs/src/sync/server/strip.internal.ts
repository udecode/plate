import type { Program } from '../../core/types';
import {
  BadBytesError,
  frames,
  type Image,
  In,
  Journal,
  memoryStore,
} from '../../kernel/log';
import { openJournal } from '../../kernel/log/journal';
import {
  type Act,
  compileProgram,
  isShell,
  type Op,
  ownOp,
  parseRecordKey,
  type Piece,
  Roster,
  Rows,
} from '../../kernel/log/rewrite';
import { checkTimeline } from '../../kernel/log/timeline';

/** Names in a schema that is going to lose them. */
type Dropped = Readonly<{
  collections: readonly string[];
  marks: readonly string[];
}>;

/** An operation without these names. It keeps its own name, because others can build on it. */
function stripOp(op: Op, { collections, marks }: Dropped): Op {
  const strip = <T extends object>(from: T): T =>
    marks.some((mark) => mark in from)
      ? (Object.fromEntries(
          Object.entries(from).filter(([name]) => !marks.includes(name))
        ) as T)
      : from;
  const stripPiece = <T extends Piece>(piece: T): T => {
    if (isShell(piece)) return piece;
    if (typeof piece.text === 'string') return strip(piece);
    const children = piece.children as readonly Piece[] | undefined;
    return children ? { ...piece, children: children.map(stripPiece) } : piece;
  };
  const acts = op.acts.flatMap((act): Act | readonly Act[] => {
    if (act.do === 'insert') {
      const pieces = act.pieces.map(stripPiece);
      const sides = act.sides?.map((side) => side && [side[0], strip(side[1])]);
      return { ...act, pieces, ...(sides && { sides }) } as Act;
    }
    if (act.do === 'keep' && act.lost) {
      const lost = act.lost.map((each) => ({
        ...each,
        pieces: each.pieces.map(stripPiece),
      }));
      return { ...act, lost };
    }
    if (act.do === 'root') {
      return { ...act, children: act.children?.map(stripPiece) ?? null };
    }
    if (act.do === 'write' && !act.node) {
      const writes = strip(act.writes);
      return Object.keys(writes).length ? { ...act, writes } : [];
    }
    const [collection = ''] =
      (act.do === 'record' && parseRecordKey(act.id)) || [];
    return collections.includes(collection) ? [] : act;
  });
  return ownOp({ ...op, acts });
}

/**
 * Takes names out of the pending suggestions of a stored document, whose own text and records must not use them any more.
 * The log goes into the checkpoint. Everything else keeps its name, so places and suggestions stay good.
 */
export function stripSuggestions(
  hooks: Program,
  { head, history, log, parts }: Image,
  dropped: Dropped
): Image {
  const { g3 } = compileProgram(hooks);
  const opened = Journal.read(g3, head, parts, { holds: false });
  if (!opened) throw new BadBytesError('Unknown version');
  const { journal, line } = opened;
  for (const record of log) {
    const input = new In(record);
    const kind = input.u();
    if (kind === frames.NAME) {
      frames.readName(input, journal.names);
      continue;
    }
    const { horizon, op, order, sum } = frames.readEvent(
      kind,
      input,
      journal.names
    );
    if (order <= line.horizon) continue;
    if (op) line.apply(op);
    else line.settle(horizon);
    if (order !== line.order || sum !== checkTimeline(line)) {
      throw new BadBytesError(`Event ${order} of the stored log differs`);
    }
  }
  // The first checkpoint is at the last edit, and the second one moves the horizon there.
  line.settle(line.horizon);
  line.settle(line.order);
  const { start } = line;
  const proposals = [...start.base.proposals].map(
    (proposal): typeof proposal => {
      const stripped = proposal.parts.toArray().map((part) => ({
        ...part,
        ops: part.ops.map((op) => stripOp(op, dropped)),
      }));
      return { ...proposal, parts: Rows.of(stripped) };
    }
  );
  const base = { ...start.base, proposals: Roster.of(proposals) };
  const store = memoryStore();
  openJournal(journal.identity, { ...start, base }, { store, holds: true });
  store.write({ ...(history && { history }) });
  return store.image as Image;
}
