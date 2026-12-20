import {
  AuthoredPolicyPort,
  type DocumentValue,
  type Editor,
  LockPolicyPort,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import {
  fieldLinks,
  indexFieldNames,
  type NameIndex,
} from './fieldRules.internal';
import type { FieldAccess, FieldElement, FieldRead } from './fieldTypes';

export type { FieldAccess };

const docLinks = new WeakMap<
  DocumentValue['children'],
  WeakMap<object, ReturnType<typeof fieldLinks>>
>();
const docNameIndexes = new WeakMap<DocumentValue, NameIndex>();

export const sharedFieldLinksForDoc = (doc: DocumentValue) => {
  let versions = docLinks.get(doc.children);
  if (!versions) {
    versions = new WeakMap();
    docLinks.set(doc.children, versions);
  }
  const key = doc.roots ?? doc.children;
  let links = versions.get(key);
  if (!links) {
    links = fieldLinks();
    versions.set(key, links);
  }
  return links;
};

export const sharedFieldNamesForDoc = (
  doc: DocumentValue,
  fields: () => readonly FieldElement[]
): NameIndex => {
  let index = docNameIndexes.get(doc);
  if (!index) {
    index = indexFieldNames(fields());
    docNameIndexes.set(doc, index);
  }
  return index;
};

export function reuseFieldNames(before: DocumentValue, after: DocumentValue) {
  const index = docNameIndexes.get(before);
  if (index) docNameIndexes.set(after, index);
}

export type FieldAccessReader = (
  editor: Editor,
  fieldId: string
) => (FieldRead & FieldAccess) | null;

const accessReaders = new WeakMap<object, FieldAccessReader>();

export const registerFieldAccessReader = (
  editor: Editor,
  read: FieldAccessReader
): (() => void) => {
  const sessionKey = getRawSession(editor);
  accessReaders.set(sessionKey, read);
  return () => {
    if (accessReaders.get(sessionKey) === read) {
      accessReaders.delete(sessionKey);
    }
  };
};

export const readFieldWithAccess = (
  editor: Editor,
  fieldId: string
): (FieldRead & FieldAccess) | null =>
  accessReaders.get(getRawSession(editor))?.(editor, fieldId) ?? null;

export const isFieldLockInstalled = (editor: Editor): boolean =>
  editor.getPort(LockPolicyPort) !== undefined;

export const isFieldAuthoredInstalled = (editor: Editor): boolean =>
  editor.getPort(AuthoredPolicyPort) !== undefined;
