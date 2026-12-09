import { canonicalJsonString } from '../core/canonical-digest';
import { sha256HexSync } from '../core/sha256';
import {
  DEFAULT_TEMPLATE_LIMITS,
  type ResolvedTemplateLimits,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateConditionOp,
  type TemplateLimits,
} from './types';

/** Keys rejected across variable paths, scope objects, and cloned AST objects to prevent prototype pollution. */
export const BLOCKED_TEMPLATE_KEYS = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
]);

const CONDITION_OPS = new Set<TemplateConditionOp>([
  'above',
  'below',
  'blank',
  'equals',
  'filled',
  'includes',
  'not-equals',
  'not-includes',
]);

const SAFE_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** Matches inline `{{variable.path}}` expressions inside text runs. */
export const INLINE_TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

const MAX_PATH_LENGTH = 160;
const MAX_PATH_SEGMENTS = 8;
const MAX_OPERAND_STRING_LENGTH = 512;

export const isPlainTemplateObject = (
  value: unknown
): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

/** Resolve optional `TemplateLimits` against safe defaults. */
export const resolveTemplateLimits = (
  limits?: TemplateLimits
): ResolvedTemplateLimits => ({
  maxConditionClauses: Math.max(
    1,
    Math.min(
      limits?.maxConditionClauses ??
        DEFAULT_TEMPLATE_LIMITS.maxConditionClauses,
      256
    )
  ),
  maxConditionDepth: Math.max(
    1,
    Math.min(
      limits?.maxConditionDepth ?? DEFAULT_TEMPLATE_LIMITS.maxConditionDepth,
      16
    )
  ),
  maxDepth: Math.max(
    4,
    Math.min(limits?.maxDepth ?? DEFAULT_TEMPLATE_LIMITS.maxDepth, 128)
  ),
  maxOutputNodes: Math.max(
    10,
    Math.min(
      limits?.maxOutputNodes ?? DEFAULT_TEMPLATE_LIMITS.maxOutputNodes,
      100_000
    )
  ),
  maxRepeatItems: Math.max(
    1,
    Math.min(
      limits?.maxRepeatItems ?? DEFAULT_TEMPLATE_LIMITS.maxRepeatItems,
      5000
    )
  ),
  maxRows: Math.max(
    1,
    Math.min(limits?.maxRows ?? DEFAULT_TEMPLATE_LIMITS.maxRows, 2000)
  ),
  maxTextLength: Math.max(
    256,
    Math.min(
      limits?.maxTextLength ?? DEFAULT_TEMPLATE_LIMITS.maxTextLength,
      1_000_000
    )
  ),
});

/** Check whether a single variable path segment is safe and valid. */
export const isSafeTemplateSegment = (segment: unknown): segment is string => {
  if (
    typeof segment !== 'string' ||
    segment.length === 0 ||
    segment.length > 64
  ) {
    return false;
  }
  if (BLOCKED_TEMPLATE_KEYS.has(segment)) return false;

  return SAFE_SEGMENT_RE.test(segment);
};

/** Check whether a dotted template variable path (e.g. `client.address.city`) is safe and valid. */
export const isSafeTemplatePath = (path: unknown): path is string => {
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.length > MAX_PATH_LENGTH
  ) {
    return false;
  }
  const parts = path.split('.');

  if (parts.length === 0 || parts.length > MAX_PATH_SEGMENTS) return false;

  return parts.every(isSafeTemplateSegment);
};

const isPrimitiveOperand = (
  value: unknown
): value is boolean | number | string =>
  (typeof value === 'string' && value.length <= MAX_OPERAND_STRING_LENGTH) ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value));

/** Runtime type guard validating a `TemplateCondition` tree within clause and depth limits. */
export const isTemplateCondition = (
  value: unknown,
  limits?: Pick<TemplateLimits, 'maxConditionClauses' | 'maxConditionDepth'>
): value is TemplateCondition => {
  const maxDepth = limits?.maxConditionDepth ?? 8;
  const maxClauses =
    limits?.maxConditionClauses ?? DEFAULT_TEMPLATE_LIMITS.maxConditionClauses;
  let clauses = 0;

  const visit = (node: unknown, depth: number): boolean => {
    if (depth > maxDepth || !isPlainTemplateObject(node)) return false;
    const keys = Object.keys(node);

    if (keys.length === 0) return false;

    for (const k of keys) {
      if (BLOCKED_TEMPLATE_KEYS.has(k)) return false;
    }

    if (Object.hasOwn(node, 'all')) {
      if (
        keys.length !== 1 ||
        !Array.isArray(node.all) ||
        node.all.length < 2
      ) {
        return false;
      }

      return node.all.every((child) => visit(child, depth + 1));
    }

    if (Object.hasOwn(node, 'any')) {
      if (
        keys.length !== 1 ||
        !Array.isArray(node.any) ||
        node.any.length < 2
      ) {
        return false;
      }

      return node.any.every((child) => visit(child, depth + 1));
    }

    if (Object.hasOwn(node, 'not')) {
      if (keys.length !== 1) return false;

      return visit(node.not, depth + 1);
    }

    clauses += 1;
    if (clauses > maxClauses) return false;

    if (
      typeof node.var !== 'string' ||
      !isSafeTemplatePath(node.var) ||
      typeof node.op !== 'string' ||
      !CONDITION_OPS.has(node.op as TemplateConditionOp)
    ) {
      return false;
    }

    for (const k of keys) {
      if (k !== 'var' && k !== 'op' && k !== 'value') return false;
    }

    const op = node.op as TemplateConditionOp;

    if (op === 'filled' || op === 'blank') {
      return !Object.hasOwn(node, 'value') || node.value === undefined;
    }
    if (!Object.hasOwn(node, 'value')) return false;
    if (op === 'above' || op === 'below') {
      return (
        (typeof node.value === 'number' && Number.isFinite(node.value)) ||
        (typeof node.value === 'string' &&
          node.value.length <= MAX_OPERAND_STRING_LENGTH)
      );
    }

    return isPrimitiveOperand(node.value);
  };

  return visit(value, 0);
};

/** Runtime type guard validating a block-level `TemplateClauseRule`. */
export const isTemplateClauseRule = (
  value: unknown,
  limits?: Pick<TemplateLimits, 'maxConditionClauses' | 'maxConditionDepth'>
): value is TemplateClauseRule => {
  if (!isPlainTemplateObject(value)) return false;
  const keys = Object.keys(value);

  if (keys.length === 0) return false;

  for (const k of keys) {
    if (
      k !== 'if' &&
      k !== 'elseIf' &&
      k !== 'else' &&
      k !== 'repeat' &&
      k !== 'as' &&
      k !== 'keyBy' &&
      k !== 'slotId'
    ) {
      return false;
    }
  }

  const branchCount =
    (value.if !== undefined ? 1 : 0) +
    (value.elseIf !== undefined ? 1 : 0) +
    (value.else !== undefined ? 1 : 0);

  if (branchCount > 1) return false;

  if (value.if !== undefined && !isTemplateCondition(value.if, limits)) {
    return false;
  }
  if (
    value.elseIf !== undefined &&
    !isTemplateCondition(value.elseIf, limits)
  ) {
    return false;
  }
  if (value.else !== undefined && value.else !== true) {
    return false;
  }

  if (value.repeat !== undefined) {
    if (typeof value.repeat !== 'string' || !isSafeTemplatePath(value.repeat)) {
      return false;
    }
    if (
      value.as !== undefined &&
      (typeof value.as !== 'string' || !isSafeTemplateSegment(value.as))
    ) {
      return false;
    }
    if (
      value.keyBy !== undefined &&
      (typeof value.keyBy !== 'string' || !isSafeTemplatePath(value.keyBy))
    ) {
      return false;
    }
  } else if (value.as !== undefined || value.keyBy !== undefined) {
    return false;
  }

  if (
    value.slotId !== undefined &&
    (typeof value.slotId !== 'string' || value.slotId.length === 0)
  ) {
    return false;
  }

  return branchCount > 0 || value.repeat !== undefined;
};

/** Build a null-prototype scope object stripping unsafe keys (`__proto__`, `constructor`, `prototype`). */
export const createSafeScope = (
  data: Readonly<Record<string, unknown>> | undefined | null
): Record<string, unknown> => {
  const scope: Record<string, unknown> = Object.create(null);

  if (!data || typeof data !== 'object') return scope;
  for (const key of Object.keys(data)) {
    if (BLOCKED_TEMPLATE_KEYS.has(key)) continue;
    scope[key] = data[key];
  }

  return scope;
};

/**
 * Resolve a dotted path inside a scope. Checks flat dotted keys first (for
 * `#1` variable records keyed by dotted path like `'client.name'`), then walks
 * nested plain objects safely.
 */
export const readScopePath = (
  scope: Readonly<Record<string, unknown>>,
  path: string
): Readonly<{ found: boolean; value: unknown }> => {
  if (!isSafeTemplatePath(path)) return { found: false, value: undefined };

  if (Object.hasOwn(scope, path)) {
    const direct = scope[path];

    if (direct !== undefined) {
      return { found: true, value: direct };
    }
  }

  const parts = path.split('.');
  let current: unknown = scope;

  for (const part of parts) {
    if (BLOCKED_TEMPLATE_KEYS.has(part)) {
      return { found: false, value: undefined };
    }
    if (
      current === null ||
      typeof current !== 'object' ||
      Array.isArray(current)
    ) {
      return { found: false, value: undefined };
    }
    const rec = current as Record<string, unknown>;

    if (!Object.hasOwn(rec, part)) {
      return { found: false, value: undefined };
    }
    current = rec[part];
  }

  return { found: current !== undefined, value: current };
};

/** Check whether a resolved variable value counts as filled. */
const isTemplateValueFilled = (value: unknown): boolean => {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;

  return false;
};

/** Evaluate a `TemplateCondition` against a safe scope (unified two-valued evaluator). */
export const evaluateTemplateCondition = (
  condition: TemplateCondition,
  scope: Readonly<Record<string, unknown>>
): boolean => {
  if ('all' in condition) {
    return condition.all.every((child) =>
      evaluateTemplateCondition(child, scope)
    );
  }
  if ('any' in condition) {
    return condition.any.some((child) =>
      evaluateTemplateCondition(child, scope)
    );
  }
  if ('not' in condition) {
    return !evaluateTemplateCondition(condition.not, scope);
  }

  const { found, value: actual } = readScopePath(scope, condition.var);

  switch (condition.op) {
    case 'filled': {
      return found && isTemplateValueFilled(actual);
    }
    case 'blank': {
      return !found || !isTemplateValueFilled(actual);
    }
    case 'equals': {
      return found && actual === condition.value;
    }
    case 'not-equals': {
      return !found || actual !== condition.value;
    }
    case 'above': {
      if (!found) return false;
      if (typeof actual === 'number' && typeof condition.value === 'number') {
        return Number.isFinite(actual) && actual > condition.value;
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return actual > condition.value;
      }

      return false;
    }
    case 'below': {
      if (!found) return false;
      if (typeof actual === 'number' && typeof condition.value === 'number') {
        return Number.isFinite(actual) && actual < condition.value;
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return actual < condition.value;
      }

      return false;
    }
    case 'includes': {
      if (!found || condition.value === undefined) return false;
      if (Array.isArray(actual)) {
        return actual.includes(condition.value);
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return actual.includes(condition.value);
      }

      return false;
    }
    case 'not-includes': {
      if (!found || condition.value === undefined) return true;
      if (Array.isArray(actual)) {
        return !actual.includes(condition.value);
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return !actual.includes(condition.value);
      }

      return true;
    }
    default: {
      return false;
    }
  }
};

/** Collect all unique variable paths referenced by a `TemplateCondition`. */
export const collectConditionVariables = (
  condition: TemplateCondition
): readonly string[] => {
  const out = new Set<string>();

  const visit = (node: TemplateCondition): void => {
    if ('all' in node) {
      for (const child of node.all) visit(child);
    } else if ('any' in node) {
      for (const child of node.any) visit(child);
    } else if ('not' in node) {
      visit(node.not);
    } else {
      out.add(node.var);
    }
  };

  visit(condition);

  return [...out];
};

/** Format a resolved template variable value to display text deterministically. */
export const formatTemplateValue = (
  value: unknown,
  format?: string
): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') {
    if (format === 'uppercase') return value.toUpperCase();
    if (format === 'lowercase') return value.toLowerCase();

    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    if (format === 'fixed2') return value.toFixed(2);
    if (format === 'integer') return String(Math.round(value));

    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== null && item !== undefined)
      .map((item) => formatTemplateValue(item))
      .join(', ');
  }

  return '';
};

const utf8ByteLength = (str: string): number => {
  let bytes = 0;

  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);

    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);

      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
};

/**
 * Derive an injective, deterministic 128-bit node/slot ID from a seed and tuple
 * of segments using unambiguous UTF-8 byte-length prefixing and synchronous
 * pure-TS SHA-256. Output prefix `tpl_` is disjoint from internal filler IDs
 * (`fill.*`, `cur-fill.*`, `inc-fill.*`).
 */
export const deriveTemplateNodeId = (
  idSeed: string,
  ...segments: ReadonlyArray<number | string>
): string => {
  const parts: string[] = [`${utf8ByteLength(idSeed)}:${idSeed}`];

  for (const segment of segments) {
    const str = typeof segment === 'number' ? `n:${segment}` : `s:${segment}`;

    parts.push(`${utf8ByteLength(str)}:${str}`);
  }

  const hex = sha256HexSync(`tpl-v1|${parts.join('|')}`);

  return `tpl_${hex.slice(0, 32)}`;
};

/** Compute a deterministic SHA-256 digest of any JSON-compatible AST subtree. */
export const computeTemplateSubtreeDigest = (value: unknown): string =>
  sha256HexSync(canonicalJsonString(value));

/** Clone a plain JSON value while stripping unsafe keys and enforcing depth limits. */
export const cloneTemplateJson = (
  value: unknown,
  maxDepth: number,
  depth = 0,
  onLimit?: () => void
): unknown => {
  if (value === null || value === undefined) return value;
  const type = typeof value;

  if (type === 'string' || type === 'number' || type === 'boolean') {
    return value;
  }
  if (depth > maxDepth) {
    onLimit?.();

    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      cloneTemplateJson(item, maxDepth, depth + 1, onLimit)
    );
  }
  if (isPlainTemplateObject(value)) {
    const out: Record<string, unknown> = {};

    for (const key of Object.keys(value)) {
      if (BLOCKED_TEMPLATE_KEYS.has(key)) continue;
      out[key] = cloneTemplateJson(value[key], maxDepth, depth + 1, onLimit);
    }

    return out;
  }

  return undefined;
};

/** Check whether an AST node is a text leaf. */
export const isTemplateTextLeaf = (
  node: unknown
): node is Readonly<Record<string, unknown> & { text: string }> =>
  isPlainTemplateObject(node) && typeof node.text === 'string';

const haveSameLeafMarks = (
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean => {
  const keysA = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const keysB = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );

  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }

  return true;
};

/** One coalesced run of adjacent text leaves sharing identical marks under a parent block. */
export type CoalescedTextRun = Readonly<{
  endChildIndex: number;
  leaves: ReadonlyArray<
    Readonly<{ childIndex: number; endOffset: number; startOffset: number }>
  >;
  startChildIndex: number;
  text: string;
}>;

/** Group contiguous identical-mark text leaves under one parent into coalesced runs. */
export const buildCoalescedTextRuns = (
  children: readonly unknown[]
): readonly CoalescedTextRun[] => {
  const runs: CoalescedTextRun[] = [];
  let i = 0;

  while (i < children.length) {
    const first = children[i];

    if (!isTemplateTextLeaf(first)) {
      i += 1;
      continue;
    }

    const leaves: Array<{
      childIndex: number;
      endOffset: number;
      startOffset: number;
    }> = [];
    let offset = 0;
    const parts: string[] = [];
    const startChildIndex = i;

    while (i < children.length) {
      const candidate = children[i];

      if (!isTemplateTextLeaf(candidate)) break;
      if (i > startChildIndex && !haveSameLeafMarks(first, candidate)) break;
      const len = candidate.text.length;

      leaves.push({
        childIndex: i,
        endOffset: offset + len,
        startOffset: offset,
      });
      parts.push(candidate.text);
      offset += len;
      i += 1;
    }

    runs.push(
      Object.freeze({
        endChildIndex: i - 1,
        leaves: Object.freeze(leaves),
        startChildIndex,
        text: parts.join(''),
      })
    );
  }

  return runs;
};

/** One inline `{{var}}` token mapped back to exact child-leaf anchor/focus coordinates. */
export type LocatedInlineToken = Readonly<{
  anchorChildIndex: number;
  anchorOffset: number;
  focusChildIndex: number;
  focusOffset: number;
  path: string;
  raw: string;
  valid: boolean;
}>;

const mapRunOffsetToLeaf = (
  run: CoalescedTextRun,
  runOffset: number,
  isEnd: boolean
): Readonly<{ childIndex: number; offset: number }> => {
  for (const leaf of run.leaves) {
    if (isEnd) {
      if (runOffset <= leaf.endOffset && runOffset > leaf.startOffset) {
        return {
          childIndex: leaf.childIndex,
          offset: runOffset - leaf.startOffset,
        };
      }
    } else if (runOffset >= leaf.startOffset && runOffset < leaf.endOffset) {
      return {
        childIndex: leaf.childIndex,
        offset: runOffset - leaf.startOffset,
      };
    }
  }
  const last = run.leaves.at(-1);

  if (!last) return { childIndex: run.startChildIndex, offset: 0 };

  return {
    childIndex: last.childIndex,
    offset: last.endOffset - last.startOffset,
  };
};

/** Scan coalesced identical-mark text runs under one parent block for inline `{{var}}` tokens. */
export const scanLocatedInlineTokens = (
  children: readonly unknown[]
): readonly LocatedInlineToken[] => {
  const runs = buildCoalescedTextRuns(children);
  const out: LocatedInlineToken[] = [];

  for (const run of runs) {
    if (!run.text.includes('{{')) continue;
    INLINE_TOKEN_RE.lastIndex = 0;

    let match = INLINE_TOKEN_RE.exec(run.text);

    while (match !== null) {
      const raw = match[0];
      const expr = match[1].trim();
      const start = match.index;
      const end = start + raw.length;
      const anchor = mapRunOffsetToLeaf(run, start, false);
      const focus = mapRunOffsetToLeaf(run, end, true);

      out.push(
        Object.freeze({
          anchorChildIndex: anchor.childIndex,
          anchorOffset: anchor.offset,
          focusChildIndex: focus.childIndex,
          focusOffset: focus.offset,
          path: expr,
          raw,
          valid: isSafeTemplatePath(expr),
        })
      );
      match = INLINE_TOKEN_RE.exec(run.text);
    }
  }

  return out;
};
