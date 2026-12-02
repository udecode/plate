export type TemplateConditionOp =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

export type TemplateConditionTest = Readonly<{
  op: TemplateConditionOp;
  value?: boolean | number | string;
  var: string;
}>;

export type TemplateCondition =
  | TemplateConditionTest
  | Readonly<{ all: readonly TemplateCondition[] }>
  | Readonly<{ any: readonly TemplateCondition[] }>
  | Readonly<{ not: TemplateCondition }>;

export type TemplateClauseRule = Readonly<{
  as?: string;
  else?: true;
  elseIf?: TemplateCondition;
  if?: TemplateCondition;
  repeat?: string;
}>;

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

export type TemplateDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

export type TemplateFieldValue = boolean | number | string | readonly string[];

export type TemplateFieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, TemplateFieldValue>>;
}>;

export type TemplateLimits = Readonly<{
  maxConditionClauses?: number;
  maxConditionDepth?: number;
  maxDepth?: number;
  maxOutputNodes?: number;
  maxRepeatItems?: number;
  maxRows?: number;
  maxTextLength?: number;
}>;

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

export type TemplateCompileProblem = Readonly<{
  code: TemplateCompileProblemCode;
  detail: string;
  path?: ReadonlyArray<number | string>;
}>;

export type TemplateMissingPolicy = 'blank' | 'error' | 'keep';

export type TemplateCompileOptions = Readonly<{
  limits?: TemplateLimits;
  prefillRole?: string;
  types?: Partial<TemplateNodeTypes>;
}>;

export type TemplateCompileInput = Readonly<{
  data: Readonly<Record<string, unknown>>;
  flattenPrefilled?: boolean;
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  prefillRole?: string;
  types?: Partial<TemplateNodeTypes>;
}>;

export type TemplateCompileStats = Readonly<{
  expandedRows: number;
  flattenedFields: number;
  outputNodes: number;
  prefilledFields: number;
  prunedBranches: number;
  substitutedTokens: number;
}>;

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

export type TemplateRepeatSummary = Readonly<{
  aliases?: readonly string[];
  as: string;
  bareVariables?: readonly string[];
  fieldNames: readonly string[];
  itemVariables: readonly string[];
  key: string;
}>;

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

export type TemplateMergeRow = Readonly<{
  data: Readonly<Record<string, unknown>>;
  recipientId: string;
}>;

export type TemplateMergeOptions = Readonly<{
  flattenPrefilled?: boolean;
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  prefillRole?: string;
  summaryColumns?: readonly string[];
  types?: Partial<TemplateNodeTypes>;
}>;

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

export type TemplateBatchMergeResult = Readonly<{
  ok: boolean;
  packets: readonly TemplateMergePacketResult[];
  problems: readonly TemplateCompileProblem[];
  summaryCsv: string;
}>;

const BLOCKED_KEYS = new Set([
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

const CONDITION_OPS = new Set<string>([
  'above',
  'below',
  'blank',
  'equals',
  'filled',
  'includes',
  'not-equals',
  'not-includes',
]);

const VALUE_REQUIRED_OPS = new Set<string>([
  'above',
  'below',
  'equals',
  'includes',
  'not-equals',
  'not-includes',
]);

const SAFE_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const DANGEROUS_CSV_LEAD_RE = /^[=+\-@\t\r\n＝＋－＠|]/;
const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function stripLeadingCsvWhitespace(value: string): string {
  let index = 0;
  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x00_a0 || code === 0xfe_ff) {
      index += 1;
    } else {
      break;
    }
  }
  return index === 0 ? value : value.slice(index);
}

const DEFAULT_LIMITS = Object.freeze({
  maxConditionClauses: 32,
  maxConditionDepth: 8,
  maxDepth: 16,
  maxOutputNodes: 10_000,
  maxRepeatItems: 500,
  maxRows: 1000,
  maxTextLength: 100_000,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isSafeTemplateSegment(segment: unknown): segment is string {
  return (
    typeof segment === 'string' &&
    segment.length > 0 &&
    segment.length <= 64 &&
    !BLOCKED_KEYS.has(segment) &&
    SAFE_SEGMENT_RE.test(segment)
  );
}

export function isSafeTemplatePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length === 0 || path.length > 160) {
    return false;
  }
  const segments = path.split('.');
  if (segments.length === 0 || segments.length > 8) return false;
  return segments.every((segment) => isSafeTemplateSegment(segment));
}

function validateConditionInner(
  value: unknown,
  depth: number,
  budget: { clauses: number },
  maxDepth: number,
  maxClauses: number
): boolean {
  if (depth > maxDepth || !isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0) return false;

  for (const key of keys) {
    if (BLOCKED_KEYS.has(key)) return false;
  }

  if (Object.hasOwn(value, 'all')) {
    if (
      keys.length !== 1 ||
      !Array.isArray(value.all) ||
      value.all.length < 2
    ) {
      return false;
    }
    return value.all.every((entry) =>
      validateConditionInner(entry, depth + 1, budget, maxDepth, maxClauses)
    );
  }

  if (Object.hasOwn(value, 'any')) {
    if (
      keys.length !== 1 ||
      !Array.isArray(value.any) ||
      value.any.length < 2
    ) {
      return false;
    }
    return value.any.every((entry) =>
      validateConditionInner(entry, depth + 1, budget, maxDepth, maxClauses)
    );
  }

  if (Object.hasOwn(value, 'not')) {
    if (keys.length !== 1) return false;
    return validateConditionInner(
      value.not,
      depth + 1,
      budget,
      maxDepth,
      maxClauses
    );
  }

  budget.clauses += 1;
  if (budget.clauses > maxClauses) return false;

  for (const key of keys) {
    if (key !== 'var' && key !== 'op' && key !== 'value') return false;
  }
  if (!isSafeTemplatePath(value.var)) return false;
  if (typeof value.op !== 'string' || !CONDITION_OPS.has(value.op)) {
    return false;
  }
  const needsValue = VALUE_REQUIRED_OPS.has(value.op);
  if (needsValue) {
    if (!Object.hasOwn(value, 'value')) return false;
    const v = value.value;
    if (
      typeof v !== 'boolean' &&
      typeof v !== 'string' &&
      !(typeof v === 'number' && Number.isFinite(v))
    ) {
      return false;
    }
    if (typeof v === 'string' && v.length > 512) return false;
  } else if (Object.hasOwn(value, 'value') && value.value !== undefined) {
    return false;
  }
  return true;
}

/** Validate a structured `TemplateCondition` (safe for `property.json`). */
export function isTemplateCondition(
  value: unknown,
  limits?: Pick<TemplateLimits, 'maxConditionClauses' | 'maxConditionDepth'>
): value is TemplateCondition {
  const maxDepth =
    limits?.maxConditionDepth ?? DEFAULT_LIMITS.maxConditionDepth;
  const maxClauses =
    limits?.maxConditionClauses ?? DEFAULT_LIMITS.maxConditionClauses;
  return validateConditionInner(value, 0, { clauses: 0 }, maxDepth, maxClauses);
}

/** Validate a `TemplateClauseRule` stored on a Plate block element. */
export function isTemplateClauseRule(
  value: unknown,
  limits?: Pick<TemplateLimits, 'maxConditionClauses' | 'maxConditionDepth'>
): value is TemplateClauseRule {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length === 0) return false;

  const allowedKeys = new Set(['as', 'else', 'elseIf', 'if', 'repeat']);
  for (const key of keys) {
    if (BLOCKED_KEYS.has(key) || !allowedKeys.has(key)) return false;
  }

  const hasIf = Object.hasOwn(value, 'if') && value.if !== undefined;
  const hasElseIf =
    Object.hasOwn(value, 'elseIf') && value.elseIf !== undefined;
  const hasElse = Object.hasOwn(value, 'else') && value.else !== undefined;
  const hasRepeat =
    Object.hasOwn(value, 'repeat') && value.repeat !== undefined;
  const hasAs = Object.hasOwn(value, 'as') && value.as !== undefined;

  const branchCount = (hasIf ? 1 : 0) + (hasElseIf ? 1 : 0) + (hasElse ? 1 : 0);
  if (branchCount > 1) return false;
  if (branchCount === 0 && !hasRepeat) return false;
  if (hasAs && !hasRepeat) return false;

  if (hasIf && !isTemplateCondition(value.if, limits)) return false;
  if (hasElseIf && !isTemplateCondition(value.elseIf, limits)) return false;
  if (hasElse && value.else !== true) return false;
  if (hasRepeat && !isSafeTemplatePath(value.repeat)) return false;
  if (hasAs && !isSafeTemplateSegment(value.as)) return false;

  return true;
}

function resolveTypes(partial?: Partial<TemplateNodeTypes>): TemplateNodeTypes {
  if (!partial) return DEFAULT_TEMPLATE_NODE_TYPES;
  return {
    details: partial.details ?? DEFAULT_TEMPLATE_NODE_TYPES.details,
    field: partial.field ?? DEFAULT_TEMPLATE_NODE_TYPES.field,
    paragraph: partial.paragraph ?? DEFAULT_TEMPLATE_NODE_TYPES.paragraph,
    summary: partial.summary ?? DEFAULT_TEMPLATE_NODE_TYPES.summary,
    table: partial.table ?? DEFAULT_TEMPLATE_NODE_TYPES.table,
    tableCell: partial.tableCell ?? DEFAULT_TEMPLATE_NODE_TYPES.tableCell,
    tableHeaderCell:
      partial.tableHeaderCell ?? DEFAULT_TEMPLATE_NODE_TYPES.tableHeaderCell,
    tableRow: partial.tableRow ?? DEFAULT_TEMPLATE_NODE_TYPES.tableRow,
  };
}

function resolveLimits(limits?: TemplateLimits) {
  return {
    maxConditionClauses:
      limits?.maxConditionClauses ?? DEFAULT_LIMITS.maxConditionClauses,
    maxConditionDepth:
      limits?.maxConditionDepth ?? DEFAULT_LIMITS.maxConditionDepth,
    maxDepth: limits?.maxDepth ?? DEFAULT_LIMITS.maxDepth,
    maxOutputNodes: limits?.maxOutputNodes ?? DEFAULT_LIMITS.maxOutputNodes,
    maxRepeatItems: limits?.maxRepeatItems ?? DEFAULT_LIMITS.maxRepeatItems,
    maxRows: limits?.maxRows ?? DEFAULT_LIMITS.maxRows,
    maxTextLength: limits?.maxTextLength ?? DEFAULT_LIMITS.maxTextLength,
  };
}

function createSafeScope(
  source: Readonly<Record<string, unknown>> | null | undefined,
  parent: Readonly<Record<string, unknown>> | null = null
): Record<string, unknown> {
  const scope: Record<string, unknown> = Object.create(null);
  if (parent) {
    for (const key of Object.keys(parent)) {
      if (!BLOCKED_KEYS.has(key)) {
        scope[key] = parent[key];
      }
    }
  }
  if (isPlainObject(source)) {
    for (const key of Object.keys(source)) {
      if (!BLOCKED_KEYS.has(key)) {
        scope[key] = source[key];
      }
    }
  }
  return scope;
}

function readScopePath(
  scope: Readonly<Record<string, unknown>>,
  path: string
): { found: boolean; value: unknown } {
  if (!isSafeTemplatePath(path)) return { found: false, value: undefined };
  const segments = path.split('.');
  let current: unknown = scope;
  for (const segment of segments) {
    if (BLOCKED_KEYS.has(segment)) return { found: false, value: undefined };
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

function evaluateCondition(
  condition: TemplateCondition,
  scope: Readonly<Record<string, unknown>>
): boolean {
  if ('all' in condition) {
    return condition.all.every((entry) => evaluateCondition(entry, scope));
  }
  if ('any' in condition) {
    return condition.any.some((entry) => evaluateCondition(entry, scope));
  }
  if ('not' in condition) {
    return !evaluateCondition(condition.not, scope);
  }

  const { found, value } = readScopePath(scope, condition.var);
  const actual = found ? value : undefined;

  switch (condition.op) {
    case 'filled': {
      return isFilledValue(actual);
    }
    case 'blank': {
      return !isFilledValue(actual);
    }
    case 'equals': {
      return actual === condition.value;
    }
    case 'not-equals': {
      return actual !== condition.value;
    }
    case 'above': {
      if (typeof actual === 'number' && typeof condition.value === 'number') {
        return Number.isFinite(actual) && actual > condition.value;
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return actual > condition.value;
      }
      return false;
    }
    case 'below': {
      if (typeof actual === 'number' && typeof condition.value === 'number') {
        return Number.isFinite(actual) && actual < condition.value;
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return actual < condition.value;
      }
      return false;
    }
    case 'includes': {
      if (Array.isArray(actual)) {
        return actual.includes(condition.value);
      }
      if (typeof actual === 'string' && typeof condition.value === 'string') {
        return actual.includes(condition.value);
      }
      return false;
    }
    case 'not-includes': {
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
}

function collectConditionVars(
  condition: TemplateCondition,
  out: Set<string>
): void {
  if ('all' in condition) {
    for (const entry of condition.all) collectConditionVars(entry, out);
    return;
  }
  if ('any' in condition) {
    for (const entry of condition.any) collectConditionVars(entry, out);
    return;
  }
  if ('not' in condition) {
    collectConditionVars(condition.not, out);
    return;
  }
  out.add(condition.var);
}

function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return (
    isPlainObject(node) &&
    typeof node.text === 'string' &&
    !Array.isArray(node.children)
  );
}

function sameTextMarks(
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean {
  const leftKeys = Object.keys(left).filter((key) => key !== 'text');
  const rightKeys = Object.keys(right).filter((key) => key !== 'text');
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) {
      return false;
    }
  }
  return true;
}

function coalesceAdjacentTextLeaves(
  children: readonly unknown[],
  maxTextLength?: number,
  onLimitExceeded?: () => void
): unknown[] {
  const merged: unknown[] = [];
  for (const child of children) {
    const prev = merged.at(-1);
    if (isTextLeaf(prev) && isTextLeaf(child) && sameTextMarks(prev, child)) {
      const combinedLength = prev.text.length + child.text.length;
      if (maxTextLength !== undefined && combinedLength > maxTextLength) {
        onLimitExceeded?.();
        merged[merged.length - 1] = {
          ...prev,
          text: `${prev.text}${child.text}`.slice(0, maxTextLength),
        };
      } else {
        merged[merged.length - 1] = { ...prev, text: prev.text + child.text };
      }
    } else {
      merged.push(child);
    }
  }
  return merged;
}

function formatScalarForText(
  value: unknown,
  maxLength?: number,
  onOverflow?: () => void
): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    if (maxLength !== undefined && value.length > maxLength) {
      onOverflow?.();
      return value.slice(0, maxLength);
    }
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    const parts: string[] = [];
    let len = 0;
    for (const entry of value) {
      const remaining =
        maxLength !== undefined ? Math.max(0, maxLength - len) : undefined;
      const formatted = formatScalarForText(entry, remaining, onOverflow);
      if (formatted.length === 0) continue;
      const sep = parts.length > 0 ? 2 : 0;
      if (maxLength !== undefined && len + sep + formatted.length > maxLength) {
        onOverflow?.();
        break;
      }
      parts.push(formatted);
      len += sep + formatted.length;
    }
    return parts.join(', ');
  }
  return '';
}

function fitsTemplateFieldValue(
  node: Record<string, unknown>,
  value: unknown
): value is TemplateFieldValue {
  const { kind } = node;
  switch (kind) {
    case 'text': {
      return typeof value === 'string' && !/[\n\r]/.test(value);
    }
    case 'signature': {
      return typeof value === 'string';
    }
    case 'number': {
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        !Object.is(value, -0)
      );
    }
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
      }
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return (
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().startsWith(value)
      );
    }
    case 'checkbox': {
      return typeof value === 'boolean';
    }
    case 'choice': {
      if (typeof value !== 'string') return false;
      const options = Array.isArray(node.options) ? node.options : [];
      return options.some((opt) => isPlainObject(opt) && opt.value === value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      const options = Array.isArray(node.options) ? node.options : [];
      const allowed = new Set(
        options
          .filter(
            (opt): opt is Record<string, unknown> =>
              isPlainObject(opt) && typeof opt.value === 'string'
          )
          .map((opt) => opt.value as string)
      );
      const seen = new Set<string>();
      for (const entry of value) {
        if (
          typeof entry !== 'string' ||
          !allowed.has(entry) ||
          seen.has(entry)
        ) {
          return false;
        }
        seen.add(entry);
      }
      if (typeof node.max === 'number' && value.length > node.max) return false;
      return true;
    }
    default: {
      return false;
    }
  }
}

function formatFieldForFlattenedText(
  node: Record<string, unknown>,
  value: TemplateFieldValue,
  maxLength?: number,
  onOverflow?: () => void
): string {
  const { kind } = node;
  if (kind === 'choice' && Array.isArray(node.options)) {
    const match = node.options.find(
      (opt) => isPlainObject(opt) && opt.value === value
    );
    if (isPlainObject(match) && typeof match.label === 'string') {
      if (maxLength !== undefined && match.label.length > maxLength) {
        onOverflow?.();
        return match.label.slice(0, maxLength);
      }
      return match.label;
    }
  }
  if (
    kind === 'multiple' &&
    Array.isArray(value) &&
    Array.isArray(node.options)
  ) {
    const labels = new Map<string, string>();
    for (const opt of node.options) {
      if (
        isPlainObject(opt) &&
        typeof opt.value === 'string' &&
        typeof opt.label === 'string'
      ) {
        labels.set(opt.value, opt.label);
      }
    }
    const parts: string[] = [];
    let len = 0;
    for (const item of value) {
      const label = labels.get(item) ?? item;
      const sep = parts.length > 0 ? 2 : 0;
      if (maxLength !== undefined && len + sep + label.length > maxLength) {
        onOverflow?.();
        break;
      }
      parts.push(label);
      len += sep + label.length;
    }
    return parts.join(', ');
  }
  return formatScalarForText(value, maxLength, onOverflow);
}

function cloneJsonValue(
  value: unknown,
  maxDepth = DEFAULT_LIMITS.maxDepth * 2,
  depth = 0,
  onLimit?: () => void
): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (depth > maxDepth) {
    onLimit?.();
    return Array.isArray(value) ? [] : {};
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      cloneJsonValue(entry, maxDepth, depth + 1, onLimit)
    );
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (!BLOCKED_KEYS.has(key)) {
      out[key] = cloneJsonValue(
        (value as Record<string, unknown>)[key],
        maxDepth,
        depth + 1,
        onLimit
      );
    }
  }
  return out;
}

function extractFieldConditionRefs(condition: unknown): string[] {
  if (!isPlainObject(condition)) return [];
  if (Array.isArray(condition.all)) {
    return condition.all.flatMap((entry) => extractFieldConditionRefs(entry));
  }
  if (Array.isArray(condition.any)) {
    return condition.any.flatMap((entry) => extractFieldConditionRefs(entry));
  }
  if (typeof condition.ref === 'string') return [condition.ref];
  return [];
}

function remapFieldConditionRefs(
  condition: unknown,
  renameMap: ReadonlyMap<string, string>
): unknown {
  if (!isPlainObject(condition)) return condition;
  if (Array.isArray(condition.all)) {
    return {
      ...condition,
      all: condition.all.map((entry) =>
        remapFieldConditionRefs(entry, renameMap)
      ),
    };
  }
  if (Array.isArray(condition.any)) {
    return {
      ...condition,
      any: condition.any.map((entry) =>
        remapFieldConditionRefs(entry, renameMap)
      ),
    };
  }
  if (typeof condition.ref === 'string') {
    const mapped = renameMap.get(condition.ref);
    return mapped ? { ...condition, ref: mapped } : { ...condition };
  }
  return condition;
}

function evaluateFieldTestAgainstNoAnswer(
  test: Record<string, unknown>
): boolean {
  switch (test.test) {
    case 'blank':
    case 'not-equals':
    case 'not-includes': {
      return true;
    }
    default: {
      return false;
    }
  }
}

type FlattenedFieldEntry = Readonly<{
  kind?: string;
  value: TemplateFieldValue;
}>;

function isFieldFilledValue(value: TemplateFieldValue, kind?: string): boolean {
  if (kind === 'checkbox' || typeof value === 'boolean') {
    return value === true;
  }
  return isFilledValue(value);
}

function evaluateFieldTestAgainstValue(
  test: Record<string, unknown>,
  entry: FlattenedFieldEntry
): boolean {
  const { kind, value } = entry;
  switch (test.test) {
    case 'filled': {
      return isFieldFilledValue(value, kind);
    }
    case 'blank': {
      return !isFieldFilledValue(value, kind);
    }
    case 'equals': {
      return value === test.value;
    }
    case 'not-equals': {
      return value !== test.value;
    }
    case 'above': {
      if (typeof value === 'number' && typeof test.value === 'number') {
        return value > test.value;
      }
      if (typeof value === 'string' && typeof test.value === 'string') {
        return value > test.value;
      }
      return false;
    }
    case 'below': {
      if (typeof value === 'number' && typeof test.value === 'number') {
        return value < test.value;
      }
      if (typeof value === 'string' && typeof test.value === 'string') {
        return value < test.value;
      }
      return false;
    }
    case 'includes': {
      return Array.isArray(value) && typeof test.value === 'string'
        ? value.includes(test.value)
        : false;
    }
    case 'not-includes': {
      return Array.isArray(value) && typeof test.value === 'string'
        ? !value.includes(test.value)
        : true;
    }
    default: {
      return false;
    }
  }
}

function foldFieldConditionForSurvivingTargets(
  condition: unknown,
  survivingFieldIds: ReadonlySet<string>,
  flattenedValues: ReadonlyMap<string, FlattenedFieldEntry>
):
  | { kind: 'always-false' }
  | { kind: 'always-true' }
  | { condition: unknown; kind: 'keep' } {
  if (!isPlainObject(condition)) return { condition, kind: 'keep' };

  const evalLeaf = (
    leaf: Record<string, unknown>
  ):
    | { kind: 'bool'; value: boolean }
    | { kind: 'keep'; test: Record<string, unknown> } => {
    const ref = typeof leaf.ref === 'string' ? leaf.ref : '';
    if (survivingFieldIds.has(ref)) {
      return { kind: 'keep', test: leaf };
    }
    const flattened = flattenedValues.get(ref);
    if (flattened !== undefined) {
      return {
        kind: 'bool',
        value: evaluateFieldTestAgainstValue(leaf, flattened),
      };
    }
    return { kind: 'bool', value: evaluateFieldTestAgainstNoAnswer(leaf) };
  };

  if (Array.isArray(condition.all)) {
    const kept: Array<Record<string, unknown>> = [];
    for (const entry of condition.all) {
      if (!isPlainObject(entry)) continue;
      const res = evalLeaf(entry);
      if (res.kind === 'bool') {
        if (!res.value) return { kind: 'always-false' };
      } else {
        kept.push(res.test);
      }
    }
    if (kept.length === 0) return { kind: 'always-true' };
    if (kept.length === 1) return { condition: kept[0], kind: 'keep' };
    return { condition: { all: kept }, kind: 'keep' };
  }

  if (Array.isArray(condition.any)) {
    const kept: Array<Record<string, unknown>> = [];
    for (const entry of condition.any) {
      if (!isPlainObject(entry)) continue;
      const res = evalLeaf(entry);
      if (res.kind === 'bool') {
        if (res.value) return { kind: 'always-true' };
      } else {
        kept.push(res.test);
      }
    }
    if (kept.length === 0) return { kind: 'always-false' };
    if (kept.length === 1) return { condition: kept[0], kind: 'keep' };
    return { condition: { any: kept }, kind: 'keep' };
  }

  const single = evalLeaf(condition);
  if (single.kind === 'bool') {
    return single.value ? { kind: 'always-true' } : { kind: 'always-false' };
  }
  return { condition: single.test, kind: 'keep' };
}

function collectFieldIdsInSubtree(
  node: unknown,
  fieldType: string,
  out: Set<string>,
  maxDepth: number = DEFAULT_LIMITS.maxDepth,
  depth = 0
): void {
  if (depth > maxDepth || !isPlainObject(node)) return;
  if (node.type === fieldType && typeof node.fieldId === 'string') {
    out.add(node.fieldId);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectFieldIdsInSubtree(child, fieldType, out, maxDepth, depth + 1);
    }
  }
}

function findUnbalancedBraces(text: string): boolean {
  const stripped = text.replaceAll(TOKEN_RE, '');
  return stripped.includes('{{') || stripped.includes('}}');
}

function extractTextTokens(
  text: string,
  path: ReadonlyArray<number | string>,
  problems: TemplateCompileProblem[]
): string[] {
  const tokens: string[] = [];
  if (findUnbalancedBraces(text)) {
    problems.push({
      code: 'invalid-token',
      detail: 'Unclosed or malformed {{variable}} token in text.',
      path,
    });
  }
  TOKEN_RE.lastIndex = 0;
  let match = TOKEN_RE.exec(text);
  while (match !== null) {
    const raw = match[1]?.trim() ?? '';
    if (!isSafeTemplatePath(raw)) {
      const invalidRaw: string = raw;
      problems.push({
        code: 'invalid-token',
        detail: `Invalid template token "${invalidRaw}".`,
        path,
      });
    } else {
      tokens.push(raw);
    }
    match = TOKEN_RE.exec(text);
  }
  return tokens;
}

/**
 * Inspect a Plate template document without mounting an editor, returning its
 * fields, condition variables, `{{var}}` tokens, repeat schemas, roles, locked
 * block count, and structural problems.
 */
export function extractTemplateSchema(
  template: TemplateDocumentInput,
  options?: TemplateCompileOptions
): TemplateSchemaSummary {
  const types = resolveTypes(options?.types);
  const limits = resolveLimits(options?.limits);
  const forbiddenTargets = new Set([
    types.summary,
    types.tableCell,
    types.tableHeaderCell,
  ]);

  const fields: TemplateFieldSummary[] = [];
  const fieldScopeMap = new Map<
    string,
    { inConditional: boolean; repeatKey?: string }
  >();
  const conditionVars = new Set<string>();
  const tokenVars = new Set<string>();
  const roles = new Set<string>();
  const repeatMap = new Map<
    string,
    {
      aliases: Set<string>;
      as: string;
      bareVariables: Set<string>;
      fieldNames: Set<string>;
      itemVariables: Set<string>;
    }
  >();
  const problems: TemplateCompileProblem[] = [];
  const seenFieldIds = new Set<string>();
  const allFieldConditions: Array<{
    fieldId: string;
    inConditional: boolean;
    path: ReadonlyArray<number | string>;
    refs: readonly string[];
    repeatKey?: string;
  }> = [];
  let lockedBlockCount = 0;

  const walkChildren = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>,
    inConditional: boolean,
    repeatContext: { as: string; key: string } | null,
    depth: number
  ) => {
    if (depth > limits.maxDepth) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Template nesting depth exceeded ${limits.maxDepth}.`,
        path: basePath,
      });
      return;
    }

    const coalesced = coalesceAdjacentTextLeaves(nodes);
    let inBranchChain = false;

    for (let i = 0; i < coalesced.length; i += 1) {
      const node = coalesced[i];
      const path = [...basePath, i];

      if (isTextLeaf(node)) {
        inBranchChain = false;
        const foundTokens = extractTextTokens(node.text, path, problems);
        for (const token of foundTokens) {
          if (
            repeatContext &&
            (token === repeatContext.as ||
              token.startsWith(`${repeatContext.as}.`))
          ) {
            const subKey = token.slice(repeatContext.as.length + 1);
            if (subKey) {
              repeatMap.get(repeatContext.key)?.itemVariables.add(subKey);
            }
          } else {
            if (repeatContext) {
              repeatMap.get(repeatContext.key)?.bareVariables.add(token);
            }
            tokenVars.add(token);
          }
        }
        continue;
      }

      if (!isPlainObject(node)) {
        inBranchChain = false;
        continue;
      }

      if (node.locked === true) {
        lockedBlockCount += 1;
      }

      let nextInConditional = inConditional;
      let nextRepeatContext = repeatContext;
      const hasRawRule =
        Object.hasOwn(node, 'templateRule') && node.templateRule !== undefined;

      if (hasRawRule) {
        const nodeType = typeof node.type === 'string' ? node.type : '';
        if (forbiddenTargets.has(nodeType)) {
          problems.push({
            code: 'forbidden-rule-target',
            detail: `templateRule is not allowed on "${nodeType}" elements.`,
            path,
          });
        }
        if (!isTemplateClauseRule(node.templateRule, limits)) {
          problems.push({
            code: 'invalid-rule',
            detail: 'Malformed templateRule payload.',
            path,
          });
          inBranchChain = false;
        } else {
          const rule = node.templateRule;
          const recordCondVars = (expr: TemplateCondition) => {
            const found = new Set<string>();
            collectConditionVars(expr, found);
            for (const v of found) {
              if (
                repeatContext &&
                (v === repeatContext.as || v.startsWith(`${repeatContext.as}.`))
              ) {
                const subKey = v.slice(repeatContext.as.length + 1);
                if (subKey) {
                  repeatMap.get(repeatContext.key)?.itemVariables.add(subKey);
                }
              } else {
                if (repeatContext) {
                  repeatMap.get(repeatContext.key)?.bareVariables.add(v);
                }
                conditionVars.add(v);
              }
            }
          };

          if (rule.if) {
            inBranchChain = true;
            nextInConditional = true;
            recordCondVars(rule.if);
          } else if (rule.elseIf) {
            if (!inBranchChain) {
              problems.push({
                code: 'orphan-branch',
                detail:
                  'elseIf branch must immediately follow an if or elseIf sibling.',
                path,
              });
            }
            inBranchChain = true;
            nextInConditional = true;
            recordCondVars(rule.elseIf);
          } else if (rule.else) {
            if (!inBranchChain) {
              problems.push({
                code: 'orphan-branch',
                detail:
                  'else branch must immediately follow an if or elseIf sibling.',
                path,
              });
            }
            inBranchChain = false;
            nextInConditional = true;
          } else {
            inBranchChain = false;
          }

          if (rule.repeat) {
            const alias = rule.as ?? 'item';
            let entry = repeatMap.get(rule.repeat);
            if (!entry) {
              entry = {
                aliases: new Set<string>([alias]),
                as: alias,
                bareVariables: new Set<string>(),
                fieldNames: new Set<string>(),
                itemVariables: new Set<string>(),
              };
              repeatMap.set(rule.repeat, entry);
            } else {
              entry.aliases.add(alias);
            }
            nextRepeatContext = { as: alias, key: rule.repeat };
          }
        }
      } else {
        inBranchChain = false;
      }

      if (node.type === types.field && typeof node.fieldId === 'string') {
        const { fieldId } = node;
        if (seenFieldIds.has(fieldId)) {
          problems.push({
            code: 'duplicate-field-id',
            detail: `Duplicate fieldId "${fieldId}".`,
            path,
          });
        } else {
          seenFieldIds.add(fieldId);
        }

        const role = typeof node.role === 'string' ? node.role : '';
        if (role) roles.add(role);

        const name = typeof node.name === 'string' ? node.name : undefined;
        if (name && nextRepeatContext) {
          repeatMap.get(nextRepeatContext.key)?.fieldNames.add(name);
        }

        const optionsList = Array.isArray(node.options)
          ? node.options
              .filter(
                (opt): opt is { label: string; value: string } =>
                  isPlainObject(opt) &&
                  typeof opt.label === 'string' &&
                  typeof opt.value === 'string'
              )
              .map((opt) => ({ label: opt.label, value: opt.value }))
          : undefined;

        fields.push({
          fieldId,
          inConditionalBranch: nextInConditional,
          ...(nextRepeatContext ? { inRepeatKey: nextRepeatContext.key } : {}),
          kind: typeof node.kind === 'string' ? node.kind : 'text',
          label: typeof node.label === 'string' ? node.label : fieldId,
          ...(name ? { name } : {}),
          ...(optionsList ? { options: optionsList } : {}),
          required: node.required === true,
          role,
        });

        fieldScopeMap.set(fieldId, {
          inConditional: nextInConditional,
          repeatKey: nextRepeatContext?.key,
        });

        const refs = extractFieldConditionRefs(node.condition);
        if (refs.length > 0) {
          allFieldConditions.push({
            fieldId,
            inConditional: nextInConditional,
            path,
            refs,
            repeatKey: nextRepeatContext?.key,
          });
        }
      }

      if (Array.isArray(node.children)) {
        walkChildren(
          node.children,
          [...path, 'children'],
          nextInConditional,
          nextRepeatContext,
          depth + 1
        );
      }
    }
  };

  if (Array.isArray(template?.children)) {
    walkChildren(template.children, ['children'], false, null, 0);
  }
  if (isPlainObject(template?.roots)) {
    for (const rootKey of Object.keys(template.roots)) {
      if (BLOCKED_KEYS.has(rootKey)) continue;
      const rootNodes = template.roots[rootKey];
      if (Array.isArray(rootNodes)) {
        walkChildren(rootNodes, ['roots', rootKey], false, null, 0);
      }
    }
  }

  for (const cond of allFieldConditions) {
    for (const ref of cond.refs) {
      const targetScope = fieldScopeMap.get(ref);
      if (!targetScope) continue;
      if (
        (targetScope.inConditional && !cond.inConditional) ||
        (targetScope.repeatKey && targetScope.repeatKey !== cond.repeatKey)
      ) {
        problems.push({
          code: 'dangling-condition-ref',
          detail: `Field "${cond.fieldId}" condition targets "${ref}" inside a conditional or repeat block.`,
          path: cond.path,
        });
      }
    }
  }

  for (const field of fields) {
    if (field.inRepeatKey) {
      const candidate = `${field.fieldId}__r0`;
      if (seenFieldIds.has(candidate)) {
        problems.push({
          code: 'duplicate-field-id',
          detail: `Authored fieldId "${candidate}" collides with repeated field "${field.fieldId}".`,
        });
      }
    }
  }

  const prefillRole = options?.prefillRole ?? 'app';
  const allVariables = new Set<string>([...conditionVars, ...tokenVars]);
  for (const field of fields) {
    if (field.name && !field.inRepeatKey && field.role === prefillRole) {
      allVariables.add(field.name);
    }
  }

  const repeats: TemplateRepeatSummary[] = [...repeatMap.entries()].map(
    ([key, entry]) => ({
      ...(entry.aliases.size > 1 ? { aliases: [...entry.aliases].sort() } : {}),
      as: entry.as,
      ...(entry.bareVariables.size > 0
        ? { bareVariables: [...entry.bareVariables].sort() }
        : {}),
      fieldNames: [...entry.fieldNames].sort(),
      itemVariables: [...entry.itemVariables].sort(),
      key,
    })
  );

  return {
    conditionVariables: [...conditionVars].sort(),
    fields,
    lockedBlockCount,
    problems,
    repeats,
    roles: [...roles].sort(),
    tokenVariables: [...tokenVars].sort(),
    variables: [...allVariables].sort(),
  };
}

function makeEmptyParagraph(paragraphType: string): Record<string, unknown> {
  return { children: [{ text: '' }], type: paragraphType };
}

/**
 * Compile a Plate template against input data at freeze time:
 * - Prunes false `if`/`elseIf`/`else` clauses completely and strips `templateRule`.
 * - Expands `repeat` table rows/blocks in isolated scopes with deterministic
 *   `${id}__r${index}`, `${fieldId}__r${index}`, and `${name}__r${index}` minting.
 * - Substitutes inline `{{var}}` tokens (coalescing identical-mark text leaves).
 * - Leaves `compiledBaseline` (`document`) unanswered for `applyFieldValues` and
 *   returns `prefillSubmission` for `prefillRole` (default `'app'`), unless
 *   `flattenPrefilled: true` is requested for display/export snapshots.
 * - Normalizes emptied tables/containers so `EditorStatic` / `assertDocument` accepts output.
 */
export function compileTemplate(
  template: TemplateDocumentInput,
  input: TemplateCompileInput
): TemplateCompileResult {
  const types = resolveTypes(input.types);
  const limits = resolveLimits(input.limits);
  const missingPolicy: TemplateMissingPolicy = input.missingPolicy ?? 'blank';
  const prefillRole = input.prefillRole ?? 'app';
  const flattenPrefilled = input.flattenPrefilled === true;
  const forbiddenTargets = new Set([
    types.summary,
    types.tableCell,
    types.tableHeaderCell,
  ]);

  const problems: TemplateCompileProblem[] = [];
  const prefillValues: Record<string, TemplateFieldValue> = Object.create(null);
  const flattenedValues = new Map<string, FlattenedFieldEntry>();
  const pendingFlatten = new Map<
    string,
    Readonly<{
      field: Record<string, unknown>;
      path: ReadonlyArray<number | string>;
      value: TemplateFieldValue;
    }>
  >();
  const seenRoleAuthoredName = new Map<
    string,
    Readonly<{ fromRepeat: boolean; repeatBlockKey: string }>
  >();
  const seenRoleFinalName = new Map<
    string,
    Readonly<{
      fromRepeat: boolean;
      repeatBlockKey: string;
      signature: string;
    }>
  >();
  const maxTotalTextLength = Math.max(
    limits.maxTextLength,
    limits.maxTextLength * 20
  );
  let totalOutputTextChars = 0;
  let outputNodes = 0;
  let prunedBranches = 0;
  let expandedRows = 0;
  let substitutedTokens = 0;
  let prefilledFields = 0;
  let flattenedFields = 0;

  const rootScope = createSafeScope(input.data);

  const chargeTextChars = (
    chars: number,
    path: ReadonlyArray<number | string>
  ): boolean => {
    totalOutputTextChars += chars;
    if (totalOutputTextChars > maxTotalTextLength) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Total compiled text exceeded ${maxTotalTextLength} characters.`,
        path,
      });
      return false;
    }
    return true;
  };

  const countNode = (path: ReadonlyArray<number | string>): boolean => {
    outputNodes += 1;
    if (outputNodes > limits.maxOutputNodes) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Compiled output exceeded ${limits.maxOutputNodes} nodes.`,
        path,
      });
      return false;
    }
    return true;
  };

  const substituteText = (
    text: string,
    scope: Readonly<Record<string, unknown>>,
    path: ReadonlyArray<number | string>
  ): string => {
    if (findUnbalancedBraces(text)) {
      problems.push({
        code: 'invalid-token',
        detail: 'Unclosed or malformed {{variable}} token in text.',
        path,
      });
      return text;
    }

    TOKEN_RE.lastIndex = 0;
    const chunks: string[] = [];
    let totalLen = 0;
    let lastIndex = 0;
    let exceeded = false;
    let match = TOKEN_RE.exec(text);

    while (match !== null) {
      const prefix = text.slice(lastIndex, match.index);
      if (prefix.length > 0) {
        totalLen += prefix.length;
        if (totalLen > limits.maxTextLength) {
          exceeded = true;
          break;
        }
        chunks.push(prefix);
      }

      const fullMatch = match[0];
      const rawPath = match[1] ?? '';
      const trimmed = rawPath.trim();
      let replacement = '';

      if (!isSafeTemplatePath(trimmed)) {
        const invalidToken: string = trimmed;
        problems.push({
          code: 'invalid-token',
          detail: `Invalid template token "${invalidToken}".`,
          path,
        });
        replacement = fullMatch;
      } else {
        const resolved = readScopePath(scope, trimmed);
        if (
          !resolved.found ||
          resolved.value === undefined ||
          resolved.value === null
        ) {
          if (missingPolicy === 'error') {
            problems.push({
              code: 'missing-variable',
              detail: `Missing template variable "${trimmed}".`,
              path,
            });
            replacement = '';
          } else if (missingPolicy === 'keep') {
            replacement = fullMatch;
          } else {
            substitutedTokens += 1;
            replacement = '';
          }
        } else {
          substitutedTokens += 1;
          const remaining = Math.max(0, limits.maxTextLength - totalLen);
          replacement = formatScalarForText(resolved.value, remaining, () => {
            exceeded = true;
          });
          if (exceeded) break;
        }
      }

      totalLen += replacement.length;
      if (totalLen > limits.maxTextLength) {
        exceeded = true;
        break;
      }
      if (replacement.length > 0) chunks.push(replacement);
      lastIndex = match.index + fullMatch.length;
      match = TOKEN_RE.exec(text);
    }

    if (!exceeded && lastIndex < text.length) {
      const tail = text.slice(lastIndex);
      totalLen += tail.length;
      if (totalLen > limits.maxTextLength) {
        exceeded = true;
      } else {
        chunks.push(tail);
      }
    }

    if (exceeded) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Substituted text length exceeded ${limits.maxTextLength} characters.`,
        path,
      });
      return chunks.join('').slice(0, limits.maxTextLength);
    }
    const joined = chunks.join('');
    if (!chargeTextChars(joined.length, path)) {
      return '';
    }
    return joined;
  };

  const compileElement = (
    node: Record<string, unknown>,
    scope: Readonly<Record<string, unknown>>,
    suffix: string,
    intraRowRenames: ReadonlyMap<string, string>,
    path: ReadonlyArray<number | string>,
    depth: number,
    repeatBlockKey = ''
  ): Record<string, unknown> | null => {
    if (depth > limits.maxDepth) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Template compilation depth exceeded ${limits.maxDepth}.`,
        path,
      });
      return null;
    }
    if (!countNode(path)) return null;

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node)) {
      if (
        BLOCKED_KEYS.has(key) ||
        key === 'templateRule' ||
        key === 'children'
      ) {
        continue;
      }
      out[key] = cloneJsonValue(node[key], limits.maxDepth, depth + 1, () => {
        problems.push({
          code: 'limit-exceeded',
          detail: `Property value depth exceeded ${limits.maxDepth}.`,
          path: [...path, key],
        });
      });
    }

    if (suffix && typeof out.id === 'string' && out.id.length > 0) {
      out.id = `${out.id}${suffix}`;
    }

    if (out.type === types.field && typeof out.fieldId === 'string') {
      const authoredFieldId = out.fieldId;
      const authoredName = typeof out.name === 'string' ? out.name : undefined;
      const finalFieldId = suffix
        ? `${authoredFieldId}${suffix}`
        : authoredFieldId;
      const finalName =
        suffix && authoredName ? `${authoredName}${suffix}` : authoredName;
      const fromRepeat = suffix.length > 0;
      out.fieldId = finalFieldId;
      if (finalName !== undefined) {
        out.name = finalName;
      }
      if (out.condition !== undefined && intraRowRenames.size > 0) {
        out.condition = remapFieldConditionRefs(out.condition, intraRowRenames);
      }

      if (typeof out.role === 'string' && authoredName) {
        const authoredKey = `${out.role}\u0000${authoredName}`;
        const prevAuthored = seenRoleAuthoredName.get(authoredKey);
        if (prevAuthored) {
          if (
            prevAuthored.fromRepeat !== fromRepeat ||
            (fromRepeat && prevAuthored.repeatBlockKey !== repeatBlockKey)
          ) {
            problems.push({
              code: 'duplicate-field-id',
              detail: `Repeat field name "${authoredName}" for role "${out.role}" collides with another field.`,
              path,
            });
          }
        } else {
          seenRoleAuthoredName.set(authoredKey, {
            fromRepeat,
            repeatBlockKey,
          });
        }

        if (finalName) {
          const finalKey = `${out.role}\u0000${finalName}`;
          const signature = JSON.stringify({
            condition: out.condition ?? null,
            kind: out.kind ?? null,
            max: out.max ?? null,
            min: out.min ?? null,
            options: out.options ?? null,
          });
          const prevFinal = seenRoleFinalName.get(finalKey);
          if (prevFinal) {
            const sameRepeatGroup =
              prevFinal.fromRepeat &&
              fromRepeat &&
              prevFinal.repeatBlockKey === repeatBlockKey &&
              prevFinal.signature === signature;
            if ((prevFinal.fromRepeat || fromRepeat) && !sameRepeatGroup) {
              problems.push({
                code: 'duplicate-field-id',
                detail: `Generated repeat field name "${finalName}" for role "${out.role}" collides with another field.`,
                path,
              });
            }
          } else {
            seenRoleFinalName.set(finalKey, {
              fromRepeat,
              repeatBlockKey,
              signature,
            });
          }
        }
      }

      if (out.role === prefillRole && authoredName) {
        const resolved = readScopePath(scope, authoredName);
        if (
          resolved.found &&
          resolved.value !== undefined &&
          resolved.value !== null &&
          fitsTemplateFieldValue(out, resolved.value)
        ) {
          const val = Array.isArray(resolved.value)
            ? [...resolved.value]
            : resolved.value;

          if (flattenPrefilled) {
            if (out.condition !== undefined) {
              // Defer flattening until condition folding determines applicability.
              pendingFlatten.set(finalFieldId, {
                field: { ...out },
                path,
                value: val,
              });
              prefillValues[finalFieldId] = val;
              prefilledFields += 1;
            } else {
              let flatExceeded = false;
              const flatText = formatFieldForFlattenedText(
                out,
                val,
                limits.maxTextLength,
                () => {
                  flatExceeded = true;
                }
              );
              if (flatExceeded || flatText.length > limits.maxTextLength) {
                problems.push({
                  code: 'limit-exceeded',
                  detail: `Flattened field text exceeded ${limits.maxTextLength} characters.`,
                  path,
                });
                return { text: flatText.slice(0, limits.maxTextLength) };
              }
              if (!chargeTextChars(flatText.length, path)) {
                return { text: '' };
              }
              flattenedValues.set(finalFieldId, {
                kind: typeof out.kind === 'string' ? out.kind : undefined,
                value: val,
              });
              flattenedFields += 1;
              return { text: flatText };
            }
          } else {
            prefillValues[finalFieldId] = val;
            prefilledFields += 1;
          }
        } else if (
          missingPolicy === 'error' &&
          out.required === true &&
          (!resolved.found ||
            resolved.value === undefined ||
            resolved.value === null)
        ) {
          problems.push({
            code: 'missing-variable',
            detail: `Missing required prefill variable "${authoredName}".`,
            path,
          });
        }
      }

      // Never leave field.value set in compiledBaseline so applyFieldValues stays valid.
      delete out.value;
    }

    if (Array.isArray(node.children)) {
      const compiledChildren = compileNodeList(
        node.children,
        scope,
        suffix,
        intraRowRenames,
        [...path, 'children'],
        depth + 1,
        repeatBlockKey
      );

      const nodeType = typeof out.type === 'string' ? out.type : '';
      if (nodeType === types.table) {
        const rows = compiledChildren.filter(
          (child) => isPlainObject(child) && child.type === types.tableRow
        );
        if (rows.length === 0) {
          return null;
        }
        out.children = rows;
      } else if (nodeType === types.tableRow) {
        const cells = compiledChildren.filter(
          (child) =>
            isPlainObject(child) &&
            (child.type === types.tableCell ||
              child.type === types.tableHeaderCell)
        );
        if (cells.length === 0) {
          return null;
        }
        out.children = cells;
      } else if (
        nodeType === types.tableCell ||
        nodeType === types.tableHeaderCell
      ) {
        out.children =
          compiledChildren.length > 0
            ? compiledChildren
            : [makeEmptyParagraph(types.paragraph)];
      } else if (nodeType === types.details) {
        const summaryChild = compiledChildren.find(
          (child) => isPlainObject(child) && child.type === types.summary
        );
        const bodyChildren = compiledChildren.filter(
          (child) => !(isPlainObject(child) && child.type === types.summary)
        );
        if (!summaryChild) {
          return null;
        }
        out.children =
          bodyChildren.length > 0
            ? [summaryChild, ...bodyChildren]
            : [summaryChild, makeEmptyParagraph(types.paragraph)];
      } else if (compiledChildren.length === 0) {
        if (out.type === types.field) {
          out.children = [{ text: '' }];
        } else {
          return null;
        }
      } else {
        out.children = compiledChildren;
      }
    }

    return out;
  };

  const compileNodeList = (
    nodes: readonly unknown[],
    scope: Readonly<Record<string, unknown>>,
    suffix: string,
    intraRowRenames: ReadonlyMap<string, string>,
    basePath: ReadonlyArray<number | string>,
    depth: number,
    repeatBlockKey = ''
  ): unknown[] => {
    const coalesced = coalesceAdjacentTextLeaves(nodes);
    const result: unknown[] = [];
    let prevBranchMatched: boolean | null = null;

    for (let i = 0; i < coalesced.length; i += 1) {
      const node = coalesced[i];
      const path = [...basePath, i];

      if (isTextLeaf(node)) {
        prevBranchMatched = null;
        if (!countNode(path)) break;
        const nextLeaf: Record<string, unknown> = {};
        for (const key of Object.keys(node)) {
          if (!BLOCKED_KEYS.has(key)) {
            nextLeaf[key] =
              key === 'text'
                ? substituteText(node.text, scope, path)
                : cloneJsonValue(node[key], limits.maxDepth, depth + 1, () => {
                    problems.push({
                      code: 'limit-exceeded',
                      detail: `Text leaf property depth exceeded ${limits.maxDepth}.`,
                      path: [...path, key],
                    });
                  });
          }
        }
        result.push(nextLeaf);
        continue;
      }

      if (!isPlainObject(node)) {
        prevBranchMatched = null;
        continue;
      }

      const hasRawRule =
        Object.hasOwn(node, 'templateRule') && node.templateRule !== undefined;
      let rule: TemplateClauseRule | null = null;

      if (hasRawRule) {
        const nodeType = typeof node.type === 'string' ? node.type : '';
        if (forbiddenTargets.has(nodeType)) {
          problems.push({
            code: 'forbidden-rule-target',
            detail: `templateRule is not allowed on "${nodeType}" elements.`,
            path,
          });
          prevBranchMatched = null;
          continue;
        }
        if (!isTemplateClauseRule(node.templateRule, limits)) {
          problems.push({
            code: 'invalid-rule',
            detail: 'Malformed templateRule payload.',
            path,
          });
          prevBranchMatched = null;
          continue;
        }
        rule = node.templateRule;
      }

      // 1. Evaluate conditional if / elseIf / else chain FIRST
      if (rule?.if) {
        const matched = evaluateCondition(rule.if, scope);
        prevBranchMatched = matched;
        if (!matched) {
          prunedBranches += 1;
          continue;
        }
      } else if (rule?.elseIf) {
        if (prevBranchMatched === null) {
          problems.push({
            code: 'orphan-branch',
            detail:
              'elseIf branch must immediately follow an if or elseIf sibling.',
            path,
          });
          continue;
        }
        if (prevBranchMatched) {
          prunedBranches += 1;
          continue;
        }
        const matched = evaluateCondition(rule.elseIf, scope);
        prevBranchMatched = matched;
        if (!matched) {
          prunedBranches += 1;
          continue;
        }
      } else if (rule?.else) {
        if (prevBranchMatched === null) {
          problems.push({
            code: 'orphan-branch',
            detail:
              'else branch must immediately follow an if or elseIf sibling.',
            path,
          });
          continue;
        }
        if (prevBranchMatched) {
          prevBranchMatched = null;
          prunedBranches += 1;
          continue;
        }
        prevBranchMatched = null;
      } else {
        prevBranchMatched = null;
      }

      // 2. Evaluate repeat AFTER conditional branch matched
      if (rule?.repeat) {
        const resolved = readScopePath(scope, rule.repeat);
        let items: readonly unknown[];
        if (
          !resolved.found ||
          resolved.value === undefined ||
          resolved.value === null
        ) {
          if (missingPolicy === 'error') {
            problems.push({
              code: 'missing-variable',
              detail: `Missing repeat array "${rule.repeat}".`,
              path,
            });
            continue;
          }
          items = [];
        } else if (!Array.isArray(resolved.value)) {
          problems.push({
            code: 'invalid-repeat-data',
            detail: `Repeat key "${rule.repeat}" must be an array.`,
            path,
          });
          continue;
        } else {
          items = resolved.value;
        }

        if (items.length > limits.maxRepeatItems) {
          problems.push({
            code: 'limit-exceeded',
            detail: `Repeat "${rule.repeat}" item count (${items.length}) exceeded ${limits.maxRepeatItems}.`,
            path,
          });
          continue;
        }

        const alias = rule.as ?? 'item';
        const subtreeFieldIds = new Set<string>();
        collectFieldIdsInSubtree(
          node,
          types.field,
          subtreeFieldIds,
          limits.maxDepth,
          depth
        );

        const nextRepeatBlockKey = `${repeatBlockKey ? `${repeatBlockKey}/` : ''}${path.join('.')}`;
        for (let rowIndex = 0; rowIndex < items.length; rowIndex += 1) {
          const itemValue = items[rowIndex];
          const rowSuffix = `${suffix}__r${rowIndex}`;
          const rowScope = createSafeScope(
            isPlainObject(itemValue) ? itemValue : null,
            scope
          );
          rowScope[alias] = itemValue;

          const rowRenames = new Map<string, string>(intraRowRenames);
          for (const fid of subtreeFieldIds) {
            rowRenames.set(fid, `${fid}${rowSuffix}`);
          }

          const compiledRow = compileElement(
            node,
            rowScope,
            rowSuffix,
            rowRenames,
            [...path, `r${rowIndex}`],
            depth,
            nextRepeatBlockKey
          );
          if (compiledRow) {
            result.push(compiledRow);
            expandedRows += 1;
          }
        }
        continue;
      }

      const compiled = compileElement(
        node,
        scope,
        suffix,
        intraRowRenames,
        path,
        depth,
        repeatBlockKey
      );
      if (compiled) {
        result.push(compiled);
      }
    }

    const coalescedResult = coalesceAdjacentTextLeaves(result);
    for (const item of coalescedResult) {
      if (
        isPlainObject(item) &&
        typeof item.text === 'string' &&
        item.text.length > limits.maxTextLength
      ) {
        problems.push({
          code: 'limit-exceeded',
          detail: `Coalesced text leaf exceeded ${limits.maxTextLength} characters.`,
          path: basePath,
        });
        item.text = item.text.slice(0, limits.maxTextLength);
      }
    }
    return coalescedResult;
  };

  if (!isPlainObject(template) || !Array.isArray(template.children)) {
    return {
      ok: false,
      problems: [
        {
          code: 'invalid-rule',
          detail: 'Template document must have a children array.',
        },
      ],
    };
  }

  const compiledChildrenRaw = compileNodeList(
    template.children,
    rootScope,
    '',
    new Map(),
    ['children'],
    0
  );
  const compiledChildren =
    compiledChildrenRaw.length > 0
      ? compiledChildrenRaw
      : countNode(['children', 0])
        ? [makeEmptyParagraph(types.paragraph)]
        : [];

  let compiledRoots: Record<string, readonly unknown[]> | undefined;
  if (isPlainObject(template.roots)) {
    compiledRoots = {};
    for (const rootKey of Object.keys(template.roots)) {
      if (BLOCKED_KEYS.has(rootKey)) continue;
      const rootNodes = template.roots[rootKey];
      if (!Array.isArray(rootNodes)) continue;
      const compiledRoot = compileNodeList(
        rootNodes,
        rootScope,
        '',
        new Map(),
        ['roots', rootKey],
        0
      );
      compiledRoots[rootKey] =
        compiledRoot.length > 0
          ? compiledRoot
          : countNode(['roots', rootKey, 0])
            ? [makeEmptyParagraph(types.paragraph)]
            : [];
    }
  }

  // Post-compile pass: collect surviving fieldIds + check duplicate fieldIds, element ids & generated repeat field names
  const survivingFieldIds = new Set<string>();
  const seenNodeIds = new Set<string>();
  const inspectUnique = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>
  ) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isPlainObject(node)) continue;
      const path = [...basePath, i];
      if (typeof node.id === 'string' && node.id.length > 0) {
        if (seenNodeIds.has(node.id)) {
          problems.push({
            code: 'duplicate-node-id',
            detail: `Duplicate element id "${node.id}" in compiled output.`,
            path,
          });
        } else {
          seenNodeIds.add(node.id);
        }
      }
      if (node.type === types.field && typeof node.fieldId === 'string') {
        if (survivingFieldIds.has(node.fieldId)) {
          problems.push({
            code: 'duplicate-field-id',
            detail: `Duplicate fieldId "${node.fieldId}" in compiled output.`,
            path,
          });
        } else {
          survivingFieldIds.add(node.fieldId);
        }
      }
      if (Array.isArray(node.children)) {
        inspectUnique(node.children, [...path, 'children']);
      }
    }
  };

  inspectUnique(compiledChildren, ['children']);
  if (compiledRoots) {
    for (const [rootKey, rootNodes] of Object.entries(compiledRoots)) {
      inspectUnique(rootNodes, ['roots', rootKey]);
    }
  }

  // Post-compile fixed-point pass: fold transitive dangling condition.refs on surviving fields
  // and resolve deferred conditional flattened prefill fields until quiescent.
  let foldChangedAny = false;
  const foldConditionsOnce = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>
  ): unknown[] => {
    const mapped = nodes.flatMap((node, idx) => {
      if (!isPlainObject(node)) return [node];
      const path = [...basePath, idx];
      if (node.type === types.field && typeof node.fieldId === 'string') {
        const pending = pendingFlatten.get(node.fieldId);
        if (node.condition !== undefined) {
          const folded = foldFieldConditionForSurvivingTargets(
            node.condition,
            survivingFieldIds,
            flattenedValues
          );
          if (folded.kind === 'always-false') {
            survivingFieldIds.delete(node.fieldId);
            delete prefillValues[node.fieldId];
            pendingFlatten.delete(node.fieldId);
            foldChangedAny = true;
            return [];
          }
          if (folded.kind === 'always-true') {
            if (pending) {
              let flatExceeded = false;
              const flatText = formatFieldForFlattenedText(
                pending.field,
                pending.value,
                limits.maxTextLength,
                () => {
                  flatExceeded = true;
                }
              );
              if (flatExceeded || flatText.length > limits.maxTextLength) {
                problems.push({
                  code: 'limit-exceeded',
                  detail: `Flattened field text exceeded ${limits.maxTextLength} characters.`,
                  path: pending.path,
                });
              } else {
                chargeTextChars(flatText.length, pending.path);
              }
              survivingFieldIds.delete(node.fieldId);
              delete prefillValues[node.fieldId];
              pendingFlatten.delete(node.fieldId);
              flattenedValues.set(node.fieldId, {
                kind:
                  typeof pending.field.kind === 'string'
                    ? pending.field.kind
                    : undefined,
                value: pending.value,
              });
              flattenedFields += 1;
              prefilledFields = Math.max(0, prefilledFields - 1);
              foldChangedAny = true;
              return [{ text: flatText.slice(0, limits.maxTextLength) }];
            }
            const nextField = { ...node };
            delete nextField.condition;
            return [nextField];
          }
          const nextField = { ...node, condition: folded.condition };
          return [nextField];
        }
        if (pending) {
          let flatExceeded = false;
          const flatText = formatFieldForFlattenedText(
            pending.field,
            pending.value,
            limits.maxTextLength,
            () => {
              flatExceeded = true;
            }
          );
          if (flatExceeded || flatText.length > limits.maxTextLength) {
            problems.push({
              code: 'limit-exceeded',
              detail: `Flattened field text exceeded ${limits.maxTextLength} characters.`,
              path: pending.path,
            });
          } else {
            chargeTextChars(flatText.length, pending.path);
          }
          survivingFieldIds.delete(node.fieldId);
          delete prefillValues[node.fieldId];
          pendingFlatten.delete(node.fieldId);
          flattenedValues.set(node.fieldId, {
            kind:
              typeof pending.field.kind === 'string'
                ? pending.field.kind
                : undefined,
            value: pending.value,
          });
          flattenedFields += 1;
          prefilledFields = Math.max(0, prefilledFields - 1);
          foldChangedAny = true;
          return [{ text: flatText.slice(0, limits.maxTextLength) }];
        }
        return [node];
      }
      if (Array.isArray(node.children)) {
        const hadChildren = node.children.length > 0;
        const nextChildren = foldConditionsOnce(node.children, [
          ...path,
          'children',
        ]);
        if (hadChildren && nextChildren.length === 0) {
          return [{ ...node, children: [{ text: '' }] }];
        }
        return [{ ...node, children: nextChildren }];
      }
      return [node];
    });
    return coalesceAdjacentTextLeaves(mapped, limits.maxTextLength, () => {
      problems.push({
        code: 'limit-exceeded',
        detail: `Coalesced text leaf exceeded ${limits.maxTextLength} characters.`,
        path: basePath,
      });
    });
  };

  let finalChildren: unknown[] = [...compiledChildren];
  const finalRoots: Record<string, unknown[]> | undefined = compiledRoots
    ? Object.fromEntries(
        Object.entries(compiledRoots).map(([rootKey, rootNodes]) => [
          rootKey,
          [...rootNodes],
        ])
      )
    : undefined;

  const maxFoldPasses = survivingFieldIds.size + pendingFlatten.size + 2;
  for (let pass = 0; pass <= maxFoldPasses; pass += 1) {
    foldChangedAny = false;
    finalChildren = foldConditionsOnce(finalChildren, ['children']);
    if (finalRoots) {
      for (const rootKey of Object.keys(finalRoots)) {
        finalRoots[rootKey] = foldConditionsOnce(finalRoots[rootKey] ?? [], [
          'roots',
          rootKey,
        ]);
      }
    }
    if (!foldChangedAny) break;
  }

  const [firstProblem, ...restProblems] = problems;
  if (firstProblem) {
    return {
      ok: false,
      problems: [firstProblem, ...restProblems],
    };
  }

  const cloneBudgetExceeded = (section: string) => () => {
    problems.push({
      code: 'limit-exceeded',
      detail: `Template ${section} nesting depth exceeded ${limits.maxDepth * 2}.`,
      path: [section],
    });
  };
  const clonedMeta =
    template.meta !== undefined
      ? (cloneJsonValue(
          template.meta,
          limits.maxDepth * 2,
          0,
          cloneBudgetExceeded('meta')
        ) as Readonly<Record<string, unknown>>)
      : undefined;
  const clonedRecords =
    template.records !== undefined
      ? (cloneJsonValue(
          template.records,
          limits.maxDepth * 2,
          0,
          cloneBudgetExceeded('records')
        ) as Readonly<Record<string, unknown>>)
      : undefined;

  const [metaFirstProblem, ...metaRestProblems] = problems;
  if (metaFirstProblem) {
    return {
      ok: false,
      problems: [metaFirstProblem, ...metaRestProblems],
    };
  }

  const document: TemplateDocumentInput = {
    children: finalChildren,
    ...(clonedMeta !== undefined ? { meta: clonedMeta } : {}),
    ...(clonedRecords !== undefined ? { records: clonedRecords } : {}),
    ...(finalRoots !== undefined ? { roots: finalRoots } : {}),
  };

  return {
    document,
    ok: true,
    prefillSubmission: {
      role: prefillRole,
      values: prefillValues,
    },
    stats: {
      expandedRows,
      flattenedFields,
      outputNodes,
      prefilledFields,
      prunedBranches,
      substitutedTokens,
    },
  };
}

/**
 * Neutralize OWASP CWE-1236 spreadsheet formula prefixes while keeping pure
 * finite numeric values unquoted.
 */
export function sanitizeTemplateCsvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  const raw = typeof value === 'string' ? value : formatScalarForText(value);
  const trimmedLeading = stripLeadingCsvWhitespace(raw);
  let safe = raw;

  if (
    !NUMERIC_LITERAL_RE.test(raw.trim()) &&
    (DANGEROUS_CSV_LEAD_RE.test(raw) ||
      DANGEROUS_CSV_LEAD_RE.test(trimmedLeading))
  ) {
    safe = `'${raw}`;
  }

  if (
    safe.includes(',') ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

/** Export OWASP CWE-1236 sanitized RFC 4180 CSV summary for a batch merge. */
export function exportMergeSummaryCsv(
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  columns: readonly string[]
): string {
  const headerLine = columns
    .map((column) => sanitizeTemplateCsvCell(column))
    .join(',');
  const dataLines = rows.map((row) =>
    columns
      .map((column) =>
        Object.hasOwn(row, column) ? sanitizeTemplateCsvCell(row[column]) : ''
      )
      .join(',')
  );
  return [headerLine, ...dataLines].join('\n');
}

/**
 * Compile N isolated personalized packets from one frozen template.
 * Each row runs in a fresh `Object.create(null)` scope with strict unique
 * `recipientId` enforcement and OWASP-safe summary CSV generation.
 */
export function runBatchMailMerge(
  template: TemplateDocumentInput,
  rows: readonly TemplateMergeRow[],
  options?: TemplateMergeOptions
): TemplateBatchMergeResult {
  const limits = resolveLimits(options?.limits);
  const batchProblems: TemplateCompileProblem[] = [];

  if (rows.length > limits.maxRows) {
    batchProblems.push({
      code: 'limit-exceeded',
      detail: `Batch mail-merge row count (${rows.length}) exceeded ${limits.maxRows}.`,
    });
    return {
      ok: false,
      packets: [],
      problems: batchProblems,
      summaryCsv: '',
    };
  }

  const seenRecipients = new Set<string>();
  const packets: TemplateMergePacketResult[] = [];
  const summaryRows: Array<Record<string, unknown>> = [];
  const summaryCols =
    options?.summaryColumns && options.summaryColumns.length > 0
      ? [
          'recipientId',
          'status',
          ...options.summaryColumns.filter(
            (c) => c !== 'recipientId' && c !== 'status'
          ),
        ]
      : ['recipientId', 'status', 'expandedRows', 'prunedBranches'];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const recipientId =
      typeof row?.recipientId === 'string' ? row.recipientId.trim() : '';

    if (!recipientId) {
      const problem: TemplateCompileProblem = {
        code: 'invalid-rule',
        detail: `Row ${i} is missing a non-empty recipientId.`,
        path: ['rows', i],
      };
      batchProblems.push(problem);
      packets.push({ ok: false, problems: [problem], recipientId: '' });
      continue;
    }

    if (seenRecipients.has(recipientId)) {
      const problem: TemplateCompileProblem = {
        code: 'duplicate-node-id',
        detail: `Duplicate recipientId "${recipientId}" in batch mail-merge.`,
        path: ['rows', i],
      };
      batchProblems.push(problem);
      packets.push({ ok: false, problems: [problem], recipientId });
      continue;
    }
    seenRecipients.add(recipientId);

    const isolatedData = createSafeScope(
      cloneJsonValue(row.data) as Readonly<Record<string, unknown>>
    );

    const compiled = compileTemplate(template, {
      data: isolatedData,
      flattenPrefilled: options?.flattenPrefilled,
      limits: options?.limits,
      missingPolicy: options?.missingPolicy,
      prefillRole: options?.prefillRole,
      types: options?.types,
    });

    if (compiled.ok) {
      packets.push({
        document: compiled.document,
        ok: true,
        prefillSubmission: compiled.prefillSubmission,
        recipientId,
        stats: compiled.stats,
      });
      const summaryRow: Record<string, unknown> = {
        expandedRows: compiled.stats.expandedRows,
        prunedBranches: compiled.stats.prunedBranches,
        recipientId,
        status: 'ok',
      };
      const reservedSummaryCols = new Set([
        'expandedRows',
        'prunedBranches',
        'recipientId',
        'status',
      ]);
      for (const col of options?.summaryColumns ?? []) {
        if (reservedSummaryCols.has(col)) continue;
        const resolved = readScopePath(isolatedData, col);
        summaryRow[col] = resolved.found ? resolved.value : '';
      }
      summaryRows.push(summaryRow);
    } else {
      packets.push({
        ok: false,
        problems: compiled.problems,
        recipientId,
      });
      summaryRows.push({
        expandedRows: 0,
        prunedBranches: 0,
        recipientId,
        status: `error:${compiled.problems[0].code}`,
      });
    }
  }

  const allOk =
    batchProblems.length === 0 && packets.every((packet) => packet.ok);

  return {
    ok: allOk,
    packets,
    problems: batchProblems,
    summaryCsv: exportMergeSummaryCsv(summaryRows, summaryCols),
  };
}

/**
 * Extract the canonical boilerplate skeleton of a document across `children`,
 * `roots`, and `records` by stripping ONLY valid `value` properties on `field`
 * nodes whose `role` belongs to `writableRoles`. Malformed field values and all
 * prose, `locked`, `templateRule`, `condition`, and non-writable fields stay
 * intact so `SchemaFillFirewall` catches any 1-byte boilerplate or schema tamper.
 */
export function extractBoilerplateSkeleton(
  document: TemplateDocumentInput,
  writableRoles: readonly string[],
  options?: Readonly<{ fieldType?: string }>
): TemplateDocumentInput {
  const fieldType = options?.fieldType ?? DEFAULT_TEMPLATE_NODE_TYPES.field;
  const writableSet = new Set(writableRoles);

  const maxDepth = DEFAULT_LIMITS.maxDepth * 2;
  const stripNode = (node: unknown, depth = 0): unknown => {
    if (node === null || typeof node !== 'object') return node;
    if (depth > maxDepth) return node;
    if (Array.isArray(node)) {
      return node.map((entry) => stripNode(entry, depth + 1));
    }

    const record = node as Record<string, unknown>;
    const isWritableField =
      record.type === fieldType &&
      typeof record.fieldId === 'string' &&
      typeof record.role === 'string' &&
      writableSet.has(record.role) &&
      (record.value === undefined ||
        fitsTemplateFieldValue(record, record.value));

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      if (BLOCKED_KEYS.has(key)) continue;
      if (isWritableField && key === 'value') continue;
      out[key] = stripNode(record[key], depth + 1);
    }
    return out;
  };

  const docRoots = document.roots;
  const outRoots = isPlainObject(docRoots)
    ? Object.fromEntries(
        Object.keys(docRoots)
          .filter((key) => !BLOCKED_KEYS.has(key))
          .sort()
          .map((key) => [key, stripNode(docRoots[key]) as readonly unknown[]])
      )
    : undefined;

  return {
    children: Array.isArray(document.children)
      ? (stripNode(document.children) as readonly unknown[])
      : [],
    ...(document.meta !== undefined
      ? {
          meta: cloneJsonValue(document.meta) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    ...(document.records !== undefined
      ? {
          records: cloneJsonValue(document.records) as Readonly<
            Record<string, unknown>
          >,
        }
      : {}),
    ...(outRoots !== undefined ? { roots: outRoots } : {}),
  };
}
