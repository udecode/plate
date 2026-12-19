import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isSafeObjectKey,
  isTextNode,
} from '../core';

/** Named reusable document template containing a base value and optional required slots. */
export interface DocumentTemplate {
  readonly id: string;
  readonly name: string;
  readonly requiredSlots?: readonly string[];
  readonly value: DocumentValue;
}

const SLOT_KEY_RE = /^[a-zA-Z0-9_.-]+$/;
const SAFE_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/**
 * Strictly O(n) linear scanner for `{{ expr }}` tokens without regex backtracking.
 * Caches the next `}}` index so repeated unmatched `{{` sequences never degrade quadratically.
 */
function scanTemplateTokens(
  raw: string,
  onToken: (full: string, expr: string) => string
): string {
  const n = raw.length;
  let cursor = 0;
  let nextClose = -2;
  let out = '';
  let lastAppend = 0;

  while (cursor < n) {
    const open = raw.indexOf('{{', cursor);
    if (open === -1) break;
    if (nextClose !== -1 && nextClose < open + 2) {
      nextClose = raw.indexOf('}}', open + 2);
    }
    if (nextClose === -1) break;

    let innerBrace = -1;
    for (let j = open + 2; j < nextClose; j += 1) {
      const ch = raw.charCodeAt(j);
      if (ch === 123 || ch === 125) {
        innerBrace = j;
        break;
      }
    }
    if (innerBrace !== -1) {
      cursor = raw.charCodeAt(innerBrace) === 123 ? innerBrace : innerBrace + 1;
      continue;
    }

    const expr = raw.slice(open + 2, nextClose).trim();
    if (expr.length === 0) {
      cursor = nextClose + 2;
      continue;
    }
    const full = raw.slice(open, nextClose + 2);
    const replacement = onToken(full, expr);
    if (open > lastAppend) out += raw.slice(lastAppend, open);
    out += replacement;
    lastAppend = nextClose + 2;
    cursor = nextClose + 2;
  }

  if (lastAppend === 0) return raw;
  if (lastAppend < n) out += raw.slice(lastAppend);
  return out;
}

const BLOCKED_TEMPLATE_KEYS = new Set([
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

const MAX_PATH_LENGTH = 160;
const MAX_PATH_SEGMENTS = 8;
const MAX_OPERAND_STRING_LENGTH = 512;

function replaceSlots(
  raw: string,
  vars: Readonly<Record<string, string>>
): string {
  return scanTemplateTokens(raw, (full, key) =>
    SLOT_KEY_RE.test(key) && isSafeObjectKey(key) && Object.hasOwn(vars, key)
      ? vars[key]
      : full
  );
}

function substituteNodes(
  nodes: readonly Descendant[],
  vars: Readonly<Record<string, string>>
): Descendant[] {
  return nodes.map((node) => {
    if (isTextNode(node)) {
      const cloned = cloneValue(node);
      return {
        ...cloned,
        text: replaceSlots(cloned.text, vars),
      };
    }
    const cloned = cloneValue(node) as Record<string, unknown>;
    for (const k of Object.keys(cloned)) {
      if (k === 'children' || k === 'type' || !isSafeObjectKey(k)) continue;
      if (typeof cloned[k] === 'string') {
        cloned[k] = replaceSlots(cloned[k], vars);
      }
    }
    cloned.children = substituteNodes(node.children, vars);
    return cloned as unknown as Descendant;
  });
}

/**
 * Governed document template instantiation (backs api/pro/registry/governance/template-worker).
 */
export function instantiateTemplate(
  template: DocumentTemplate,
  variables: Readonly<Record<string, string>>
): DocumentValue {
  for (const req of template.requiredSlots ?? []) {
    if (
      !isSafeObjectKey(req) ||
      !Object.hasOwn(variables, req) ||
      variables[req].length === 0
    ) {
      throw new Error(`Missing required template variable "${req}"`);
    }
  }
  const cloned = cloneValue(template.value);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (cloned.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(cloned.roots)) {
      if (!isSafeObjectKey(rKey) || !Object.hasOwn(cloned.roots, rKey)) {
        continue;
      }
      nextRoots[rKey] = substituteNodes(cloned.roots[rKey], variables);
    }
  }
  return {
    ...cloned,
    children: substituteNodes(cloned.children, variables),
    meta: {
      ...(cloned.meta ? cloneValue(cloned.meta) : {}),
      templateId: template.id,
    },
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
}

/** Primitive or structured value kind supported by template fields and variables. */
export type TemplateValueKind =
  | 'array'
  | 'boolean'
  | 'date'
  | 'json'
  | 'number'
  | 'string';

/** Comparison operator supported inside a template condition predicate. */
export type TemplateConditionOp =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

/** Leaf comparison test checking a template variable against an operator and value. */
export type TemplateConditionTest = Readonly<{
  op: TemplateConditionOp;
  value?: boolean | number | string;
  var: string;
}>;

/** Boolean expression tree combining template condition tests with logical operators. */
export type TemplateCondition =
  | TemplateConditionTest
  | Readonly<{ all: readonly TemplateCondition[] }>
  | Readonly<{ any: readonly TemplateCondition[] }>
  | Readonly<{ not: TemplateCondition }>;

/** Conditional or repeat directive attached to a template document block or row. */
export type TemplateClauseRule = Readonly<{
  as?: string;
  else?: true;
  elseIf?: TemplateCondition;
  if?: TemplateCondition;
  keyBy?: string;
  repeat?: string;
  slotId?: string;
}>;

/** Optional resource limits bounding template compilation depth, nodes, and rows. */
export type TemplateLimits = Readonly<{
  maxConditionClauses?: number;
  maxConditionDepth?: number;
  maxDepth?: number;
  maxOutputNodes?: number;
  maxRepeatItems?: number;
  maxRows?: number;
  maxTextLength?: number;
}>;

/** Fully resolved numeric limits enforced during template compilation. */
export type ResolvedTemplateLimits = Readonly<{
  maxConditionClauses: number;
  maxConditionDepth: number;
  maxDepth: number;
  maxOutputNodes: number;
  maxRepeatItems: number;
  maxRows: number;
  maxTextLength: number;
}>;

/** Default safety limits applied when compiling templates or running mail merges. */
export const DEFAULT_TEMPLATE_LIMITS: ResolvedTemplateLimits = Object.freeze({
  maxConditionClauses: 32,
  maxConditionDepth: 8,
  maxDepth: 16,
  maxOutputNodes: 10_000,
  maxRepeatItems: 500,
  maxRows: 1000,
  maxTextLength: 100_000,
});

/** Policy determining how missing template variables are rendered or reported. */
export type TemplateMissingPolicy = 'blank' | 'error' | 'keep';
/** View mode distinguishing template authoring from live compiled output. */
export type TemplateProjectionMode = 'author' | 'live';

/** Element type names recognized by the template compiler and schema extractor. */
export type TemplateNodeTypes = Readonly<{
  details: string;
  field: string;
  paragraph: string;
  summary: string;
  table: string;
  tableCell: string;
  tableHeaderCell: string;
  tableRow: string;
}>;

/** Default Plate element type names used by template compilation. */
export const DEFAULT_TEMPLATE_NODE_TYPES: TemplateNodeTypes = Object.freeze({
  details: 'details',
  field: 'field',
  paragraph: 'paragraph',
  summary: 'summary',
  table: 'table',
  tableCell: 'tableCell',
  tableHeaderCell: 'tableHeaderCell',
  tableRow: 'tableRow',
});

/** Minimal structural document shape accepted as input by template helpers. */
export type TemplateDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Allowed value type for a prefilled or submitted template form field. */
export type TemplateFieldValue = boolean | number | string | readonly string[];

/** Role-scoped map of prefilled template field values produced during compilation. */
export type TemplateFieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, TemplateFieldValue>>;
}>;

/** Machine-readable error code classifying a template validation or compile problem. */
export type TemplateCompileProblemCode =
  | 'dangling-condition-ref'
  | 'duplicate-field-id'
  | 'duplicate-node-id'
  | 'forbidden-rule-target'
  | 'invalid-repeat-data'
  | 'invalid-rule'
  | 'invalid-token'
  | 'limit-exceeded'
  | 'missing-variable'
  | 'orphan-branch';

/** Problem record describing a validation or compilation error in a template. */
export type TemplateCompileProblem = Readonly<{
  code: TemplateCompileProblemCode;
  detail: string;
  path?: ReadonlyArray<number | string>;
}>;

/** Options configuring limits, prefill role, and node types for template analysis. */
export type TemplateCompileOptions = Readonly<{
  limits?: TemplateLimits;
  prefillRole?: string;
  types?: Partial<TemplateNodeTypes>;
}>;

/** Input data and policy options for compiling a template document. */
export type TemplateCompileInput = Readonly<{
  data: Readonly<Record<string, unknown>>;
  flattenPrefilled?: boolean;
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  prefillRole?: string;
  types?: Partial<TemplateNodeTypes>;
}>;

/** Metrics reporting expanded rows, pruned branches, and substitutions during compilation. */
export type TemplateCompileStats = Readonly<{
  expandedRows: number;
  flattenedFields: number;
  outputNodes: number;
  prefilledFields: number;
  prunedBranches: number;
  substitutedTokens: number;
}>;

/** Result union returning either a compiled template document or compile problems. */
export type TemplateCompileResult =
  | Readonly<{
      document: TemplateDocumentInput;
      ok: true;
      prefillSubmission: TemplateFieldSubmission;
      stats: TemplateCompileStats;
    }>
  | Readonly<{
      ok: false;
      problems: readonly [TemplateCompileProblem, ...TemplateCompileProblem[]];
    }>;

/** Summary metadata for an interactive form field discovered in a template. */
export type TemplateFieldSummary = Readonly<{
  fieldId: string;
  inConditionalBranch: boolean;
  inRepeatKey?: string;
  kind: string;
  label: string;
  name?: string;
  options?: ReadonlyArray<Readonly<{ label: string; value: string }>>;
  required: boolean;
  role: string;
}>;

/** Summary metadata for a repeating clause and its bound item variables. */
export type TemplateRepeatSummary = Readonly<{
  aliases?: readonly string[];
  as: string;
  bareVariables?: readonly string[];
  fieldNames: readonly string[];
  itemVariables: readonly string[];
  key: string;
}>;

/** Extracted summary of variables, fields, repeats, roles, and problems in a template. */
export type TemplateSchemaSummary = Readonly<{
  conditionVariables: readonly string[];
  fields: readonly TemplateFieldSummary[];
  lockedBlockCount: number;
  problems: readonly TemplateCompileProblem[];
  repeats: readonly TemplateRepeatSummary[];
  roles: readonly string[];
  tokenVariables: readonly string[];
  variables: readonly string[];
}>;

/** Single recipient record and variable bindings for a batch mail merge. */
export type TemplateMergeRow = Readonly<{
  data: Readonly<Record<string, unknown>>;
  recipientId: string;
}>;

/** Configuration options controlling compilation and CSV output for batch mail merge. */
export type TemplateMergeOptions = Readonly<{
  flattenPrefilled?: boolean;
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  prefillRole?: string;
  summaryColumns?: readonly string[];
  types?: Partial<TemplateNodeTypes>;
}>;

/** Compilation outcome for one recipient packet in a batch mail merge. */
export type TemplateMergePacketResult =
  | Readonly<{
      document: TemplateDocumentInput;
      ok: true;
      prefillSubmission: TemplateFieldSubmission;
      recipientId: string;
      stats: TemplateCompileStats;
    }>
  | Readonly<{
      ok: false;
      problems: readonly [TemplateCompileProblem, ...TemplateCompileProblem[]];
      recipientId: string;
    }>;

/** Aggregate result of a batch mail merge including per-recipient packets and CSV summary. */
export type TemplateBatchMergeResult = Readonly<{
  ok: boolean;
  packets: readonly TemplateMergePacketResult[];
  problems: readonly TemplateCompileProblem[];
  summaryCsv: string;
}>;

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Checks whether a template path segment is syntactically valid and prototype-safe. */
export function isSafeTemplateSegment(segment: unknown): segment is string {
  if (
    typeof segment !== 'string' ||
    segment.length === 0 ||
    segment.length > 64
  ) {
    return false;
  }
  if (BLOCKED_TEMPLATE_KEYS.has(segment)) return false;
  return SAFE_SEGMENT_RE.test(segment);
}

/** Checks whether a dot-delimited template variable path is safe and within bounds. */
export function isSafeTemplatePath(path: unknown): path is string {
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
}

function isPrimitiveOperand(
  value: unknown
): value is boolean | number | string {
  return (
    (typeof value === 'string' && value.length <= MAX_OPERAND_STRING_LENGTH) ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/** Validates whether an unknown value is a well-formed `TemplateCondition` within limits. */
export function isTemplateCondition(
  value: unknown,
  limits?: Pick<TemplateLimits, 'maxConditionClauses' | 'maxConditionDepth'>
): value is TemplateCondition {
  const maxDepth = limits?.maxConditionDepth ?? 8;
  const maxClauses =
    limits?.maxConditionClauses ?? DEFAULT_TEMPLATE_LIMITS.maxConditionClauses;
  let clauses = 0;

  const visit = (node: unknown, depth: number): boolean => {
    if (depth > maxDepth || !isPlainObject(node)) return false;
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
}

/** Validates whether an unknown value is a well-formed `TemplateClauseRule` within limits. */
export function isTemplateClauseRule(
  value: unknown,
  limits?: Pick<TemplateLimits, 'maxConditionClauses' | 'maxConditionDepth'>
): value is TemplateClauseRule {
  if (!isPlainObject(value)) return false;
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
}

function readScopePath(
  scope: Readonly<Record<string, unknown>>,
  path: string
): { readonly found: boolean; readonly value: unknown } {
  if (!isSafeTemplatePath(path)) return { found: false, value: undefined };
  const segments = path.split('.');
  let current: unknown = scope;
  for (const segment of segments) {
    if (BLOCKED_TEMPLATE_KEYS.has(segment)) {
      return { found: false, value: undefined };
    }
    if (
      typeof current !== 'object' ||
      current === null ||
      Array.isArray(current) ||
      !Object.hasOwn(current, segment)
    ) {
      return { found: false, value: undefined };
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return { found: true, value: current };
}

function isFilledValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/** Formats an arbitrary template variable value as a display string. */
export function formatTemplateValue(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    return value.map(formatTemplateValue).filter(Boolean).join(', ');
  }
  if (typeof value === 'bigint' || typeof value === 'symbol') {
    return String(value);
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return '';
    }
  }
  return '';
}

/** Evaluates a `TemplateCondition` tree against a variable scope object. */
export function evaluateTemplateCondition(
  condition: TemplateCondition,
  scope: Readonly<Record<string, unknown>>
): boolean {
  if ('all' in condition) {
    return condition.all.every((c) => evaluateTemplateCondition(c, scope));
  }
  if ('any' in condition) {
    return condition.any.some((c) => evaluateTemplateCondition(c, scope));
  }
  if ('not' in condition) {
    return !evaluateTemplateCondition(condition.not, scope);
  }
  const { value } = readScopePath(scope, condition.var);
  switch (condition.op) {
    case 'filled': {
      return isFilledValue(value);
    }
    case 'blank': {
      return !isFilledValue(value);
    }
    case 'equals': {
      return value === condition.value;
    }
    case 'not-equals': {
      return value !== condition.value;
    }
    case 'above': {
      const a = typeof value === 'number' ? value : Number(value);
      const b =
        typeof condition.value === 'number'
          ? condition.value
          : Number(condition.value);
      return Number.isFinite(a) && Number.isFinite(b) && a > b;
    }
    case 'below': {
      const a = typeof value === 'number' ? value : Number(value);
      const b =
        typeof condition.value === 'number'
          ? condition.value
          : Number(condition.value);
      return Number.isFinite(a) && Number.isFinite(b) && a < b;
    }
    case 'includes': {
      if (Array.isArray(value)) return value.includes(condition.value);
      if (typeof value === 'string' && typeof condition.value === 'string') {
        return value.includes(condition.value);
      }
      return false;
    }
    case 'not-includes': {
      if (Array.isArray(value)) return !value.includes(condition.value);
      if (typeof value === 'string' && typeof condition.value === 'string') {
        return !value.includes(condition.value);
      }
      return true;
    }
    default: {
      return false;
    }
  }
}
