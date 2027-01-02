import { createSignal } from '../core/signal';
import {
  type Autofill,
  type DatabaseId,
  type RecordOp,
  type RecordRow,
  type RecordSource,
  type RowId,
  rowId,
  type WriteOptions,
  type WriteResult,
  type WriteSettlement,
} from './contract';
import { applyOps, createFeed, shown } from './operations';
import { createDatabaseKey, type DatabaseModel, recordMetaOf } from './schema';

/** Options for creating an in-memory record source. */
export interface MemoryRecordOptions {
  readonly id: DatabaseId;
  readonly model?: DatabaseModel;
  readonly rows?: Iterable<RecordRow>;
  readonly autofill?: Autofill;
}
/** In-memory record source with synchronous writes and model updates. */
export interface MemoryRecordSource extends RecordSource {
  write(ops: readonly RecordOp[], options?: WriteOptions | string): WriteResult;
  setModel(model: DatabaseModel): void;
}
/** A table that lives as long as its page, for demos, tests and rows that somebody has in hand already. */
export function createMemoryRecordSource({
  id,
  model,
  rows = [],
  autofill,
}: MemoryRecordOptions): MemoryRecordSource {
  const all = new Map([...rows].map((row) => [row.id, row]));
  const feed = createFeed();
  const ends = createSignal<[string, WriteSettlement]>();
  feed.meta = model ? recordMetaOf(id, model) : null;
  feed.rows = new Map([...all].filter(([, row]) => shown(row)));
  feed.status = 'ready';
  return {
    id,
    undo: 'action',
    hasPages: true,
    get revision() {
      return feed.revision;
    },
    get status() {
      return feed.status;
    },
    get meta() {
      return feed.meta;
    },
    rows: () => feed.rows,
    subscribe: (listener) => feed.subscribe(listener),
    settled: (listener) => ends.subscribe(listener),
    write(ops, options) {
      const requestId =
        (typeof options === 'string' ? options : options?.requestId) ??
        createDatabaseKey();
      const result = applyOps((row) => all.get(row) ?? null, ops, {
        batchId: requestId,
        hasPages: true,
        // The copy has the position of its row, so the longer id puts it right behind.
        copyId: (row) =>
          rowId(`${row}~${createDatabaseKey()}`) ??
          (createDatabaseKey() as RowId),
      });
      if (!result.ok) {
        ends.tell(requestId, result);
        return result;
      }
      const updatedAt = new Date().toISOString();
      const next = new Map(
        [...result.after].map(([key, row]) => {
          const { createdAt = updatedAt } = all.get(key) ?? {};
          return [key, row && { ...row, createdAt, updatedAt }] as const;
        })
      );
      for (const [key, row] of next) {
        if (row) all.set(key, row);
        else all.delete(key);
      }
      feed.change(next);
      const { batchId, created, inverse } = result;
      const receipt: WriteSettlement = {
        ok: true,
        requestId,
        generation: 0,
        revision: feed.revision,
        inverse,
        created,
        batchId,
      };
      ends.tell(requestId, receipt);
      return receipt;
    },
    setModel: (next) => feed.change(new Map(), recordMetaOf(id, next)),
    flush: () =>
      Promise.resolve({ ok: true, generation: 0, revision: feed.revision }),
    ...(autofill && { autofill }),
    dispose() {
      feed.listeners.clear();
      ends.clear();
    },
  };
}
