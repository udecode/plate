import { isObj, isString } from '../plugin-utils';
import { getTxDraft } from '../tx';
import { getRecordCollection, deleteRecord, setRecord } from '../tx-operations';
import type { RecordCollectionRef, Transaction, TxDraft } from '../tx-types';
import { resolveCollectionKey } from '../tx-utils';

const getRecRef = (
  draft: TxDraft,
  collection: RecordCollectionRef,
  id?: string
) => {
  const col = getRecordCollection(draft, collection);
  if (id === undefined) return col;
  return col && Object.hasOwn(col, id) ? col[id] : undefined;
};

const deleteRecRef = (
  draft: TxDraft,
  collection: RecordCollectionRef,
  id: string
) => deleteRecord(draft, resolveCollectionKey(collection), id);

const setRecRef = (
  draft: TxDraft,
  collection: RecordCollectionRef,
  id: string,
  value?: unknown
) => setRecord(draft, resolveCollectionKey(collection), id, value);

export const recordsDelete = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string
) => deleteRecRef(getTxDraft(tx), collection, id);

export const recordsEntries = (
  tx: Transaction,
  collection: RecordCollectionRef
) => {
  const draft = getTxDraft(tx);
  const col = getRecordCollection(draft, collection);
  return col ? Object.entries(col) : [];
};

export const recordsGet = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id?: string
) => getRecRef(getTxDraft(tx), collection, id);

export const recordsHas = (
  tx: Transaction,
  collection: RecordCollectionRef,
  id: string
) => {
  const draft = getTxDraft(tx);
  return getRecRef(draft, collection, id) !== undefined;
};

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
  const patchKeys = Object.keys(patch);
  const isStructuredPatch =
    patchKeys.length > 0 &&
    patchKeys.every((k) => k === 'set' || k === 'unset') &&
    ((patch.set !== undefined &&
      typeof patch.set === 'object' &&
      patch.set !== null &&
      !Array.isArray(patch.set)) ||
      Array.isArray(patch.unset));
  if (isStructuredPatch) {
    if (
      patch.set &&
      typeof patch.set === 'object' &&
      !Array.isArray(patch.set)
    ) {
      for (const [k, v] of Object.entries(
        patch.set as Record<string, unknown>
      )) {
        if (v === undefined) delete base[k];
        else base[k] = v;
      }
    }
    if (Array.isArray(patch.unset)) {
      for (const k of patch.unset) {
        if (isString(k)) delete base[k];
      }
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
) => setRecRef(getTxDraft(tx), collection, id, value);
