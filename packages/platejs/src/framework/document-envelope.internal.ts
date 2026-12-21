import {
  isStoredSchemaIdentity,
  validateSharedStateRecords,
} from '../core/persistence';
import { isPlainRecord } from '../core/step-validate';
import type { PersistedDocument } from './editor-types';

const FORBIDDEN_PERSISTED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function hasAccessorOrForbiddenKey(
  obj: object,
  allowedGetters?: ReadonlySet<string>
): boolean {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_PERSISTED_KEYS.has(key)) return true;
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (!desc) continue;
    if ((desc.get || desc.set) && !allowedGetters?.has(key)) {
      return true;
    }
  }
  if (Object.hasOwn(obj, '__proto__')) return true;
  return false;
}

function isDataRecord(value: unknown): value is Record<string, unknown> {
  return isPlainRecord(value) && !hasAccessorOrForbiddenKey(value);
}

function isSafePersistedJsonTree(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, i);
      if (desc && (desc.get || desc.set)) return false;
      if (!isSafePersistedJsonTree(value[i], depth + 1)) return false;
    }
    return true;
  }
  if (!isDataRecord(value)) return false;
  for (const key of Object.keys(value)) {
    const val = value[key];
    if (val === undefined) continue;
    if (!isSafePersistedJsonTree(val, depth + 1)) return false;
  }
  return true;
}

function isValidPersistedNodeList(nodes: unknown, depth = 0): boolean {
  if (!Array.isArray(nodes) || depth > 64) return false;
  for (let i = 0; i < nodes.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(nodes, i);
    if (desc && (desc.get || desc.set)) return false;
    const node = nodes[i];
    if (!isDataRecord(node)) {
      return false;
    }
    if (typeof node.text === 'string') {
      continue;
    }
    if (typeof node.type === 'string' && Array.isArray(node.children)) {
      if (!isValidPersistedNodeList(node.children, depth + 1)) return false;
      continue;
    }
    return false;
  }
  return true;
}

function isIndex(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPath(value: unknown) {
  return Array.isArray(value) && value.every(isIndex);
}

function isValidPersistedPoint(point: unknown): boolean {
  return isDataRecord(point) && isPath(point.path) && isIndex(point.offset);
}

function isValidPersistedSelection(selection: unknown): boolean {
  if (selection === undefined || selection === null) return true;
  if (!isDataRecord(selection)) {
    return false;
  }
  const { kind } = selection;
  if (kind === 'text') {
    if (
      !isValidPersistedPoint(selection.anchor) ||
      !isValidPersistedPoint(selection.focus)
    ) {
      return false;
    }
    if (selection.marks !== undefined && selection.marks !== null) {
      if (!isDataRecord(selection.marks)) {
        return false;
      }
      for (const markKey of Object.keys(selection.marks)) {
        const markVal = selection.marks[markKey];
        if (markVal === undefined || !isSafePersistedJsonTree(markVal)) {
          return false;
        }
      }
    }
    return true;
  }
  if (kind === 'node') {
    return Array.isArray(selection.paths) && selection.paths.every(isPath);
  }
  if (kind === 'grid') {
    return (
      Array.isArray(selection.tablePath) &&
      Array.isArray(selection.anchorCell) &&
      Array.isArray(selection.focusCell)
    );
  }
  return false;
}

function isValidPersistedRecords(records: unknown): boolean {
  if (records === undefined) return true;
  if (!isDataRecord(records)) {
    return false;
  }
  for (const recordSet of Object.values(records)) {
    if (!isPlainRecord(recordSet)) return false;
    for (const id of Object.keys(recordSet)) {
      const entry: unknown = Object.getOwnPropertyDescriptor(
        recordSet,
        id
      )?.value;
      if (!isPlainRecord(entry) || !isSafePersistedJsonTree(entry)) {
        return false;
      }
    }
  }
  return true;
}

function isValidPersistedRoots(roots: unknown): boolean {
  if (roots === undefined) return true;
  if (!isDataRecord(roots)) {
    return false;
  }
  if (Object.hasOwn(roots, 'main')) return false;
  for (const rootNodes of Object.values(roots)) {
    if (!isValidPersistedNodeList(rootNodes)) return false;
  }
  return true;
}

const LIVE_DOC_ALLOWED_GETTERS = new Set([
  'children',
  'meta',
  'records',
  'roots',
]);

export function hasDocumentEnvelope(
  value: unknown
): value is PersistedDocument {
  if (!isDataRecord(value)) {
    return false;
  }
  if (!isPlainRecord(value.document)) return false;
  const doc = value.document;
  if (hasAccessorOrForbiddenKey(doc, LIVE_DOC_ALLOWED_GETTERS)) {
    return false;
  }
  return (
    isDataRecord(value.schema) &&
    isStoredSchemaIdentity(value.schema) &&
    isValidPersistedSelection(value.selection) &&
    isValidPersistedNodeList(doc.children) &&
    (doc.meta === undefined ||
      (isPlainRecord(doc.meta) && isSafePersistedJsonTree(doc.meta))) &&
    isValidPersistedRoots(doc.roots) &&
    isValidPersistedRecords(doc.records)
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
