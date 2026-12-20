import { isSafeObjectKey } from './clone';
import type { Selection, Step } from './types';

export interface ValidateStepOptions {
  readonly allowBuiltIns?: boolean;
  readonly allowSetSelection?: boolean;
  readonly maxNodeDepth?: number;
  readonly maxNodes?: number;
  readonly maxPathDepth?: number;
  readonly maxPropDepth?: number;
}

const SELECTION_KEYS: Record<string, string> = {
  grid: 'anchorCell anchorCellPath anchorPath focusCell focusCellPath focusPath kind paths root tablePath',
  'multi-range': 'ranges root',
  node: 'anchorPath focusPath mode paths root',
  record: 'collection ids',
  text: 'anchor focus root',
};

const STEP_KEYS: Record<string, string> = {
  joinNodes: 'path position prevProps root',
  moveNode: 'from fromRoot to toRoot',
  recordOp: 'collection id next prev',
  rootOp: 'next op prev root',
  setLeafMarks: 'next path prev root',
  setMeta: 'next prev',
  setProps: 'next path prev root',
  setSelection: 'next prev',
  spliceChildren: 'index insert path removed root',
  spliceText: 'insert offset path removed root',
  splitNode: 'path position props root',
};

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNonEmptyStr = (v: unknown): v is string => isStr(v) && v.length > 0;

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

export function isSafeNonEmptyKey(value: unknown): value is string {
  return isNonEmptyStr(value) && isSafeObjectKey(value);
}

export function isDenseArrayOf(
  arr: unknown,
  pred: (item: unknown) => boolean
): arr is readonly unknown[] {
  if (!Array.isArray(arr)) return false;
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.hasOwn(arr, i) || !pred(arr[i])) return false;
  }
  return true;
}

const hasOnlyKeys = (
  rec: Record<string, unknown>,
  keys: string,
  allowKind = false
): boolean => {
  const allowed = keys.split(' ');
  return Object.keys(rec).every(
    (k) => (allowKind && k === 'kind') || allowed.includes(k)
  );
};

const isValidStepPath = (
  path: unknown,
  allowEmpty = false,
  maxDepth = 256
): path is readonly number[] =>
  Array.isArray(path) &&
  (allowEmpty || path.length > 0) &&
  path.length <= maxDepth &&
  isDenseArrayOf(path, isNonNegativeSafeInt);

const optionalPath = (path: unknown) =>
  path === undefined || isValidStepPath(path);
const validPaths = (paths: unknown) =>
  isDenseArrayOf(paths, (p) => isValidStepPath(p));

const isNonMainRoot = (root: unknown): boolean =>
  isSafeNonEmptyKey(root) && root !== 'main';

const isValidOptionalStepRoot = (root: unknown): boolean =>
  root === undefined || isNonMainRoot(root);

const isValidSelectionRoot = (root: unknown, allowNull = false): boolean =>
  root === undefined || (allowNull && root === null) || isSafeNonEmptyKey(root);

const isValidPointValue = (value: unknown): boolean =>
  isPlainRecord(value) &&
  hasOnlyKeys(value, 'offset path root') &&
  isValidStepPath(value.path) &&
  isNonNegativeSafeInt(value.offset) &&
  isValidSelectionRoot(value.root);

const isGridCell = (cell: unknown): boolean =>
  Array.isArray(cell) &&
  cell.length === 2 &&
  isDenseArrayOf(cell, isNonNegativeSafeInt);

function pushChildren(
  stack: unknown[],
  children: readonly unknown[],
  depth: number
) {
  for (let i = children.length - 1; i >= 0; i -= 1) {
    if (!Object.hasOwn(children, i)) return false;
    stack.push(children[i], depth + 1);
  }
  return true;
}

/**
 * Bounded iterative validator for structured values inside steps/records/meta/effects.
 * Prevents prototype pollution at arbitrary depth, rejects sparse arrays, functions,
 * non-finite numbers, and arbitrary class instances while optionally allowing built-in
 * structured values (`Date`, `RegExp`, `Map`, `Set`, `ArrayBuffer`, typed arrays).
 */
export function isSafeStructuredValue(
  root: unknown,
  maxDepth = 64,
  maxNodes = 100_000,
  allowBuiltIns = true
): boolean {
  const stack: unknown[] = [root, 0];
  let visited = 0;

  while (stack.length > 0) {
    const depth = stack.pop() as number;
    const value = stack.pop();
    visited += 1;
    if (visited > maxNodes) return false;

    const t = typeof value;
    if (value == null || t === 'boolean' || t === 'string') continue;
    if (t === 'number') {
      if (!Number.isFinite(value)) return false;
      continue;
    }
    if (t !== 'object') return false;

    if (allowBuiltIns) {
      const proto = Object.getPrototypeOf(value) as unknown;
      if (
        ArrayBuffer.isView(value) ||
        proto === Date.prototype ||
        proto === RegExp.prototype ||
        proto === ArrayBuffer.prototype
      ) {
        continue;
      }
      if (depth >= maxDepth) return false;
      if (value instanceof Set && proto === Set.prototype) {
        for (const entry of value) stack.push(entry, depth + 1);
        continue;
      }
      if (value instanceof Map && proto === Map.prototype) {
        for (const [k, v] of value) stack.push(k, depth + 1, v, depth + 1);
        continue;
      }
    } else if (depth >= maxDepth) {
      return false;
    }

    if (Array.isArray(value)) {
      if (!pushChildren(stack, value, depth)) return false;
      continue;
    }
    if (!isPlainRecord(value)) return false;
    for (const k of Object.keys(value)) {
      if (!isSafeObjectKey(k)) return false;
      stack.push(value[k], depth + 1);
    }
  }
  return true;
}

/** Validates an untrusted Selection payload from serialized history or replay input. */
export function isValidSelectionValue(
  value: unknown
): value is Selection | null {
  if (value == null) return true;
  if (!isPlainRecord(value)) return false;
  const kind = value.kind === undefined ? 'text' : value.kind;
  if (!isStr(kind)) return false;
  const allowed = SELECTION_KEYS[kind];
  if (!allowed || !hasOnlyKeys(value, allowed, true)) return false;
  const { root } = value;
  if (!isValidSelectionRoot(root, kind === 'node')) return false;

  switch (kind) {
    case 'text': {
      return isValidPointValue(value.anchor) && isValidPointValue(value.focus);
    }
    case 'multi-range': {
      return isDenseArrayOf(
        value.ranges,
        (r) =>
          isPlainRecord(r) &&
          hasOnlyKeys(r, 'anchor focus') &&
          isValidPointValue(r.anchor) &&
          isValidPointValue(r.focus)
      );
    }
    case 'grid': {
      return (
        isValidStepPath(value.tablePath) &&
        isGridCell(value.anchorCell) &&
        isGridCell(value.focusCell) &&
        optionalPath(value.anchorCellPath) &&
        optionalPath(value.anchorPath) &&
        optionalPath(value.focusCellPath) &&
        optionalPath(value.focusPath) &&
        (value.paths === undefined || validPaths(value.paths))
      );
    }
    case 'node': {
      return (
        validPaths(value.paths) &&
        optionalPath(value.anchorPath) &&
        optionalPath(value.focusPath) &&
        (value.mode === undefined || isStr(value.mode))
      );
    }
    case 'record': {
      return (
        isSafeNonEmptyKey(value.collection) && isDenseArrayOf(value.ids, isStr)
      );
    }
    default: {
      return false;
    }
  }
}

/** Validates an untrusted Step payload and returns an error reason or `null` when valid. */
export function validateStep(
  raw: unknown,
  options?: ValidateStepOptions
): string | null {
  const {
    allowBuiltIns = true,
    allowSetSelection = true,
    maxNodeDepth = 256,
    maxNodes = 100_000,
    maxPathDepth = 256,
    maxPropDepth = 64,
  } = options ?? {};

  if (!isPlainRecord(raw) || !isStr(raw.kind)) {
    return 'expected plain step object with string kind';
  }
  const { kind, next, path, prev, root } = raw;
  const allowed = STEP_KEYS[kind];
  if (!allowed) return `unsupported step kind "${kind}"`;
  if (!hasOnlyKeys(raw, allowed, true)) {
    return `unexpected or unsafe property on "${kind}" step`;
  }
  if (kind === 'setSelection' && !allowSetSelection) {
    return 'Forbidden step kind "setSelection" on wire';
  }

  const validVal = (v: unknown) =>
    isSafeStructuredValue(v, maxPropDepth, maxNodes, allowBuiltIns);
  const validPath = (p: unknown, allowEmpty = false) =>
    isValidStepPath(p, allowEmpty, maxPathDepth);
  const validPathRoot = (allowEmpty = false) =>
    validPath(path, allowEmpty) && isValidOptionalStepRoot(root);
  const validProps = (props: unknown, allowType = true): boolean => {
    if (!isPlainRecord(props)) return false;
    for (const k of Object.keys(props)) {
      if (!isSafeObjectKey(k) || k === 'children' || k === 'text') return false;
      const v = props[k];
      if (k === 'type') {
        if (!allowType || (v !== undefined && !isNonEmptyStr(v))) return false;
      } else if (!validVal(v)) {
        return false;
      }
    }
    return true;
  };
  const validNodes = (nodes: unknown): boolean =>
    isDenseArrayOf(nodes, (rootNode) => {
      const stack: unknown[] = [rootNode, 0];
      let visited = 0;
      while (stack.length > 0) {
        const depth = stack.pop() as number;
        const node = stack.pop();
        visited += 1;
        if (
          visited > maxNodes ||
          depth > maxNodeDepth ||
          !isPlainRecord(node)
        ) {
          return false;
        }
        const hasText = Object.hasOwn(node, 'text');
        const hasChildren = Object.hasOwn(node, 'children');
        if (
          hasText === hasChildren ||
          (hasText
            ? !isStr(node.text) || Object.hasOwn(node, 'type')
            : !Array.isArray(node.children) || !isNonEmptyStr(node.type))
        ) {
          return false;
        }
        for (const k of Object.keys(node)) {
          if (
            !isSafeObjectKey(k) ||
            (k !== 'text' &&
              k !== 'children' &&
              k !== 'type' &&
              !validVal(node[k]))
          ) {
            return false;
          }
        }
        if (
          hasChildren &&
          !pushChildren(stack, node.children as unknown[], depth)
        ) {
          return false;
        }
      }
      return true;
    });

  const checkBody = (): boolean => {
    switch (kind) {
      case 'setSelection': {
        return isValidSelectionValue(prev) && isValidSelectionValue(next);
      }
      case 'spliceText': {
        return (
          validPathRoot() &&
          isNonNegativeSafeInt(raw.offset) &&
          isStr(raw.insert) &&
          isStr(raw.removed)
        );
      }
      case 'setLeafMarks':
      case 'setProps': {
        const allowType = kind === 'setProps';
        return (
          validPathRoot() &&
          validProps(prev, allowType) &&
          validProps(next, allowType) &&
          (!allowType ||
            !Object.hasOwn(prev as Record<string, unknown>, 'type') ||
            isNonEmptyStr((next as Record<string, unknown>).type))
        );
      }
      case 'spliceChildren': {
        return (
          validPathRoot(true) &&
          isNonNegativeSafeInt(raw.index) &&
          validNodes(raw.insert) &&
          validNodes(raw.removed)
        );
      }
      case 'moveNode': {
        return (
          validPath(raw.from) &&
          validPath(raw.to) &&
          isValidOptionalStepRoot(raw.fromRoot) &&
          isValidOptionalStepRoot(raw.toRoot)
        );
      }
      case 'splitNode':
      case 'joinNodes': {
        const isJoin = kind === 'joinNodes';
        return (
          validPathRoot() &&
          (!isJoin || ((path as readonly number[]).at(-1) ?? 0) > 0) &&
          isNonNegativeSafeInt(raw.position) &&
          validProps(isJoin ? raw.prevProps : raw.props)
        );
      }
      case 'rootOp': {
        const isCreate = raw.op === 'create';
        const primary = isCreate ? next : prev;
        const secondary = isCreate ? prev : next;
        return (
          isNonMainRoot(root) &&
          (isCreate || raw.op === 'delete') &&
          validNodes(primary) &&
          (secondary === undefined || validNodes(secondary))
        );
      }
      case 'recordOp': {
        return (
          isSafeNonEmptyKey(raw.collection) &&
          isSafeNonEmptyKey(raw.id) &&
          validVal(prev) &&
          validVal(next)
        );
      }
      case 'setMeta': {
        return (
          isPlainRecord(prev) &&
          validVal(prev) &&
          isPlainRecord(next) &&
          validVal(next)
        );
      }
      default: {
        return false;
      }
    }
  };
  return checkBody() ? null : `invalid ${kind} step`;
}

/** Validates an untrusted Step payload with bounded iterative structural & key safety checks. */
export function isValidStep(raw: unknown): raw is Step {
  return validateStep(raw) === null;
}
