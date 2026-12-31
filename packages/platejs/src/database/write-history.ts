import type {
  Footprint,
  PendingHistoryCoordinator,
  ReplayAnswer,
  ReplayContext,
  ReplayOutcome,
} from '../history';
import type {
  RecordOp,
  RecordSource,
  RowId,
  WriteReceipt,
  WriteResult,
  WriteSettlement,
} from './contract';

/**
 * What the operations need to find and what they write. A step on a whole row reads all of its cells (`c:`), so that it
 * is skipped with a cell that somebody else changed. The title of a page is no cell, also when a column is named `title`.
 */
function footprintOf(
  table: string,
  ops: readonly RecordOp[],
  created: readonly RowId[] = []
): Footprint {
  const [read, write] = [new Set<string>(), new Set<string>()];
  const whole = (row: string) => {
    read.add(`r:${table}\0${row}`).add(`c:${table}\0${row}`);
    write.add(`r:${table}\0${row}`);
  };
  created.forEach(whole);
  for (const op of ops) {
    const row = `${table}\0${op.row}`;
    if (op.kind === 'set' || op.kind === 'page') {
      const keys =
        op.kind === 'set'
          ? Object.keys(op.cells).map((column) => `f:${row}\0${column}`)
          : (['title', 'icon'] as const).flatMap((key) =>
              op[key] === undefined ? [] : [`${key[0]}:${row}`]
            );
      read.add(`r:${row}`);
      write.add(`c:${row}`);
      for (const key of keys) {
        read.add(key);
        write.add(key);
      }
    } else if (op.kind === 'move') {
      read.add(`r:${row}`).add(`o:${row}`);
      write.add(`o:${row}`);
    } else if (op.kind !== 'duplicate') whole(op.row);
  }
  return { read: [...read], write: [...write] };
}
/** Takes a write back and does it again, for as long as the server continues the state that has the write. */
function replayOf(source: RecordSource, first: WriteReceipt) {
  const { generation, requestId } = first;
  let last = first;
  let turn = 0;
  /** Lets go of the try before, because the next one asks for the same answer. */
  let stop = () => {};
  const take = (answer: WriteSettlement): ReplayOutcome => {
    stop();
    if (answer.ok) {
      turn += 1;
      last = answer;
      return 'applied';
    }
    const { code } = answer;
    // Otherwise somebody else changed the row since, or the server went back. Their work stays.
    return code === 'CANCELLED' || code === 'NOT_LOADED'
      ? 'blocked'
      : 'skipped';
  };
  return async ({ signal }: ReplayContext): Promise<ReplayAnswer> => {
    stop();
    if (last.committedOnly) return 'skipped';
    // The id stays until there is an answer, so another try asks about the same request.
    const id = `${requestId}/${turn}`;
    const { promise: settled, resolve } =
      Promise.withResolvers<ReplayOutcome>();
    let outcome: ReplayOutcome | undefined;
    const finish = (answer: WriteSettlement) => (outcome ??= take(answer));
    // A flush, a snapshot or a late reply can have the answer long after this try.
    stop = source.settled((name, answer) => {
      if (name === id) resolve(finish(answer));
    });
    const options = { requestId: id, generation, signal };
    const answer = await source.write(last.inverse, options);
    return !answer.ok && answer.code === 'UNKNOWN'
      ? { status: 'blocked', settled }
      : finish(answer);
  };
}
/**
 * Writes to a table on a server, and holds the place of the write in the undo order until there is an answer, whoever
 * asks for it. The same id again asks about the same write. A table in a document has its own undo steps already.
 */
export async function writeWithHistory(
  source: RecordSource,
  history: PendingHistoryCoordinator,
  ops: readonly RecordOp[],
  requestId: string,
  scope: string | null = null
): Promise<WriteResult> {
  if (source.undo === 'document') return source.write(ops, requestId);
  const slot = history.reserve(scope, requestId, {
    footprint: footprintOf(source.id, ops),
    offline: 'skip',
  });
  const stop = source.settled((id, end) => {
    if (id === requestId) finish(end);
  });
  const finish = (end: WriteSettlement) => {
    stop();
    if (!end.ok) {
      slot.reject();
      return;
    }
    const replay = replayOf(source, end);
    const { created } = end;
    slot.accept({
      undo: replay,
      redo: replay,
      ...(created.length > 0 && {
        footprint: footprintOf(source.id, ops, created),
      }),
    });
  };
  const result = await source.write(ops, requestId);
  if (!result.ok && result.code === 'UNKNOWN') slot.unknown();
  else finish(result);
  return result;
}
