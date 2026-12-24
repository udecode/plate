import { getOwn, isSafeObjectKey } from '../clone';
import { isObj, isString } from '../plugin-utils';
import { type Reader, readStateOf } from '../reader';
import { getTxScope } from '../scope-coords';
import { getTxDraft, TX_DRAFT } from '../tx-internal';
import { deleteRecord, getRecordCollection, setRecord } from '../tx-operations';
import type { RecordCollectionRef, Transaction } from '../tx-types';
import { resolveCollectionKey } from '../tx-utils';

const isRec = (v: unknown): v is Record<string, unknown> =>
  isObj(v) && !Array.isArray(v);

/** Reads a record collection or single record by `id` from any `Reader` (`Editor`, `Tx`, `EditorState`). */
export function recordGet(
  reader: Reader,
  collection: RecordCollectionRef,
  id?: string
): any {
  if (TX_DRAFT in reader) {
    const tx = reader as unknown as Transaction;
    const scope = getTxScope(tx);
    if (scope?.isProjected) return scope.readViewRecord(collection, id);
    const col = getRecordCollection(getTxDraft(tx), collection);
    return id === undefined
      ? col
      : col && Object.hasOwn(col, id)
        ? col[id]
        : undefined;
  }
  const state = readStateOf(reader);
  if (state.destroyed) return undefined;
  const key = resolveCollectionKey(collection);
  if (!isSafeObjectKey(key)) return undefined;
  const col = getOwn(state.doc.records, key);
  return id === undefined ? col : getOwn(col, id);
}

/** Returns true when `id` exists in `collection` on `reader`. */
export function recordHas(
  reader: Reader,
  collection: RecordCollectionRef,
  id: string
): boolean {
  return recordGet(reader, collection, id) !== undefined;
}

/** Returns `[id, value]` entries for `collection` on `reader`. */
export function recordEntries(
  reader: Reader,
  collection: RecordCollectionRef
): ReadonlyArray<readonly [string, any]> {
  const c = recordGet(reader, collection);
  return isRec(c) ? Object.entries(c) : [];
}

/** Lists all record values from a visible record collection in `reader`. */
export function recordList(
  reader: Reader,
  collection: RecordCollectionRef
): readonly any[] {
  const c = recordGet(reader, collection);
  return isRec(c) ? Object.values(c) : [];
}

/** Sets a record in `collection` at `id` inside `tx`. */
export function recordSet(
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string,
  value?: unknown
): void {
  setRecord(getTxDraft(tx), resolveCollectionKey(collection), id, value);
}

/** Deletes a record from `collection` at `id` inside `tx`. */
export function recordDelete(
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string
): void {
  deleteRecord(getTxDraft(tx), resolveCollectionKey(collection), id);
}

/** Shallow-merges `patch` (or `{ set, unset }`) into `collection[id]` inside `tx`. */
export function recordPatch(
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string,
  patch?: Record<string, unknown>
): void {
  if (!isObj(patch)) return;
  const key = resolveCollectionKey(collection);
  const cur = recordGet(tx, key, id);
  const base = isRec(cur) ? { ...cur } : {};
  const setObj = isRec(patch.set) ? patch.set : null;
  const unset = Array.isArray(patch.unset) ? patch.unset : null;
  const ks = Object.keys(patch);
  if (
    ks.length &&
    ks.every((k) => k === 'set' || k === 'unset') &&
    (setObj || unset)
  ) {
    if (setObj) {
      for (const [k, v] of Object.entries(setObj)) {
        if (v === undefined) delete base[k];
        else base[k] = v;
      }
    }
    if (unset) for (const k of unset) if (isString(k)) delete base[k];
    tx.setRecord(key, id, base);
  } else {
    tx.setRecord(key, id, { ...base, ...patch });
  }
}
