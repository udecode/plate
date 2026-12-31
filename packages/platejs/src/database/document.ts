import {
  definePlugin,
  type Doc,
  type Editor,
  invariantFacet,
  type Json,
  provide,
  type Receipt,
  type UpdateMeta,
} from '../core/index';
import { createSignal } from '../core/signal';
import { syncStatus, syncWhenSynced } from '../sync/actions';
import {
  type CellValue,
  columnId,
  type DatabaseId,
  type RecordMeta,
  type RecordOp,
  type RecordRow,
  type RecordSource,
  type RowId,
  rowId,
  type WriteFailure,
  type WriteOptions,
  type WriteResult,
  type WriteSettlement,
} from './contract';
import {
  applyOps,
  cellOf,
  createFeed,
  fail,
  isPosition,
  type Rows,
  same,
  shown,
} from './operations';

type Lists = Readonly<Record<string, Readonly<Record<string, unknown>>>>;
const recordsOf = (doc: Doc): Lists => doc.toJSON().records ?? {};
/** Counted once for a document, because that reads all of its blocks. */
const sizes = new WeakMap<Doc, number>();
function sizeOf(doc: Doc): number {
  const known = sizes.get(doc);
  if (known !== undefined) return known;
  let size = 0;
  for (const list of Object.values(recordsOf(doc))) {
    size += Object.keys(list).length;
  }
  sizes.set(doc, size);
  return size;
}
/** What a transaction has done to the records so far. */
interface Ledger {
  readonly tx: unknown;
  /** The document right after the last write that is in here. */
  readonly doc: Doc;
  readonly keys: number;
  readonly work: number;
}
/** All tables of a document share one, because they share the map of records that each write copies. */
const ledgers = new WeakMap<Editor, Ledger>();
/** Counts what others wrote in the same transaction. A record that they wrote twice counts once. */
function catchUp({ tx, doc: from, keys, work }: Ledger, doc: Doc): Ledger {
  if (from === doc) return { tx, doc, keys, work };
  const [old, now] = [recordsOf(from), recordsOf(doc)];
  let steps = 0;
  let size = keys;
  for (const name of new Set([...Object.keys(old), ...Object.keys(now)])) {
    const [was = {}, is = {}] = [old[name], now[name]];
    if (was === is) continue;
    for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
      if (was[key] === is[key]) continue;
      steps += 1;
      size += Number(key in is) - Number(key in was);
    }
  }
  return { tx, doc, keys: size, work: work + steps * Math.max(keys, size) };
}

/** Limits on record count and per-transaction work for document-backed tables. */
export interface RecordLimits {
  /** How many records the document may hold, with those of other tables and plugins. */
  readonly maxKeys?: number;
  /** Every record that a transaction writes copies the map of all records. This bounds the two together. */
  readonly maxTxWork?: number;
}
const MAX_KEYS = 2048;
const MAX_TX_WORK = 8192;
/**
 * Refuses a whole transaction when its record steps cost too much, whoever wrote them. A table alone sees the result of
 * what others wrote before it, and not how often they wrote the same record, so an editor with a table needs this too.
 */
export const recordBudgetPlugin = ({
  maxKeys = MAX_KEYS,
  maxTxWork = MAX_TX_WORK,
}: RecordLimits = {}) =>
  definePlugin({
    key: 'recordBudget',
    build: () => [
      provide(invariantFacet, {
        pluginKey: 'recordBudget',
        check({ doc }, next, { steps }) {
          const first = sizeOf(doc);
          const there = new Map<string, boolean>();
          let [size, peak, work, count] = [first, first, 0, 0];
          for (const step of steps) {
            if (step.kind !== 'record' && step.kind !== 'meta') continue;
            const before = size;
            // The metadata of a document is in the same map, so a write to it copies all records too.
            if (step.kind === 'record') {
              const { collection, id, value } = step;
              const key = JSON.stringify([collection, id]);
              const was =
                there.get(key) ?? doc.record(collection, id) !== undefined;
              there.set(key, value !== null);
              size += Number(value !== null) - Number(was);
            }
            peak = Math.max(peak, size);
            work += Math.max(before, size);
            count += 1;
          }
          sizes.set(next.doc, size);
          // A document that is over its limits already can still get smaller, one record at a time.
          const isShrinking = count === 1 && size < first;
          if (peak > maxKeys && peak > first) return 'CAPACITY_EXCEEDED:keys';
          return work > maxTxWork && !isShrinking
            ? 'CAPACITY_EXCEEDED:work'
            : null;
        },
      }),
    ],
  });

const recordOf = (doc: Doc, collection: string, key: string) =>
  doc.record(collection, key) as Readonly<Record<string, unknown>> | undefined;
const escape = (id: string) => id.replaceAll(/[%/]/g, encodeURIComponent);
const unescape = (id: string) => id.replaceAll(/%2[5F]/g, decodeURIComponent);
/** Options for creating a document-backed record source. */
export interface DocRecordOptions extends RecordLimits {
  readonly datasetId: DatabaseId;
  readonly meta?: RecordMeta;
}
/** Record source stored inside a Plate document. */
export interface DocRecordSource extends RecordSource {
  /** Inside of another transaction, the answer only counts once that transaction is in. */
  write(ops: readonly RecordOp[], options?: WriteOptions | string): WriteResult;
  /** Tells the readers about another schema, or other views. The host keeps them where it likes. */
  setMeta(meta: RecordMeta): void;
  /** How many records the document holds. */
  readonly keys: number;
  /** Deletes all cells of rows that are gone for good. Undo cannot bring those back, so call it when nobody needs them. */
  compact(): number;
}
/**
 * Keeps a small table inside of a document. A row, its archive mark and each of its cells are records of their own, so
 * two people merge cell by cell, and the history of the document undoes them. Give the editor `recordBudgetPlugin` with
 * the same limits, because a table cannot count what others write in a transaction after it.
 */
export function createDocRecordSource(
  editor: Editor,
  {
    datasetId,
    maxKeys = MAX_KEYS,
    maxTxWork = MAX_TX_WORK,
    meta,
  }: DocRecordOptions
): DocRecordSource {
  const collection = `db:${datasetId}`;
  const feed = createFeed();
  const ends = createSignal<[string, WriteSettlement]>();
  feed.meta = meta ?? null;
  /** The columns that have a cell record, by row. A row that is gone can still have some. */
  const columns = new Map<RowId, Set<string>>();
  /** The records that this copy wrote and that the room has not confirmed. It can drop such an edit, and no step says so. */
  const mine = new Map<string, readonly [owner: string, key: string]>();
  let isWaiting = false;
  let keys = 0;

  const settle = () => {
    isWaiting = false;
    if (!syncStatus(editor).pending) mine.clear();
  };
  const cellAt = (key: string) => {
    const [kind, row = '', column = '', ...rest] = key.split('/').map(unescape);
    const id = rowId(row);
    if (!id || rest.length) return null;
    return { id, column: kind === 'c' && columnId(column) ? column : null };
  };
  /** Keeps `columns` right about one record. */
  const note = (key: string, isThere: boolean): RowId | null => {
    const at = cellAt(key);
    if (!at?.column) return at?.id ?? null;
    const known = columns.get(at.id) ?? new Set();
    if (isThere) known.add(at.column);
    else known.delete(at.column);
    if (known.size) columns.set(at.id, known);
    else columns.delete(at.id);
    return at.id;
  };
  const cellKey = (id: RowId, column: string) =>
    `c/${escape(id)}/${escape(column)}`;
  const read = (
    doc: Doc,
    id: RowId,
    names: Iterable<string> = columns.get(id) ?? []
  ): RecordRow | null => {
    const place = recordOf(doc, collection, `r/${escape(id)}`);
    if (!place) return null;
    const cells: Record<string, CellValue> = {};
    for (const column of names) {
      const value = cellOf(
        recordOf(doc, collection, cellKey(id, column))?.v ?? null
      );
      if (value !== null && value !== undefined) cells[column] = value;
    }
    const pos = isPosition(place.pos) ? place.pos : '!';
    const mark = recordOf(doc, collection, `t/${escape(id)}`);
    const batchId = typeof mark?.by === 'string' ? mark.by : undefined;
    return {
      id,
      pos,
      title: null,
      icon: null,
      canOpen: false,
      cells,
      ...(mark && { isArchived: true, ...(batchId && { batchId }) }),
    };
  };
  const rowsOf = (doc: Doc) => {
    columns.clear();
    keys = sizeOf(doc);
    const names = Object.keys(recordsOf(doc)[collection] ?? {});
    const rows: Rows = new Map();
    for (const id of new Set(names.map((key) => note(key, true)))) {
      const row = id && shown(read(doc, id));
      if (row) rows.set(row.id, row);
    }
    return rows;
  };
  /** A remote receipt has its records in `changes`, and none at all after a checkpoint. `dirty` only names elements. */
  const reconcile = ({ before, after, change, changes }: Receipt) => {
    ledgers.delete(editor);
    if (!changes.length) {
      feed.reset(rowsOf(after.doc), 'checkpoint', 'ready');
      return;
    }
    const isRemote = change.origin === 'remote';
    // The number is still the one from before this receipt. Nothing can be dropped when it is zero.
    if (isRemote && !syncStatus(editor).pending) mine.clear();
    const touched = new Map(isRemote ? mine : []);
    for (const step of [change, ...changes].flatMap(({ steps }) => steps)) {
      if (step.kind !== 'record') continue;
      const name = [step.collection, step.id] as const;
      touched.set(JSON.stringify(name), name);
      if (!isRemote) mine.set(JSON.stringify(name), name);
    }
    if (!isRemote && mine.size && !isWaiting) {
      isWaiting = true;
      void syncWhenSynced(editor).then(settle, settle);
    }
    const next = new Map<RowId, RecordRow | null>();
    for (const [owner, key] of touched.values()) {
      const [was, is] = [before, after].map(({ doc }) =>
        doc.record(owner, key)
      );
      keys += Number(!!is) - Number(!!was);
      const id = owner === collection && was !== is ? note(key, !!is) : null;
      if (id) next.set(id, null);
    }
    for (const id of next.keys()) next.set(id, read(after.doc, id));
    feed.change(next);
  };
  feed.rows = rowsOf(editor.doc);
  feed.status = 'ready';
  const stop = editor.subscribe(reconcile);

  type Step = readonly [key: string, value: Record<string, CellValue> | null];
  /**
   * Checks everything first. A commit that is too large writes nothing at all. `isOpen` says that a transaction around
   * this one still decides about it.
   */
  const commit = (
    plan: (doc: Doc, want: (...step: Step) => void) => WriteFailure | null,
    { isCleanUp, ...options }: UpdateMeta & { isCleanUp?: boolean } = {}
  ): Readonly<{ failure: WriteFailure | null; isOpen: boolean }> => {
    let failure: WriteFailure | null = null;
    let isDirty = false;
    const result = editor.updateResult((tx) => {
      const { doc } = tx.state;
      const gone: Step[] = [];
      const there: Step[] = [];
      let grows = 0;
      failure = plan(doc, (key, value) => {
        const now = doc.record(collection, key) ?? null;
        if (same(now, value)) return;
        (value ? there : gone).push([key, value]);
        grows += Number(!!value) - Number(!!now);
      });
      // Deleting first keeps the largest size of the whole commit at one of its two ends.
      const steps = [...gone, ...there];
      isDirty = doc !== editor.doc || steps.length > 0;
      if (failure || !steps.length) return;
      const known = ledgers.get(editor);
      const start = { tx, doc: editor.doc, keys, work: 0 };
      const ledger = catchUp(known?.tx === tx ? known : start, doc);
      const size = ledger.keys + grows;
      const work = ledger.work + steps.length * Math.max(ledger.keys, size);
      if (!isCleanUp && ((size > maxKeys && grows > 0) || work > maxTxWork)) {
        failure = fail(
          'CAPACITY_EXCEEDED',
          `Too much for one document, at ${size} of ${maxKeys} records`
        );
        return;
      }
      for (const [id, value] of steps) {
        tx.step({
          kind: 'record',
          collection,
          id,
          value: value as Record<string, Json> | null,
        });
      }
      ledgers.set(editor, { tx, doc: tx.state.doc, keys: size, work });
    }, options);
    if (!failure && result.status === 'refused') {
      const isFull = result.code.startsWith('CAPACITY_EXCEEDED');
      failure = fail(isFull ? 'CAPACITY_EXCEEDED' : 'DENIED', result.code);
    }
    // The outermost transaction says that it is committed or refused. One inside of it only says that it ran.
    const isOpen = !failure && isDirty && result.status === 'unchanged';
    return { failure, isOpen };
  };
  /** The columns with a cell, also those that the open transaction made. */
  const columnsIn = (doc: Doc, id: RowId): ReadonlySet<string> => {
    const ledger = ledgers.get(editor);
    if (!ledger || doc === editor.doc) return columns.get(id) ?? new Set();
    const start = `c/${escape(id)}/`;
    return new Set(
      Object.keys(recordsOf(doc)[collection] ?? {}).flatMap((key) =>
        key.startsWith(start) ? (cellAt(key)?.column ?? []) : []
      )
    );
  };
  return {
    id: datasetId,
    undo: 'document',
    hasPages: false,
    get revision() {
      return feed.revision;
    },
    get status() {
      return feed.status;
    },
    get meta() {
      return feed.meta;
    },
    get keys() {
      return keys;
    },
    rows: () => feed.rows,
    subscribe: (listener) => feed.subscribe(listener),
    settled: (listener) => ends.subscribe(listener),
    write(ops, options) {
      const requestId =
        (typeof options === 'string' ? options : options?.requestId) ??
        crypto.randomUUID();
      const rules = {
        batchId: requestId,
        hasPages: false,
        // The copy has the position of its row, so the longer id puts it right behind.
        copyId: (id: RowId) => {
          const random: string = crypto.randomUUID();
          return rowId(`${id}~${random}`) ?? (random as RowId);
        },
      };
      let receipt = {
        inverse: [] as readonly RecordOp[],
        created: [] as readonly RowId[],
        batchId: null as string | null,
      };
      const { failure, isOpen } = commit((doc, want) => {
        const seen = new Map<RowId, ReadonlySet<string>>();
        const result = applyOps(
          (id) => {
            seen.set(id, columnsIn(doc, id));
            return read(doc, id, seen.get(id));
          },
          ops,
          rules
        );
        if (!result.ok) return result;
        receipt = result;
        for (const [id, row] of result.after) {
          want(`r/${escape(id)}`, row && { pos: row.pos });
          want(
            `t/${escape(id)}`,
            row?.isArchived ? { by: row.batchId ?? true } : null
          );
          // The cells of a removed row stay, so that an undo also brings back what others wrote in them meanwhile.
          if (!row) continue;
          const names = [...(seen.get(id) ?? []), ...Object.keys(row.cells)];
          for (const column of new Set(names)) {
            const value = row.cells[column];
            want(
              cellKey(id, column),
              value === undefined ? null : { v: value }
            );
          }
        }
        return null;
      });
      const { inverse, created, batchId } = receipt;
      const place = { generation: 0, revision: feed.revision };
      const result: WriteSettlement = failure ?? {
        ok: true,
        requestId,
        ...place,
        inverse,
        created,
        batchId,
      };
      if (!isOpen) ends.tell(requestId, result);
      return result;
    },
    setMeta: (next) => feed.change(new Map(), next),
    async flush() {
      try {
        if (syncStatus(editor).pending) await syncWhenSynced(editor);
        return { ok: true, generation: 0, revision: feed.revision };
      } catch {
        return {
          ok: false,
          code: 'UNKNOWN',
          message: 'The room did not confirm the edits',
        };
      }
    },
    compact() {
      const before = keys;
      const next = () => {
        const { doc } = editor;
        const orphans = [...columns].flatMap(([id, list]) =>
          doc.record(collection, `r/${escape(id)}`)
            ? []
            : [...list].map((column) => cellKey(id, column))
        );
        // The metadata of the document can be one record more.
        const size = Math.floor(maxTxWork / (keys + 1));
        return orphans.slice(0, Math.max(1, size));
      };
      for (let batch = next(); batch.length; batch = next()) {
        const left = keys;
        const { failure } = commit(
          (_, want) => {
            for (const key of batch) want(key, null);
            return null;
          },
          { isCleanUp: true, save: false }
        );
        if (failure || keys === left) break;
      }
      return before - keys;
    },
    dispose() {
      stop();
      feed.listeners.clear();
      ends.clear();
    },
  };
}
