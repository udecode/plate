import {
  isStoredSchemaIdentity,
  validateSharedStateRecords,
} from '../core/persistence';
import type { PersistedDocument } from './editor-types';

function isPlainObjectLike(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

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
  if (!isPlainObjectLike(value)) return false;
  if (hasAccessorOrForbiddenKey(value)) return false;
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
    if (!isPlainObjectLike(node) || hasAccessorOrForbiddenKey(node)) {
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

function isValidPersistedPoint(point: unknown): boolean {
  if (!isPlainObjectLike(point) || hasAccessorOrForbiddenKey(point)) {
    return false;
  }
  return (
    Array.isArray(point.path) &&
    point.path.every(
      (seg) => typeof seg === 'number' && Number.isInteger(seg) && seg >= 0
    ) &&
    typeof point.offset === 'number' &&
    Number.isInteger(point.offset) &&
    point.offset >= 0
  );
}

function isValidPersistedSelection(selection: unknown): boolean {
  if (selection === undefined || selection === null) return true;
  if (!isPlainObjectLike(selection) || hasAccessorOrForbiddenKey(selection)) {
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
      if (
        !isPlainObjectLike(selection.marks) ||
        hasAccessorOrForbiddenKey(selection.marks)
      ) {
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
    return (
      Array.isArray(selection.paths) &&
      selection.paths.every(
        (p) =>
          Array.isArray(p) &&
          p.every(
            (seg) =>
              typeof seg === 'number' && Number.isInteger(seg) && seg >= 0
          )
      )
    );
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

function isValidPersistedSchemaIdentity(schema: unknown): boolean {
  if (!isPlainObjectLike(schema) || hasAccessorOrForbiddenKey(schema)) {
    return false;
  }
  return isStoredSchemaIdentity(schema);
}

function isValidPersistedRecords(records: unknown): boolean {
  if (records === undefined) return true;
  if (!isPlainObjectLike(records) || hasAccessorOrForbiddenKey(records)) {
    return false;
  }
  for (const recordSet of Object.values(records)) {
    if (!isPlainObjectLike(recordSet)) return false;
    for (const id of Object.keys(recordSet)) {
      const entry: unknown = Object.getOwnPropertyDescriptor(
        recordSet,
        id
      )?.value;
      if (!isPlainObjectLike(entry) || !isSafePersistedJsonTree(entry)) {
        return false;
      }
    }
  }
  return true;
}

function isValidPersistedRoots(roots: unknown): boolean {
  if (roots === undefined) return true;
  if (!isPlainObjectLike(roots) || hasAccessorOrForbiddenKey(roots)) {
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
  if (!isPlainObjectLike(value) || hasAccessorOrForbiddenKey(value)) {
    return false;
  }
  if (!isPlainObjectLike(value.document)) return false;
  const doc = value.document;
  if (hasAccessorOrForbiddenKey(doc, LIVE_DOC_ALLOWED_GETTERS)) {
    return false;
  }
  if (!isValidPersistedSchemaIdentity(value.schema)) {
    return false;
  }
  if (!isValidPersistedSelection(value.selection)) {
    return false;
  }
  if (!isValidPersistedNodeList(doc.children)) {
    return false;
  }
  if (
    doc.meta !== undefined &&
    (!isPlainObjectLike(doc.meta) || !isSafePersistedJsonTree(doc.meta))
  ) {
    return false;
  }
  if (!isValidPersistedRoots(doc.roots)) {
    return false;
  }
  if (!isValidPersistedRecords(doc.records)) {
    return false;
  }
  return true;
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
