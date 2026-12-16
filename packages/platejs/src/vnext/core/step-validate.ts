import { isSafeObjectKey } from './clone';
import type { Selection, Step } from './types';

const DEFAULT_MAX_VALUE_DEPTH = 64;
const DEFAULT_MAX_DESCENDANT_DEPTH = 256;
const DEFAULT_MAX_NODES = 100_000;

/** Normalizes `'main'` to `undefined` so all main-root reads and writes share one canonical representation. */
export function normalizeRoot(root?: string): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

/** Returns true only for plain object literals or null-prototype records (rejects Date, Map, arrays, class instances). */
export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafeRecordKeys(rec: Record<string, unknown>): boolean {
  return Object.keys(rec).every(isSafeObjectKey);
}

function isValidStepPath(path: unknown): path is readonly number[] {
  return Array.isArray(path) && path.every(isNonNegativeSafeInt);
}

function isValidPointValue(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    isSafeRecordKeys(value) &&
    isValidStepPath(value.path) &&
    value.path.length > 0 &&
    isNonNegativeSafeInt(value.offset) &&
    (value.root === undefined ||
      (typeof value.root === 'string' && isSafeObjectKey(value.root)))
  );
}

function isValidCellCoords(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    isNonNegativeSafeInt(value[0]) &&
    isNonNegativeSafeInt(value[1])
  );
}

/**
 * Bounded iterative validator for JSON-like structured values inside steps/records/meta/effects.
 * Prevents prototype pollution at arbitrary depth, rejects non-plain objects/functions/non-finite numbers,
 * and avoids recursion stack overflows on deeply nested inputs.
 */
export function isSafeStructuredValue(
  root: unknown,
  maxDepth = DEFAULT_MAX_VALUE_DEPTH,
  maxNodes = DEFAULT_MAX_NODES
): boolean {
  const stack: Array<{ readonly depth: number; readonly value: unknown }> = [
    { depth: 0, value: root },
  ];
  let visited = 0;

  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    visited += 1;
    if (visited > maxNodes) return false;

    const { depth, value } = item;
    if (
      value === undefined ||
      value === null ||
      typeof value === 'boolean' ||
      typeof value === 'string'
    ) {
      continue;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return false;
      continue;
    }
    if (typeof value !== 'object') {
      return false;
    }
    if (depth >= maxDepth) return false;

    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ depth: depth + 1, value: value[i] });
      }
      continue;
    }

    if (!isPlainRecord(value)) return false;
    for (const k of Object.keys(value)) {
      if (!isSafeObjectKey(k)) return false;
      stack.push({ depth: depth + 1, value: value[k] });
    }
  }

  return true;
}

function isValidDescendantNode(
  rootNode: unknown,
  maxDepth = DEFAULT_MAX_DESCENDANT_DEPTH,
  maxNodes = DEFAULT_MAX_NODES
): boolean {
  const stack: Array<{ readonly depth: number; readonly node: unknown }> = [
    { depth: 0, node: rootNode },
  ];
  let visited = 0;

  while (stack.length > 0) {
    const item = stack.pop();
    if (!item) break;
    const { depth, node } = item;
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return false;
    if (!isPlainRecord(node)) return false;

    const keys = Object.keys(node);
    for (const k of keys) {
      if (!isSafeObjectKey(k)) return false;
      if (
        k !== 'children' &&
        k !== 'text' &&
        k !== 'type' &&
        !isSafeStructuredValue(node[k], DEFAULT_MAX_VALUE_DEPTH, maxNodes)
      ) {
        return false;
      }
    }

    if (typeof node.text === 'string') {
      if (node.children !== undefined) return false;
      continue;
    }
    if (Array.isArray(node.children)) {
      if (
        typeof node.type !== 'string' ||
        node.type.length === 0 ||
        node.text !== undefined
      ) {
        return false;
      }
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push({ depth: depth + 1, node: node.children[i] });
      }
      continue;
    }
    return false;
  }

  return true;
}

function isValidDescendantList(nodes: unknown): boolean {
  return Array.isArray(nodes) && nodes.every((n) => isValidDescendantNode(n));
}

/** Validates an untrusted Selection payload from serialized history or replay input. */
export function isValidSelectionValue(
  value: unknown
): value is Selection | null {
  if (value === null || value === undefined) return true;
  if (
    !isPlainRecord(value) ||
    !isSafeRecordKeys(value) ||
    typeof value.kind !== 'string'
  ) {
    return false;
  }
  switch (value.kind) {
    case 'text': {
      return (
        isValidPointValue(value.anchor) &&
        isValidPointValue(value.focus) &&
        (value.root === undefined ||
          (typeof value.root === 'string' && isSafeObjectKey(value.root)))
      );
    }
    case 'multi-range': {
      return (
        Array.isArray(value.ranges) &&
        value.ranges.every(
          (r) =>
            isPlainRecord(r) &&
            isSafeRecordKeys(r) &&
            isValidPointValue(r.anchor) &&
            isValidPointValue(r.focus)
        ) &&
        (value.root === undefined ||
          (typeof value.root === 'string' && isSafeObjectKey(value.root)))
      );
    }
    case 'grid': {
      return (
        isValidStepPath(value.tablePath) &&
        value.tablePath.length > 0 &&
        isValidCellCoords(value.anchorCell) &&
        isValidCellCoords(value.focusCell) &&
        (value.root === undefined ||
          (typeof value.root === 'string' && isSafeObjectKey(value.root)))
      );
    }
    case 'node': {
      return (
        Array.isArray(value.paths) &&
        value.paths.every((p) => isValidStepPath(p) && p.length > 0) &&
        (value.anchorPath === undefined ||
          (isValidStepPath(value.anchorPath) && value.anchorPath.length > 0)) &&
        (value.focusPath === undefined ||
          (isValidStepPath(value.focusPath) && value.focusPath.length > 0)) &&
        (value.mode === undefined || typeof value.mode === 'string') &&
        (value.root === undefined ||
          value.root === null ||
          (typeof value.root === 'string' && isSafeObjectKey(value.root)))
      );
    }
    case 'record': {
      return (
        typeof value.collection === 'string' &&
        value.collection.length > 0 &&
        isSafeObjectKey(value.collection) &&
        Array.isArray(value.ids) &&
        value.ids.every((id) => typeof id === 'string')
      );
    }
    default: {
      return false;
    }
  }
}

/** Validates an untrusted Step payload with bounded iterative structural & key safety checks. */
export function isValidStep(raw: unknown): raw is Step {
  if (
    !isPlainRecord(raw) ||
    !isSafeRecordKeys(raw) ||
    typeof raw.kind !== 'string'
  ) {
    return false;
  }
  if (
    raw.root !== undefined &&
    (typeof raw.root !== 'string' || !isSafeObjectKey(raw.root))
  ) {
    return false;
  }
  switch (raw.kind) {
    case 'spliceText': {
      return (
        isValidStepPath(raw.path) &&
        raw.path.length > 0 &&
        isNonNegativeSafeInt(raw.offset) &&
        typeof raw.insert === 'string' &&
        typeof raw.removed === 'string'
      );
    }
    case 'setLeafMarks':
    case 'setProps': {
      return (
        isValidStepPath(raw.path) &&
        raw.path.length > 0 &&
        isPlainRecord(raw.prev) &&
        isSafeStructuredValue(raw.prev) &&
        isPlainRecord(raw.next) &&
        isSafeStructuredValue(raw.next)
      );
    }
    case 'spliceChildren': {
      return (
        isValidStepPath(raw.path) &&
        isNonNegativeSafeInt(raw.index) &&
        isValidDescendantList(raw.insert) &&
        isValidDescendantList(raw.removed)
      );
    }
    case 'moveNode': {
      return (
        isValidStepPath(raw.from) &&
        raw.from.length > 0 &&
        isValidStepPath(raw.to) &&
        raw.to.length > 0 &&
        (raw.fromRoot === undefined ||
          (typeof raw.fromRoot === 'string' &&
            isSafeObjectKey(raw.fromRoot))) &&
        (raw.toRoot === undefined ||
          (typeof raw.toRoot === 'string' && isSafeObjectKey(raw.toRoot)))
      );
    }
    case 'splitNode': {
      return (
        isValidStepPath(raw.path) &&
        raw.path.length > 0 &&
        isNonNegativeSafeInt(raw.position) &&
        isPlainRecord(raw.props) &&
        isSafeStructuredValue(raw.props)
      );
    }
    case 'joinNodes': {
      return (
        isValidStepPath(raw.path) &&
        raw.path.length > 0 &&
        isNonNegativeSafeInt(raw.position) &&
        isPlainRecord(raw.prevProps) &&
        isSafeStructuredValue(raw.prevProps)
      );
    }
    case 'rootOp': {
      if (
        typeof raw.root !== 'string' ||
        raw.root.length === 0 ||
        raw.root === 'main' ||
        !isSafeObjectKey(raw.root)
      ) {
        return false;
      }
      if (raw.op !== 'create' && raw.op !== 'delete') return false;
      if (raw.op === 'create' && !isValidDescendantList(raw.next)) return false;
      if (raw.next !== undefined && !isValidDescendantList(raw.next)) {
        return false;
      }
      if (raw.prev !== undefined && !isValidDescendantList(raw.prev)) {
        return false;
      }
      return true;
    }
    case 'recordOp': {
      return (
        typeof raw.collection === 'string' &&
        raw.collection.length > 0 &&
        isSafeObjectKey(raw.collection) &&
        typeof raw.id === 'string' &&
        raw.id.length > 0 &&
        isSafeObjectKey(raw.id) &&
        isSafeStructuredValue(raw.prev) &&
        isSafeStructuredValue(raw.next)
      );
    }
    case 'setMeta': {
      return (
        isPlainRecord(raw.prev) &&
        isSafeStructuredValue(raw.prev) &&
        isPlainRecord(raw.next) &&
        isSafeStructuredValue(raw.next)
      );
    }
    case 'setSelection': {
      return isValidSelectionValue(raw.prev) && isValidSelectionValue(raw.next);
    }
    default: {
      return false;
    }
  }
}
