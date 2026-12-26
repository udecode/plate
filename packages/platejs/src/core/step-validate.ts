import { isSafeObjectKey } from './clone';
import { isString as isStr, nonEmptyString } from './plugin-utils';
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

const { getPrototypeOf: protoOf, hasOwn, keys: objKeys } = Object;
const isNonEmptyStr = (v: unknown): v is string =>
  nonEmptyString(v) !== undefined;

/** Normalizes `'main'` to `undefined` so all main-root reads and writes share one canonical representation. */
export const normalizeRoot = (root?: string): string | undefined =>
  root === undefined || root === 'main' ? undefined : root;

/** Returns true only for plain object literals or null-prototype records. */
export const isPlainRecord = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = protoOf(v) as unknown;
  return proto === Object.prototype || proto === null;
};

export const isNonNegativeSafeInt = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 0;

export const isSafeNonEmptyKey = (v: unknown): v is string =>
  isNonEmptyStr(v) && isSafeObjectKey(v);

export const isDenseArrayOf = (
  arr: unknown,
  pred: (item: unknown) => boolean
): arr is readonly unknown[] =>
  Array.isArray(arr) && arr.every((x, i) => hasOwn(arr, i) && pred(x));

const hasOnlyKeys = (
  rec: Record<string, unknown>,
  keys: string,
  allowKind = false
): boolean => {
  const allowed = keys.split(' ');
  return objKeys(rec).every(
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

const optPath = (p: unknown) => p === undefined || isValidStepPath(p);
const validPaths = (p: unknown) => isDenseArrayOf(p, (x) => isValidStepPath(x));
const isNonMainRoot = (r: unknown) => isSafeNonEmptyKey(r) && r !== 'main';
const isOptStepRoot = (r: unknown) => r === undefined || isNonMainRoot(r);
const isSelRoot = (r: unknown, allowNull = false) =>
  r === undefined || (allowNull && r === null) || isSafeNonEmptyKey(r);

const isValidPoint = (v: unknown) =>
  isPlainRecord(v) &&
  hasOnlyKeys(v, 'offset path root') &&
  isValidStepPath(v.path) &&
  isNonNegativeSafeInt(v.offset) &&
  isSelRoot(v.root);

const isGridCell = (c: unknown) =>
  Array.isArray(c) && c.length === 2 && isDenseArrayOf(c, isNonNegativeSafeInt);

function pushKids(stack: unknown[], kids: readonly unknown[], depth: number) {
  for (let i = kids.length - 1; i >= 0; i -= 1) {
    if (!hasOwn(kids, i)) return false;
    stack.push(kids[i], depth + 1);
  }
  return true;
}

/** Bounded iterative validator for structured values inside steps, records, meta, and effects. */
export function isSafeStructuredValue(
  root: unknown,
  maxDepth = 64,
  maxNodes = 100_000,
  allowBuiltIns = true
): boolean {
  const stack: unknown[] = [root, 0];
  let visited = 0;
  while (stack.length) {
    const depth = stack.pop() as number;
    const val = stack.pop();
    visited += 1;
    if (visited > maxNodes) return false;
    const t = typeof val;
    if (val == null || t === 'boolean' || t === 'string') continue;
    if (t === 'number') {
      if (!Number.isFinite(val)) return false;
      continue;
    }
    if (t !== 'object') return false;
    if (allowBuiltIns) {
      const proto = protoOf(val) as unknown;
      if (
        ArrayBuffer.isView(val) ||
        proto === Date.prototype ||
        proto === RegExp.prototype ||
        proto === ArrayBuffer.prototype
      ) {
        continue;
      }
      if (depth >= maxDepth) return false;
      if (val instanceof Set && proto === Set.prototype) {
        for (const x of val) stack.push(x, depth + 1);
        continue;
      }
      if (val instanceof Map && proto === Map.prototype) {
        for (const [k, v] of val) stack.push(k, depth + 1, v, depth + 1);
        continue;
      }
    } else if (depth >= maxDepth) {
      return false;
    }
    if (Array.isArray(val)) {
      if (!pushKids(stack, val, depth)) return false;
      continue;
    }
    if (!isPlainRecord(val)) return false;
    for (const k of objKeys(val)) {
      if (!isSafeObjectKey(k)) return false;
      stack.push(val[k], depth + 1);
    }
  }
  return true;
}

/** Validates an untrusted Selection payload from serialized history or replay input. */
export function isValidSelectionValue(v: unknown): v is Selection | null {
  if (v == null) return true;
  if (!isPlainRecord(v)) return false;
  const kind = v.kind === undefined ? 'text' : v.kind;
  const allowed = isStr(kind) ? SELECTION_KEYS[kind] : undefined;
  if (
    !allowed ||
    !hasOnlyKeys(v, allowed, true) ||
    !isSelRoot(v.root, kind === 'node')
  ) {
    return false;
  }
  return kind === 'text'
    ? isValidPoint(v.anchor) && isValidPoint(v.focus)
    : kind === 'multi-range'
      ? isDenseArrayOf(
          v.ranges,
          (r) =>
            isPlainRecord(r) &&
            hasOnlyKeys(r, 'anchor focus') &&
            isValidPoint(r.anchor) &&
            isValidPoint(r.focus)
        )
      : kind === 'grid'
        ? isValidStepPath(v.tablePath) &&
          isGridCell(v.anchorCell) &&
          isGridCell(v.focusCell) &&
          [v.anchorCellPath, v.anchorPath, v.focusCellPath, v.focusPath].every(
            optPath
          ) &&
          (v.paths === undefined || validPaths(v.paths))
        : kind === 'node'
          ? validPaths(v.paths) &&
            optPath(v.anchorPath) &&
            optPath(v.focusPath) &&
            (v.mode === undefined || isStr(v.mode))
          : kind === 'record' &&
            isSafeNonEmptyKey(v.collection) &&
            isDenseArrayOf(v.ids, isStr);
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
  const validPR = (allowEmpty = false) =>
    validPath(path, allowEmpty) && isOptStepRoot(root);
  const validProps = (props: unknown, allowType = true): boolean => {
    if (!isPlainRecord(props)) return false;
    for (const k of objKeys(props)) {
      if (!isSafeObjectKey(k) || k === 'children' || k === 'text') return false;
      const v = props[k];
      if (k === 'type') {
        if (!allowType || (v !== undefined && !isNonEmptyStr(v))) return false;
      } else if (!validVal(v)) return false;
    }
    return true;
  };
  const validNodes = (nodes: unknown): boolean =>
    isDenseArrayOf(nodes, (rootNode) => {
      const stack: unknown[] = [rootNode, 0];
      let visited = 0;
      while (stack.length) {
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
        const hasText = hasOwn(node, 'text');
        const hasChildren = hasOwn(node, 'children');
        if (
          hasText === hasChildren ||
          (hasText
            ? !isStr(node.text) || hasOwn(node, 'type')
            : !Array.isArray(node.children) || !isNonEmptyStr(node.type))
        ) {
          return false;
        }
        for (const k of objKeys(node)) {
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
          !pushKids(stack, node.children as unknown[], depth)
        ) {
          return false;
        }
      }
      return true;
    });

  const isCreate = raw.op === 'create';
  const sec = isCreate ? prev : next;
  const ok =
    kind === 'setSelection'
      ? isValidSelectionValue(prev) && isValidSelectionValue(next)
      : kind === 'spliceText'
        ? validPR() &&
          isNonNegativeSafeInt(raw.offset) &&
          isStr(raw.insert) &&
          isStr(raw.removed)
        : kind === 'setLeafMarks' || kind === 'setProps'
          ? validPR() &&
            validProps(prev, kind === 'setProps') &&
            validProps(next, kind === 'setProps') &&
            (kind !== 'setProps' ||
              !hasOwn(prev as Record<string, unknown>, 'type') ||
              isNonEmptyStr((next as Record<string, unknown>).type))
          : kind === 'spliceChildren'
            ? validPR(true) &&
              isNonNegativeSafeInt(raw.index) &&
              validNodes(raw.insert) &&
              validNodes(raw.removed)
            : kind === 'moveNode'
              ? validPath(raw.from) &&
                validPath(raw.to) &&
                isOptStepRoot(raw.fromRoot) &&
                isOptStepRoot(raw.toRoot)
              : kind === 'splitNode' || kind === 'joinNodes'
                ? validPR() &&
                  (kind !== 'joinNodes' ||
                    ((path as readonly number[]).at(-1) ?? 0) > 0) &&
                  isNonNegativeSafeInt(raw.position) &&
                  validProps(kind === 'joinNodes' ? raw.prevProps : raw.props)
                : kind === 'rootOp'
                  ? isNonMainRoot(root) &&
                    (isCreate || raw.op === 'delete') &&
                    validNodes(isCreate ? next : prev) &&
                    (sec === undefined || validNodes(sec))
                  : kind === 'recordOp'
                    ? isSafeNonEmptyKey(raw.collection) &&
                      isSafeNonEmptyKey(raw.id) &&
                      validVal(prev) &&
                      validVal(next)
                    : kind === 'setMeta' &&
                      isPlainRecord(prev) &&
                      validVal(prev) &&
                      isPlainRecord(next) &&
                      validVal(next);
  return ok ? null : `invalid ${kind} step`;
}

/** Validates an untrusted Step payload with bounded iterative structural & key safety checks. */
export const isValidStep = (raw: unknown): raw is Step =>
  validateStep(raw) === null;
