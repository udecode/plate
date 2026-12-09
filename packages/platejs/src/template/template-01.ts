import {
  evaluateTemplateCondition,
  isSafeTemplatePath,
  isTemplateClauseRule,
  type ResolvedTemplateLimits,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateDocumentInput,
  type TemplateLimits,
  type TemplateMissingPolicy,
} from 'plitejs/template';

export {
  isSafeTemplatePath,
  isTemplateClauseRule,
  type ResolvedTemplateLimits,
  type TemplateClauseRule,
  type TemplateCondition,
  type TemplateDocumentInput,
  type TemplateLimits,
  type TemplateMissingPolicy,
};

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

/** Primitive or multi-select value accepted for prefilling or validating a template form field. */
export type TemplateFieldValue = boolean | number | string | readonly string[];

/** Role-scoped map of compiled field IDs to prefilled values ready to apply after compilation. */
export type TemplateFieldSubmission = Readonly<{
  role: string;
  values: Readonly<Record<string, TemplateFieldValue>>;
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
      if (!BLOCKED_KEYS.has(key)) scope[key] = parent[key];
    }
  }
  if (isPlainObject(source)) {
    for (const key of Object.keys(source)) {
      if (!BLOCKED_KEYS.has(key)) scope[key] = source[key];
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
  return evaluateTemplateCondition(condition, scope);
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
