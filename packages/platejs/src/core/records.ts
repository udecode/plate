import type { Reader } from './reader';
import { stateOf } from './reader';
import type { NodeJSON, Props, Transaction } from './types';
import { replace } from './verbs';

/** Reads a record that the document keeps next to its text. */
export const recordGet = (
  reader: Reader,
  collection: string,
  id: string
): Props | undefined =>
  stateOf(reader).doc.record(collection, id) as Props | undefined;
/** Writes or replaces a document record in `collection` under `id`. */
export const recordSet = (
  tx: Transaction,
  collection: string,
  id: string,
  value: Props
): void => tx.step({ kind: 'record', collection, id, value });
/** Changes some fields of a record. A null field is removed, and a missing record is made. */
export function recordPatch(
  tx: Transaction,
  collection: string,
  id: string,
  patch: Props
): void {
  const value = { ...recordGet(tx, collection, id), ...patch };
  recordSet(
    tx,
    collection,
    id,
    Object.fromEntries(
      Object.entries(value).filter(([, field]) => field !== null)
    )
  );
}
/** Deletes a document record from `collection` under `id`. */
export const recordDelete = (
  tx: Transaction,
  collection: string,
  id: string
): void => tx.step({ kind: 'record', collection, id, value: null });

/** Whether the document has a root of this name. */
export const hasRoot = (reader: Reader, name: string): boolean =>
  stateOf(reader).doc.roots().includes(name);
/** Creates a named document root populated with `children`. */
export const rootsCreate = (
  tx: Transaction,
  name: string,
  children: readonly NodeJSON[]
): void => tx.step({ kind: 'root', name, children });
/** Deletes a named document root and its contents. */
export const rootsDelete = (tx: Transaction, name: string): void =>
  tx.step({ kind: 'root', name, children: null });
/** Puts other content in a root, or in the document itself without a name. It is one change, and ids stay as given. */
export const rootsReplace = (
  tx: Transaction,
  name: string | undefined,
  children: readonly NodeJSON[]
): void => {
  const root = name === 'main' ? undefined : name;
  replace(tx, 0, tx.state.doc.size(root), root, children);
};
