import {
  type Editor,
  getPluginStore,
  hasPlugin,
  type StateStore,
} from '../../core';
import type { FieldAccess, FieldRead } from './fieldTypes';

export type { FieldAccess };

export type FieldAccessReader = (
  editor: Editor,
  fieldId: string
) => (FieldRead & FieldAccess) | null;

const accessReaders = new WeakMap<Editor, FieldAccessReader>();
const storeAccessReaders = new WeakMap<
  StateStore<Record<string, unknown>>,
  FieldAccessReader
>();

export const registerFieldAccessReader = (
  editor: Editor,
  read: FieldAccessReader
): (() => void) => {
  accessReaders.set(editor, read);
  const store = hasPlugin(editor, 'field')
    ? getPluginStore(editor, 'field')
    : null;
  if (store) storeAccessReaders.set(store, read);
  return () => {
    if (accessReaders.get(editor) === read) {
      accessReaders.delete(editor);
    }
    if (store && storeAccessReaders.get(store) === read) {
      storeAccessReaders.delete(store);
    }
  };
};

export const readFieldWithAccess = (
  editor: Editor,
  fieldId: string
): (FieldRead & FieldAccess) | null => {
  const reader =
    accessReaders.get(editor) ??
    (hasPlugin(editor, 'field')
      ? storeAccessReaders.get(getPluginStore(editor, 'field'))
      : undefined);
  return reader?.(editor, fieldId) ?? null;
};
