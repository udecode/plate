import { isObj, isString } from '../plugin-utils';
import { getTxDraft } from '../tx';
import { deleteRecord, getRecordCollection, setRecord } from '../tx-operations';
import type { RecordCollectionRef, Transaction } from '../tx-types';
import { resolveCollectionKey } from '../tx-utils';

export const recordsDelete = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string
) => deleteRecord(getTxDraft(tx), resolveCollectionKey(collection), id);

export const recordsEntries = (
  tx: Transaction,
  collection: RecordCollectionRef
) => {
  const col = getRecordCollection(getTxDraft(tx), collection);
  return col ? Object.entries(col) : [];
};

export const recordsGet = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id?: string
) => {
  const col = getRecordCollection(getTxDraft(tx), collection);
  return id === undefined
    ? col
    : col && Object.hasOwn(col, id)
      ? col[id]
      : undefined;
};

export const recordsHas = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string
) => recordsGet(tx, collection, id) !== undefined;

export const recordsPatch = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string,
  patch?: Record<string, unknown>
) => {
  if (!isObj(patch)) return;
  const key = resolveCollectionKey(collection);
  const existing = recordsGet(tx, key, id);
  const base =
    isObj(existing) && !Array.isArray(existing) ? { ...existing } : {};
  const keys = Object.keys(patch);
  const isSetObj = isObj(patch.set) && !Array.isArray(patch.set);
  if (
    keys.length > 0 &&
    keys.every((k) => k === 'set' || k === 'unset') &&
    (isSetObj || Array.isArray(patch.unset))
  ) {
    if (isSetObj) {
      for (const [k, v] of Object.entries(
        patch.set as Record<string, unknown>
      )) {
        if (v === undefined) delete base[k];
        else base[k] = v;
      }
    }
    if (Array.isArray(patch.unset)) {
      for (const k of patch.unset) if (isString(k)) delete base[k];
    }
    tx.setRecord(key, id, base);
    return;
  }
  tx.setRecord(key, id, { ...base, ...patch });
};

export const recordsSet = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string,
  value?: unknown
) => setRecord(getTxDraft(tx), resolveCollectionKey(collection), id, value);
