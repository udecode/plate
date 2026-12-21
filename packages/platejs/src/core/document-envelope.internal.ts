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

const hasAccessor = (obj: object, key: PropertyKey) => {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  return Boolean(d && !('value' in d));
};

const hasBadKey = (obj: object, allowed?: ReadonlySet<string>) =>
  Object.hasOwn(obj, '__proto__') ||
  Object.keys(obj).some(
    (k) => FORBIDDEN_KEYS.has(k) || (!allowed?.has(k) && hasAccessor(obj, k))
  );

const isDataRec = (v: unknown): v is Record<string, unknown> =>
  isPlainRecord(v) && !hasBadKey(v);

const isPath = (v: unknown) =>
  Array.isArray(v) && v.every(isNonNegativeSafeInt);

const isPoint = (v: unknown) =>
  isDataRec(v) && isPath(v.path) && isNonNegativeSafeInt(v.offset);

function isSafeJson(v: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (v === null || typeof v === 'boolean' || typeof v === 'string') {
    return true;
  }
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) {
    return v.every(
      (item, i) => !hasAccessor(v, i) && isSafeJson(item, depth + 1)
    );
  }
  return (
    isDataRec(v) &&
    Object.values(v).every(
      (val) => val === undefined || isSafeJson(val, depth + 1)
    )
  );
}

function isNodeList(nodes: unknown, depth = 0): boolean {
  return (
    Array.isArray(nodes) &&
    depth <= 64 &&
    nodes.every(
      (node, i) =>
        !hasAccessor(nodes, i) &&
        isDataRec(node) &&
        (typeof node.text === 'string' ||
          (typeof node.type === 'string' &&
            isNodeList(node.children, depth + 1)))
    )
  );
}

function isSelection(sel: unknown): boolean {
  if (sel == null) return true;
  if (!isDataRec(sel)) return false;
  if (sel.kind === 'text') {
    return (
      isPoint(sel.anchor) &&
      isPoint(sel.focus) &&
      (sel.marks == null ||
        (isDataRec(sel.marks) &&
          Object.values(sel.marks).every(
            (v) => v !== undefined && isSafeJson(v)
          )))
    );
  }
  if (sel.kind === 'node') {
    return Array.isArray(sel.paths) && sel.paths.every(isPath);
  }
  return (
    sel.kind === 'grid' &&
    Array.isArray(sel.tablePath) &&
    Array.isArray(sel.anchorCell) &&
    Array.isArray(sel.focusCell)
  );
}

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

export function hasDocumentEnvelope(
  value: unknown
): value is PersistedDocument {
  if (!isDataRec(value) || !isPlainRecord(value.document)) return false;
  const doc = value.document;
  return (
    !hasBadKey(doc, LIVE_DOC_GETTERS) &&
    isDataRec(value.schema) &&
    isStoredSchemaIdentity(value.schema) &&
    isSelection(value.selection) &&
    isNodeList(doc.children) &&
    (doc.meta === undefined ||
      (isPlainRecord(doc.meta) && isSafeJson(doc.meta))) &&
    isRoots(doc.roots) &&
    isRecords(doc.records)
  );
}

/** Check the document envelope and its shared state before loading a persisted snapshot. */
export function isPersistedDocument(
  value: unknown
): value is PersistedDocument {
  if (!hasDocumentEnvelope(value)) return false;
  try {
    validateSharedStateRecords(value.document.records);
    return true;
  } catch {
    return false;
  }
}
