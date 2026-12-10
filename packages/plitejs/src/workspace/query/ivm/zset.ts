import { jsonDeepEqual } from './values';

/** Signed Z-set row change (`+1` insert, `-1` retract; non-zero integer multiplicity). */
export type ZSetChange<TRow> = Readonly<{
  key: string;
  row: TRow;
  weight: number;
}>;

/** Batch of signed Z-set row changes. */
export type ZSetDelta<TRow> = ReadonlyArray<ZSetChange<TRow>>;

/**
 * Coalesces identical `(key, row)` changes by summing weights and dropping zeroes.
 * Distinct rows sharing one `key` (such as `-1(old)` and `+1(new)`) are preserved in order.
 */
export const coalesceZSetDelta = <TRow>(
  changes: ReadonlyArray<ZSetChange<TRow>>,
  equals: (a: TRow, b: TRow) => boolean = jsonDeepEqual
): ZSetDelta<TRow> => {
  if (changes.length === 0) return [];

  const buckets = new Map<string, Array<{ row: TRow; weight: number }>>();

  for (const change of changes) {
    if (change.weight === 0) continue;
    let list = buckets.get(change.key);

    if (list === undefined) {
      list = [{ row: change.row, weight: change.weight }];
      buckets.set(change.key, list);
      continue;
    }

    let merged = false;

    for (const entry of list) {
      if (equals(entry.row, change.row)) {
        entry.weight += change.weight;
        merged = true;
        break;
      }
    }
    if (!merged) {
      list.push({ row: change.row, weight: change.weight });
    }
  }

  const out: Array<ZSetChange<TRow>> = [];

  for (const [key, list] of buckets) {
    for (const entry of list) {
      if (entry.weight !== 0) {
        out.push({ key, row: entry.row, weight: entry.weight });
      }
    }
  }

  return out;
};

/** Keyed materialized relation emitting minimal `(-1 old, +1 new)` Z-set deltas with structural early cutoff. */
export type ZSetTable<TRow> = Readonly<{
  clear: () => ZSetDelta<TRow>;
  delete: (key: string) => ZSetDelta<TRow>;
  deleteByDocId: (docId: string) => ZSetDelta<TRow>;
  entries: () => IterableIterator<readonly [string, TRow]>;
  entriesByDocId: (docId: string) => ReadonlyArray<readonly [string, TRow]>;
  get: (key: string) => TRow | undefined;
  replaceDocRows: (
    docId: string,
    nextEntries: Iterable<readonly [string, TRow]>
  ) => ZSetDelta<TRow>;
  reset: (entries: Iterable<readonly [string, TRow]>) => ZSetDelta<TRow>;
  set: (key: string, row: TRow) => ZSetDelta<TRow>;
  size: () => number;
  snapshotDelta: () => ZSetDelta<TRow>;
}>;

export const createZSetTable = <TRow>(
  options: Readonly<{
    equals?: (a: TRow, b: TRow) => boolean;
    getDocId?: (row: TRow) => string;
  }> = {}
): ZSetTable<TRow> => {
  const { equals = jsonDeepEqual, getDocId } = options;
  const rows = new Map<string, TRow>();
  const keysByDocId = new Map<string, Set<string>>();

  const indexKey = (key: string, row: TRow): void => {
    if (!getDocId) return;
    const docId = getDocId(row);
    let set = keysByDocId.get(docId);

    if (set === undefined) {
      set = new Set();
      keysByDocId.set(docId, set);
    }
    set.add(key);
  };

  const unindexKey = (key: string, row: TRow): void => {
    if (!getDocId) return;
    const docId = getDocId(row);
    const set = keysByDocId.get(docId);

    if (set === undefined) return;
    set.delete(key);
    if (set.size === 0) {
      keysByDocId.delete(docId);
    }
  };

  const setOne = (
    key: string,
    row: TRow,
    out: Array<ZSetChange<TRow>>
  ): void => {
    const prev = rows.get(key);

    if (prev !== undefined) {
      if (equals(prev, row)) return;
      unindexKey(key, prev);
      out.push({ key, row: prev, weight: -1 });
    }
    rows.set(key, row);
    indexKey(key, row);
    out.push({ key, row, weight: 1 });
  };

  const deleteOne = (key: string, out: Array<ZSetChange<TRow>>): void => {
    const prev = rows.get(key);

    if (prev === undefined) return;
    rows.delete(key);
    unindexKey(key, prev);
    out.push({ key, row: prev, weight: -1 });
  };

  return {
    clear: () => {
      if (rows.size === 0) return [];
      const out: Array<ZSetChange<TRow>> = [];

      for (const [key, row] of rows) {
        out.push({ key, row, weight: -1 });
      }
      rows.clear();
      keysByDocId.clear();

      return out;
    },

    delete: (key) => {
      const out: Array<ZSetChange<TRow>> = [];

      deleteOne(key, out);

      return out;
    },

    deleteByDocId: (docId) => {
      const keys = keysByDocId.get(docId);

      if (keys === undefined || keys.size === 0) return [];
      const out: Array<ZSetChange<TRow>> = [];

      for (const key of keys) {
        const prev = rows.get(key);

        if (prev !== undefined) {
          rows.delete(key);
          out.push({ key, row: prev, weight: -1 });
        }
      }
      keysByDocId.delete(docId);

      return out;
    },

    entries: () => rows.entries(),

    entriesByDocId: (docId) => {
      const keys = keysByDocId.get(docId);

      if (keys === undefined || keys.size === 0) return [];
      const out: Array<readonly [string, TRow]> = [];

      for (const key of keys) {
        const row = rows.get(key);

        if (row !== undefined) {
          out.push([key, row]);
        }
      }

      return out;
    },

    get: (key) => rows.get(key),

    replaceDocRows: (docId, nextEntries) => {
      const out: Array<ZSetChange<TRow>> = [];
      const seen = new Set<string>();

      for (const [key, row] of nextEntries) {
        seen.add(key);
        setOne(key, row, out);
      }
      const existing = keysByDocId.get(docId);

      if (existing !== undefined) {
        const toDelete: string[] = [];

        for (const key of existing) {
          if (!seen.has(key)) {
            toDelete.push(key);
          }
        }
        for (const key of toDelete) {
          deleteOne(key, out);
        }
      }

      return out;
    },

    reset: (nextEntries) => {
      const out: Array<ZSetChange<TRow>> = [];
      const seen = new Set<string>();

      for (const [key, row] of nextEntries) {
        seen.add(key);
        setOne(key, row, out);
      }
      const toDelete: string[] = [];

      for (const key of rows.keys()) {
        if (!seen.has(key)) {
          toDelete.push(key);
        }
      }
      for (const key of toDelete) {
        deleteOne(key, out);
      }

      return out;
    },

    set: (key, row) => {
      const out: Array<ZSetChange<TRow>> = [];

      setOne(key, row, out);

      return out;
    },

    size: () => rows.size,

    snapshotDelta: () => {
      const out: Array<ZSetChange<TRow>> = [];

      for (const [key, row] of rows) {
        out.push({ key, row, weight: 1 });
      }

      return out;
    },
  };
};
