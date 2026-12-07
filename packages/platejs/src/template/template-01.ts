/** Comparison operator supported by leaf template condition tests. */
export type TemplateConditionOp =
  | 'above'
  | 'below'
  | 'blank'
  | 'equals'
  | 'filled'
  | 'includes'
  | 'not-equals'
  | 'not-includes';

/** Leaf predicate evaluating a single variable path against a comparison operator and optional operand. */
export type TemplateConditionTest = Readonly<{
  op: TemplateConditionOp;
  value?: boolean | number | string;
  var: string;
}>;

/** Composable boolean expression tree (`all`, `any`, `not`, or leaf test) guarding template clauses. */
export type TemplateCondition =
  | TemplateConditionTest
  | Readonly<{ all: readonly TemplateCondition[] }>
  | Readonly<{ any: readonly TemplateCondition[] }>
  | Readonly<{ not: TemplateCondition }>;

/** Block-level branching (`if`/`elseIf`/`else`) and array iteration (`repeat`/`as`) rule stored on a template element. */
export type TemplateClauseRule = Readonly<{
  as?: string;
  else?: true;
  elseIf?: TemplateCondition;
  if?: TemplateCondition;
  repeat?: string;
}>;

/** Map of element `type` strings recognized during template inspection and compilation. */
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

/** Default Plate element type names used when `types` overrides are omitted. */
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

/** Serializable Plate template or compiled document snapshot containing `children` plus optional `meta`, `records`, and auxiliary `roots`. */
export type TemplateDocumentInput = Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, unknown>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}>;

/** Primitive or multi-select value accepted for prefilling or validating a template form field. */
export type TemplateFieldValue = boolean | number | string | readonly string[];

/** Role-scoped map of compiled field IDs to prefilled values ready to apply after compilation. */
export type TemplateFieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, TemplateFieldValue>>;
}>;

/** Optional safety caps bounding condition complexity, nesting depth, repeat expansion, output node count, and text size. */
export type TemplateLimits = Readonly<{
  maxConditionClauses?: number;
  maxConditionDepth?: number;
  maxDepth?: number;
  maxOutputNodes?: number;
  maxRepeatItems?: number;
  maxRows?: number;
  maxTextLength?: number;
}>;

/** Machine-readable diagnostic code identifying a structural, data, or budget failure during template inspection or compilation. */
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

/** Diagnostic entry describing a single validation or compilation error and its optional node path. */
export type TemplateCompileProblem = Readonly<{
  code: TemplateCompileProblemCode;
  detail: string;
  path?: ReadonlyArray<number | string>;
}>;

/** Strategy for unresolved `{{var}}` tokens and missing required prefill or repeat inputs (`'blank'`, `'error'`, or `'keep'`). */
export type TemplateMissingPolicy = 'blank' | 'error' | 'keep';

/** Shared configuration for static template schema extraction, including node type overrides, limits, and prefill role. */
export type TemplateCompileOptions = Readonly<{
  limits?: TemplateLimits;
  prefillRole?: string;
  types?: Partial<TemplateNodeTypes>;
}>;

/** Runtime data and policy options passed to `compileTemplate` when freezing a template into a concrete document. */
export type TemplateCompileInput = Readonly<{
  data: Readonly<Record<string, unknown>>;
  flattenPrefilled?: boolean;
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  prefillRole?: string;
  types?: Partial<TemplateNodeTypes>;
}>;

/** Counters summarizing branches pruned, repeat rows expanded, tokens substituted, fields prefilled/flattened, and total emitted nodes. */
export type TemplateCompileStats = Readonly<{
  expandedRows: number;
  flattenedFields: number;
  outputNodes: number;
  prefilledFields: number;
  prunedBranches: number;
  substitutedTokens: number;
}>;

/** Discriminated result of compiling a template, returning either the compiled document with prefill data and stats or non-empty error diagnostics. */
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

/** Static metadata extracted for a single template form field, including its branch/repeat scope, kind, role, and options. */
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

/** Static metadata extracted for a `repeat` key, listing its item aliases, scoped item variables, bare variables, and nested field names. */
export type TemplateRepeatSummary = Readonly<{
  aliases?: readonly string[];
  as: string;
  bareVariables?: readonly string[];
  fieldNames: readonly string[];
  itemVariables: readonly string[];
  key: string;
}>;

/** Static inventory of all fields, variables, repeat blocks, roles, locked blocks, and structural diagnostics in a template. */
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

/** Single recipient record (`recipientId` plus isolated data map) supplied to `runBatchMailMerge`. */
export type TemplateMergeRow = Readonly<{
  data: Readonly<Record<string, unknown>>;
  recipientId: string;
}>;

/** Configuration for `runBatchMailMerge`, extending compile options with custom `summaryColumns` for the generated CSV report. */
export type TemplateMergeOptions = Readonly<{
  flattenPrefilled?: boolean;
  limits?: TemplateLimits;
  missingPolicy?: TemplateMissingPolicy;
  prefillRole?: string;
  summaryColumns?: readonly string[];
  types?: Partial<TemplateNodeTypes>;
}>;

/** Per-recipient outcome within a batch mail merge, carrying either the compiled packet or its failure diagnostics. */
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

/** Aggregate outcome of `runBatchMailMerge`, including per-recipient packets, batch-level diagnostics, and an OWASP-sanitized summary CSV. */
export type TemplateBatchMergeResult = Readonly<{
  ok: boolean;
  packets: readonly TemplateMergePacketResult[];
  problems: readonly TemplateCompileProblem[];
  summaryCsv: string;
}>;

export type FlattenedFieldEntry = Readonly<{
  kind?: string;
  value: TemplateFieldValue;
}>;

export type ResolvedTemplateLimits = Readonly<{
  maxConditionClauses: number;
  maxConditionDepth: number;
  maxDepth: number;
  maxOutputNodes: number;
  maxRepeatItems: number;
  maxRows: number;
  maxTextLength: number;
}>;

export const BLOCKED_KEYS = new Set([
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
export const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export const DEFAULT_LIMITS: ResolvedTemplateLimits = Object.freeze({
  maxConditionClauses: 32,
  maxConditionDepth: 8,
  maxDepth: 16,
  maxOutputNodes: 10_000,
  maxRepeatItems: 500,
  maxRows: 1000,
  maxTextLength: 100_000,
});

export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Return whether a single identifier segment is safe for template paths and aliases without prototype-pollution keys. */
export function isSafeTemplateSegment(segment: unknown): segment is string {
  return (
    typeof segment === 'string' &&
    segment.length > 0 &&
    segment.length <= 64 &&
    !BLOCKED_KEYS.has(segment) &&
    SAFE_SEGMENT_RE.test(segment)
  );
}

/** Return whether a dot-delimited template variable path is syntactically valid, bounded in length and depth, and free of blocked keys. */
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

/** Validate a structured `TemplateCondition` tree against allowed operators, operand types, and depth/clause budgets. */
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

/** Validate a `TemplateClauseRule` payload attached to a Plate block element. */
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

export function resolveTypes(
  partial?: Partial<TemplateNodeTypes>
): TemplateNodeTypes {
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

export function resolveLimits(limits?: TemplateLimits): ResolvedTemplateLimits {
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

export function createSafeScope(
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

export function readScopePath(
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

export function isFilledValue(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export function evaluateCondition(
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

export function collectConditionVars(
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

export function cloneJsonValue(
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
