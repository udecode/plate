import { isPlainRecord } from '../internal/engine-kit';
import {
  BLOCKED_TEMPLATE_KEYS,
  DEFAULT_TEMPLATE_LIMITS,
  type TemplateLimits,
  type TemplateMissingPolicy,
  type TemplateDocumentInput,
  type ResolvedTemplateLimits,
  isSafeTemplatePath,
  type TemplateCondition,
  isFilledValue,
} from './template-core';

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

export const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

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
      limits?.maxConditionClauses ??
      DEFAULT_TEMPLATE_LIMITS.maxConditionClauses,
    maxConditionDepth:
      limits?.maxConditionDepth ?? DEFAULT_TEMPLATE_LIMITS.maxConditionDepth,
    maxDepth: limits?.maxDepth ?? DEFAULT_TEMPLATE_LIMITS.maxDepth,
    maxOutputNodes:
      limits?.maxOutputNodes ?? DEFAULT_TEMPLATE_LIMITS.maxOutputNodes,
    maxRepeatItems:
      limits?.maxRepeatItems ?? DEFAULT_TEMPLATE_LIMITS.maxRepeatItems,
    maxRows: limits?.maxRows ?? DEFAULT_TEMPLATE_LIMITS.maxRows,
    maxTextLength:
      limits?.maxTextLength ?? DEFAULT_TEMPLATE_LIMITS.maxTextLength,
  };
}

export function createSafeScope(
  source: Readonly<Record<string, unknown>> | null | undefined,
  parent: Readonly<Record<string, unknown>> | null = null
): Record<string, unknown> {
  const scope: Record<string, unknown> = Object.create(null);

  if (parent) {
    for (const key of Object.keys(parent)) {
      if (!BLOCKED_TEMPLATE_KEYS.has(key)) scope[key] = parent[key];
    }
  }
  if (isPlainRecord(source)) {
    for (const key of Object.keys(source)) {
      if (!BLOCKED_TEMPLATE_KEYS.has(key)) scope[key] = source[key];
    }
  }

  return scope;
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
  maxDepth = DEFAULT_TEMPLATE_LIMITS.maxDepth * 2,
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
    if (!BLOCKED_TEMPLATE_KEYS.has(key)) {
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

export function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return (
    isPlainRecord(node) &&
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

export function coalesceAdjacentTextLeaves(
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

export function formatScalarForText(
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

export function fitsTemplateFieldValue(
  node: Record<string, unknown>,
  value: unknown
): value is TemplateFieldValue {
  const { kind } = node;
  switch (kind) {
    case 'text': {
      return typeof value === 'string' && !/[\n\r]/.test(value);
    }
    case 'initials':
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
      return options.some((opt) => isPlainRecord(opt) && opt.value === value);
    }
    case 'multiple': {
      if (!Array.isArray(value)) return false;
      const options = Array.isArray(node.options) ? node.options : [];
      const allowed = new Set(
        options
          .filter(
            (opt): opt is Record<string, unknown> =>
              isPlainRecord(opt) && typeof opt.value === 'string'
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

export function formatFieldForFlattenedText(
  node: Record<string, unknown>,
  value: TemplateFieldValue,
  maxLength?: number,
  onOverflow?: () => void
): string {
  const { kind } = node;
  if (kind === 'choice' && Array.isArray(node.options)) {
    const match = node.options.find(
      (opt) => isPlainRecord(opt) && opt.value === value
    );
    if (isPlainRecord(match) && typeof match.label === 'string') {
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
        isPlainRecord(opt) &&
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

export function extractFieldConditionRefs(condition: unknown): string[] {
  if (!isPlainRecord(condition)) return [];
  if (Array.isArray(condition.all)) {
    return condition.all.flatMap((entry) => extractFieldConditionRefs(entry));
  }
  if (Array.isArray(condition.any)) {
    return condition.any.flatMap((entry) => extractFieldConditionRefs(entry));
  }
  if (typeof condition.ref === 'string') return [condition.ref];
  return [];
}

export function remapFieldConditionRefs(
  condition: unknown,
  renameMap: ReadonlyMap<string, string>
): unknown {
  if (!isPlainRecord(condition)) return condition;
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

export function foldFieldConditionForSurvivingTargets(
  condition: unknown,
  survivingFieldIds: ReadonlySet<string>,
  flattenedValues: ReadonlyMap<string, FlattenedFieldEntry>
):
  | { kind: 'always-false' }
  | { kind: 'always-true' }
  | { condition: unknown; kind: 'keep' } {
  if (!isPlainRecord(condition)) return { condition, kind: 'keep' };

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
      if (!isPlainRecord(entry)) continue;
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
      if (!isPlainRecord(entry)) continue;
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

export function collectFieldIdsInSubtree(
  node: unknown,
  fieldType: string,
  out: Set<string>,
  maxDepth: number = DEFAULT_TEMPLATE_LIMITS.maxDepth,
  depth = 0
): void {
  if (depth > maxDepth || !isPlainRecord(node)) return;
  if (node.type === fieldType && typeof node.fieldId === 'string') {
    out.add(node.fieldId);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      collectFieldIdsInSubtree(child, fieldType, out, maxDepth, depth + 1);
    }
  }
}

export function findUnbalancedBraces(text: string): boolean {
  const stripped = text.replaceAll(TOKEN_RE, '');
  return stripped.includes('{{') || stripped.includes('}}');
}

export function extractTextTokens(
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

export function makeEmptyParagraph(
  paragraphType: string
): Record<string, unknown> {
  return { children: [{ text: '' }], type: paragraphType };
}
