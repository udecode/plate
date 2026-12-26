import {
  isStoredSchemaIdentity,
  validateSharedStateRecords,
} from './persistence';
import type { PersistedDocument } from './public-types';
import { isNonNegativeSafeInt, isPlainRecord } from './step-validate';

const FORBIDDEN_KEYS =
  /*#__PURE__*/
  new Set(['__proto__', 'constructor', 'prototype']);
const LIVE_DOC_GETTERS =
  /*#__PURE__*/
  new Set(['children', 'meta', 'records', 'roots']);
const hasAccessor = (o: object, k: PropertyKey) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  return Boolean(d && !('value' in d));
};
const hasBadKey = (o: object, allowed?: ReadonlySet<string>) =>
  Object.hasOwn(o, '__proto__') ||
  Object.keys(o).some(
    (k) => FORBIDDEN_KEYS.has(k) || (!allowed?.has(k) && hasAccessor(o, k))
  );
const isDataRec = (v: unknown): v is Record<string, unknown> =>
  isPlainRecord(v) && !hasBadKey(v);
const isPath = (v: unknown) =>
  Array.isArray(v) && v.every(isNonNegativeSafeInt);
const isPoint = (v: unknown) =>
  isDataRec(v) && isPath(v.path) && isNonNegativeSafeInt(v.offset);

const isSafeJson = (v: unknown, d = 0): boolean =>
  d <= 64 &&
  (v === null ||
    typeof v === 'boolean' ||
    typeof v === 'string' ||
    (typeof v === 'number'
      ? Number.isFinite(v)
      : Array.isArray(v)
        ? v.every((x, i) => !hasAccessor(v, i) && isSafeJson(x, d + 1))
        : isDataRec(v) &&
          Object.values(v).every(
            (x) => x === undefined || isSafeJson(x, d + 1)
          )));

const isNodeList = (nodes: unknown, d = 0): boolean =>
  Array.isArray(nodes) &&
  d <= 64 &&
  nodes.every(
    (n, i) =>
      !hasAccessor(nodes, i) &&
      isDataRec(n) &&
      (typeof n.text === 'string' ||
        (typeof n.type === 'string' && isNodeList(n.children, d + 1)))
  );

const isSelection = (sel: unknown): boolean =>
  sel == null ||
  (isDataRec(sel) &&
    (sel.kind === 'text'
      ? isPoint(sel.anchor) &&
        isPoint(sel.focus) &&
        (sel.marks == null ||
          (isDataRec(sel.marks) &&
            Object.values(sel.marks).every(
              (v) => v !== undefined && isSafeJson(v)
            )))
      : sel.kind === 'node'
        ? Array.isArray(sel.paths) && sel.paths.every(isPath)
        : sel.kind === 'grid' &&
          Array.isArray(sel.tablePath) &&
          Array.isArray(sel.anchorCell) &&
          Array.isArray(sel.focusCell)));

const isRecords = (records: unknown) =>
  records === undefined ||
  (isDataRec(records) &&
    Object.values(records).every(
      (set) =>
        isPlainRecord(set) &&
        Object.keys(set).every((id) => {
          const entry: unknown = Object.getOwnPropertyDescriptor(
            set,
            id
          )?.value;
          return isPlainRecord(entry) && isSafeJson(entry);
        })
    ));

const isRoots = (roots: unknown) =>
  roots === undefined ||
  (isDataRec(roots) &&
    !Object.hasOwn(roots, 'main') &&
    Object.values(roots).every((nodes) => isNodeList(nodes)));

export function hasDocumentEnvelope(v: unknown): v is PersistedDocument {
  if (!isDataRec(v) || !isPlainRecord(v.document)) return false;
  const { document: doc } = v;
  return (
    !hasBadKey(doc, LIVE_DOC_GETTERS) &&
    isDataRec(v.schema) &&
    isStoredSchemaIdentity(v.schema) &&
    isSelection(v.selection) &&
    isNodeList(doc.children) &&
    (doc.meta === undefined ||
      (isPlainRecord(doc.meta) && isSafeJson(doc.meta))) &&
    isRoots(doc.roots) &&
    isRecords(doc.records)
  );
}

/** Check the document envelope and its shared state before loading a persisted snapshot. */
export function isPersistedDocument(v: unknown): v is PersistedDocument {
  if (!hasDocumentEnvelope(v)) return false;
  try {
    validateSharedStateRecords(v.document.records);
    return true;
  } catch {
    return false;
  }
}
