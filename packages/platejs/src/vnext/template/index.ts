import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  isSafeObjectKey,
  isTextNode,
} from '../core';

export interface DocumentTemplate {
  readonly id: string;
  readonly name: string;
  readonly requiredSlots?: readonly string[];
  readonly value: DocumentValue;
}

const SLOT_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const SAFE_SEGMENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const NUMERIC_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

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
  return raw.replace(SLOT_RE, (full, key: string) =>
    isSafeObjectKey(key) && Object.hasOwn(vars, key) ? vars[key] : full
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

export type TemplateValueKind =
  | 'array'
  | 'boolean'
  | 'date'
  | 'json'
  | 'number'
  | 'string';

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
  keyBy?: string;
  repeat?: string;
  slotId?: string;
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

export type ResolvedTemplateLimits = Readonly<{
  maxConditionClauses: number;
  maxConditionDepth: number;
  maxDepth: number;
  maxOutputNodes: number;
  maxRepeatItems: number;
  maxRows: number;
  maxTextLength: number;
}>;

export const DEFAULT_TEMPLATE_LIMITS: ResolvedTemplateLimits = Object.freeze({
  maxConditionClauses: 32,
  maxConditionDepth: 8,
  maxDepth: 16,
  maxOutputNodes: 10_000,
  maxRepeatItems: 500,
  maxRows: 1000,
  maxTextLength: 100_000,
});

export type TemplateMissingPolicy = 'blank' | 'error' | 'keep';
export type TemplateProjectionMode = 'author' | 'live';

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

function createSafeScope(
  source: Readonly<Record<string, unknown>> | null | undefined,
  parent: Readonly<Record<string, unknown>> | null = null
): Record<string, unknown> {
  const scope: Record<string, unknown> = Object.create(null);
  if (parent) {
    for (const key of Object.keys(parent)) {
      if (!BLOCKED_TEMPLATE_KEYS.has(key)) scope[key] = parent[key];
    }
  }
  if (isPlainObject(source)) {
    for (const key of Object.keys(source)) {
      if (!BLOCKED_TEMPLATE_KEYS.has(key)) scope[key] = source[key];
    }
  }
  return scope;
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

function collectConditionVars(
  condition: TemplateCondition,
  out: Set<string>
): void {
  if ('all' in condition) {
    for (const c of condition.all) collectConditionVars(c, out);
    return;
  }
  if ('any' in condition) {
    for (const c of condition.any) collectConditionVars(c, out);
    return;
  }
  if ('not' in condition) {
    collectConditionVars(condition.not, out);
    return;
  }
  out.add(condition.var);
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

function resolveLimits(limits?: TemplateLimits): ResolvedTemplateLimits {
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

export function extractTemplateSchema(
  template: TemplateDocumentInput,
  options?: TemplateCompileOptions
): TemplateSchemaSummary {
  const types = resolveTypes(options?.types);
  const limits = resolveLimits(options?.limits);
  const fields: TemplateFieldSummary[] = [];
  const conditionVars = new Set<string>();
  const tokenVars = new Set<string>();
  const roles = new Set<string>();
  const problems: TemplateCompileProblem[] = [];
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
  let lockedBlockCount = 0;

  const walk = (
    nodes: readonly unknown[],
    basePath: ReadonlyArray<number | string>,
    inConditional: boolean,
    repeatCtx: { readonly as: string; readonly key: string } | null,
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
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || typeof node !== 'object') continue;
      const rec = node as Record<string, unknown>;
      const path = [...basePath, i];
      if (typeof rec.text === 'string') {
        TOKEN_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = TOKEN_RE.exec(rec.text)) !== null) {
          const expr = match[1]?.trim();
          if (!expr) continue;
          const tokenText = expr;
          if (!isSafeTemplatePath(expr)) {
            problems.push({
              code: 'invalid-token',
              detail: `Invalid template token "${tokenText}".`,
              path,
            });
            continue;
          }
          if (repeatCtx) {
            const entry = repeatMap.get(repeatCtx.key);
            if (entry) {
              if (expr.startsWith(`${repeatCtx.as}.`)) {
                entry.itemVariables.add(expr.slice(repeatCtx.as.length + 1));
              } else {
                entry.bareVariables.add(expr);
              }
            }
          }
          tokenVars.add(expr);
        }
        continue;
      }

      if (rec.locked === true || rec.lock) {
        lockedBlockCount += 1;
      }

      let nextCond = inConditional;
      let nextRepeat = repeatCtx;
      if (rec.templateRule !== undefined) {
        if (!isTemplateClauseRule(rec.templateRule, limits)) {
          problems.push({
            code: 'invalid-rule',
            detail: 'Invalid templateRule object.',
            path,
          });
        } else {
          const rule = rec.templateRule;
          if (rule.if) {
            nextCond = true;
            collectConditionVars(rule.if, conditionVars);
          } else if (rule.elseIf) {
            nextCond = true;
            collectConditionVars(rule.elseIf, conditionVars);
          } else if (rule.else) {
            nextCond = true;
          }
          if (rule.repeat) {
            const alias = rule.as ?? 'item';
            let entry = repeatMap.get(rule.repeat);
            if (!entry) {
              entry = {
                aliases: new Set([alias]),
                as: alias,
                bareVariables: new Set(),
                fieldNames: new Set(),
                itemVariables: new Set(),
              };
              repeatMap.set(rule.repeat, entry);
            } else {
              entry.aliases.add(alias);
            }
            nextRepeat = { as: alias, key: rule.repeat };
          }
        }
      }

      if (rec.type === types.field && typeof rec.fieldId === 'string') {
        const role = typeof rec.role === 'string' ? rec.role : 'signer';
        roles.add(role);
        const name = typeof rec.name === 'string' ? rec.name : undefined;
        if (nextRepeat && name) {
          repeatMap.get(nextRepeat.key)?.fieldNames.add(name);
        }
        const rawOptions = Array.isArray(rec.options)
          ? rec.options
              .filter(
                (o): o is { label: string; value: string } =>
                  isPlainObject(o) &&
                  typeof o.label === 'string' &&
                  typeof o.value === 'string'
              )
              .map((o) => ({ label: o.label, value: o.value }))
          : undefined;
        fields.push({
          fieldId: rec.fieldId,
          inConditionalBranch: nextCond,
          ...(nextRepeat ? { inRepeatKey: nextRepeat.key } : {}),
          kind: typeof rec.kind === 'string' ? rec.kind : 'text',
          label: typeof rec.label === 'string' ? rec.label : rec.fieldId,
          ...(name ? { name } : {}),
          ...(rawOptions ? { options: rawOptions } : {}),
          required: rec.required === true,
          role,
        });
      }

      if (Array.isArray(rec.children)) {
        walk(rec.children, path, nextCond, nextRepeat, depth + 1);
      }
    }
  };

  walk(template.children ?? [], ['children'], false, null, 0);
  if (template.roots) {
    for (const [rootKey, rootNodes] of Object.entries(template.roots)) {
      if (Array.isArray(rootNodes)) {
        walk(rootNodes, ['roots', rootKey], false, null, 0);
      }
    }
  }

  const variables = new Set<string>([...conditionVars, ...tokenVars]);
  for (const key of repeatMap.keys()) variables.add(key);

  const repeats: TemplateRepeatSummary[] = [...repeatMap.entries()].map(
    ([key, entry]) => ({
      aliases: [...entry.aliases].sort(),
      as: entry.as,
      bareVariables: [...entry.bareVariables].sort(),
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
    variables: [...variables].sort(),
  };
}

function isFieldValue(value: unknown): value is TemplateFieldValue {
  if (typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every((v) => typeof v === 'string');
  }
  return false;
}

export function compileTemplate(
  template: TemplateDocumentInput,
  input: TemplateCompileInput
): TemplateCompileResult {
  const types = resolveTypes(input.types);
  const limits = resolveLimits(input.limits);
  const missingPolicy: TemplateMissingPolicy = input.missingPolicy ?? 'blank';
  const prefillRole = input.prefillRole ?? 'app';
  const flattenPrefilled = input.flattenPrefilled === true;

  const problems: TemplateCompileProblem[] = [];
  const prefillValues: Record<string, TemplateFieldValue> = Object.create(null);
  let prunedBranches = 0;
  let expandedRows = 0;
  let substitutedTokens = 0;
  let prefilledFields = 0;
  let flattenedFields = 0;
  let outputNodes = 0;

  const rootScope = createSafeScope(input.data);

  const substituteText = (
    text: string,
    scope: Readonly<Record<string, unknown>>,
    path: ReadonlyArray<number | string>
  ): string =>
    text.replace(TOKEN_RE, (full, rawExpr: string) => {
      const expr = rawExpr.trim();
      const tokenText = expr;
      if (!isSafeTemplatePath(expr)) {
        problems.push({
          code: 'invalid-token',
          detail: `Invalid template token "${tokenText}".`,
          path,
        });
        return full;
      }
      const res = readScopePath(scope, expr);
      if (!res.found || res.value === undefined || res.value === null) {
        if (missingPolicy === 'error') {
          problems.push({
            code: 'missing-variable',
            detail: `Missing template variable "${expr}".`,
            path,
          });
          return '';
        }
        return missingPolicy === 'keep' ? full : '';
      }
      substitutedTokens += 1;
      return formatTemplateValue(res.value);
    });

  const compileList = (
    nodes: readonly unknown[],
    scope: Readonly<Record<string, unknown>>,
    basePath: ReadonlyArray<number | string>,
    repeatSuffix: string,
    depth: number
  ): unknown[] => {
    if (depth > limits.maxDepth) {
      problems.push({
        code: 'limit-exceeded',
        detail: `Template nesting depth exceeded ${limits.maxDepth}.`,
        path: basePath,
      });
      return [];
    }

    const out: unknown[] = [];
    let branchMatched = false;
    let inBranchChain = false;

    for (let i = 0; i < nodes.length; i += 1) {
      const raw = nodes[i];
      if (!raw || typeof raw !== 'object') continue;
      const node = raw as Record<string, unknown>;
      const path = [...basePath, i];

      if (typeof node.text === 'string') {
        outputNodes += 1;
        out.push({
          ...cloneValue(node),
          text: substituteText(node.text, scope, path),
        });
        inBranchChain = false;
        continue;
      }

      const rawRule = node.templateRule;
      let rule: TemplateClauseRule | undefined;
      if (rawRule !== undefined) {
        if (!isTemplateClauseRule(rawRule, limits)) {
          problems.push({
            code: 'invalid-rule',
            detail: 'Invalid templateRule.',
            path,
          });
          continue;
        }
        rule = rawRule;
      }

      if (rule?.if) {
        inBranchChain = true;
        branchMatched = evaluateTemplateCondition(rule.if, scope);
        if (!branchMatched) {
          prunedBranches += 1;
          continue;
        }
      } else if (rule?.elseIf) {
        if (!inBranchChain) {
          problems.push({
            code: 'orphan-branch',
            detail: 'elseIf branch without preceding if.',
            path,
          });
          continue;
        }
        if (branchMatched) {
          prunedBranches += 1;
          continue;
        }
        branchMatched = evaluateTemplateCondition(rule.elseIf, scope);
        if (!branchMatched) {
          prunedBranches += 1;
          continue;
        }
      } else if (rule?.else) {
        if (!inBranchChain) {
          problems.push({
            code: 'orphan-branch',
            detail: 'else branch without preceding if.',
            path,
          });
          continue;
        }
        inBranchChain = false;
        if (branchMatched) {
          prunedBranches += 1;
          continue;
        }
      } else {
        inBranchChain = false;
      }

      const emitOne = (
        itemScope: Readonly<Record<string, unknown>>,
        suffix: string
      ) => {
        const cloned: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(node)) {
          if (k === 'templateRule' || k === 'children') continue;
          if (BLOCKED_TEMPLATE_KEYS.has(k)) continue;
          cloned[k] = cloneValue(v);
        }
        if (suffix && typeof cloned.id === 'string') {
          cloned.id = `${cloned.id}${suffix}`;
        }
        if (cloned.type === types.field && typeof cloned.fieldId === 'string') {
          const finalFieldId = suffix
            ? `${cloned.fieldId}${suffix}`
            : cloned.fieldId;
          cloned.fieldId = finalFieldId;
          const fieldName =
            typeof cloned.name === 'string' ? cloned.name : undefined;
          if (suffix && fieldName) {
            cloned.name = `${fieldName}${suffix}`;
          }
          const role = typeof cloned.role === 'string' ? cloned.role : 'signer';
          const lookupKey = fieldName ?? (node.fieldId as string);
          if (role === prefillRole && lookupKey) {
            const found = readScopePath(itemScope, lookupKey);
            if (found.found && isFieldValue(found.value)) {
              if (flattenPrefilled) {
                flattenedFields += 1;
                outputNodes += 1;
                out.push({ text: formatTemplateValue(found.value) });
                return;
              }
              prefilledFields += 1;
              prefillValues[finalFieldId] = found.value;
            }
          }
        }

        if (Array.isArray(node.children)) {
          cloned.children = compileList(
            node.children,
            itemScope,
            path,
            suffix,
            depth + 1
          );
        }
        outputNodes += 1;
        out.push(cloned);
      };

      if (rule?.repeat) {
        const found = readScopePath(scope, rule.repeat);
        const items = found.value;
        if (items === undefined || items === null) {
          if (missingPolicy === 'error') {
            problems.push({
              code: 'missing-variable',
              detail: `Missing repeat collection "${rule.repeat}".`,
              path,
            });
          }
          continue;
        }
        if (!Array.isArray(items)) {
          problems.push({
            code: 'invalid-repeat-data',
            detail: `Repeat collection "${rule.repeat}" must be an array.`,
            path,
          });
          continue;
        }
        if (items.length > limits.maxRepeatItems) {
          problems.push({
            code: 'limit-exceeded',
            detail: `Repeat items exceeded ${limits.maxRepeatItems}.`,
            path,
          });
          continue;
        }
        const alias = rule.as ?? 'item';
        for (let r = 0; r < items.length; r += 1) {
          const item = items[r];
          const childScope = createSafeScope(
            isPlainObject(item) ? item : undefined,
            scope
          );
          childScope[alias] = item;
          expandedRows += 1;
          emitOne(childScope, `${repeatSuffix}__r${r}`);
        }
      } else {
        emitOne(scope, repeatSuffix);
      }
    }
    return out;
  };

  const children = compileList(
    template.children ?? [],
    rootScope,
    ['children'],
    '',
    0
  );
  let roots: Record<string, readonly unknown[]> | undefined;
  if (template.roots) {
    roots = {};
    for (const [k, v] of Object.entries(template.roots)) {
      if (BLOCKED_TEMPLATE_KEYS.has(k) || !Array.isArray(v)) continue;
      roots[k] = compileList(v, rootScope, ['roots', k], '', 0);
    }
  }

  if (problems.length > 0) {
    return {
      ok: false,
      problems: problems as [
        TemplateCompileProblem,
        ...TemplateCompileProblem[],
      ],
    };
  }

  const document: TemplateDocumentInput = {
    children,
    ...(template.meta ? { meta: cloneValue(template.meta) } : {}),
    ...(template.records ? { records: cloneValue(template.records) } : {}),
    ...(roots ? { roots } : {}),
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

function quoteCsvField(value: string): string {
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function sanitizeTemplateCsvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const raw = typeof value === 'string' ? value : formatTemplateValue(value);
  const trimmed = raw.trimStart();
  const lead = trimmed[0];
  const dangerous =
    !NUMERIC_LITERAL_RE.test(raw.trim()) &&
    (lead === '=' ||
      lead === '+' ||
      lead === '-' ||
      lead === '@' ||
      lead === '|' ||
      raw.startsWith('\t') ||
      raw.startsWith('\r'));
  return quoteCsvField(dangerous ? `'${raw}` : raw);
}

export function exportMergeSummaryCsv(
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
  columns: readonly string[]
): string {
  const headerLine = columns.map((c) => sanitizeTemplateCsvCell(c)).join(',');
  const dataLines = rows.map((row) =>
    columns
      .map((c) =>
        Object.hasOwn(row, c) ? sanitizeTemplateCsvCell(row[c]) : ''
      )
      .join(',')
  );
  return [headerLine, ...dataLines].join('\n');
}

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
      : ['recipientId', 'status'];

  let allOk = true;
  for (const row of rows) {
    if (seenRecipients.has(row.recipientId)) {
      allOk = false;
      const problem: TemplateCompileProblem = {
        code: 'duplicate-node-id',
        detail: `Duplicate recipientId "${row.recipientId}".`,
      };
      batchProblems.push(problem);
      packets.push({
        ok: false,
        problems: [problem],
        recipientId: row.recipientId,
      });
      summaryRows.push({ recipientId: row.recipientId, status: 'error' });
      continue;
    }
    seenRecipients.add(row.recipientId);
    const compiled = compileTemplate(template, {
      data: row.data,
      flattenPrefilled: options?.flattenPrefilled,
      limits: options?.limits,
      missingPolicy: options?.missingPolicy,
      prefillRole: options?.prefillRole,
      types: options?.types,
    });
    const scope = createSafeScope(row.data);
    const summaryRow: Record<string, unknown> = {
      recipientId: row.recipientId,
      status: compiled.ok ? 'ok' : 'error',
    };
    for (const col of summaryCols) {
      if (col === 'recipientId' || col === 'status') continue;
      const read = readScopePath(scope, col);
      summaryRow[col] = read.found ? read.value : '';
    }
    summaryRows.push(summaryRow);

    if (compiled.ok) {
      packets.push({
        document: compiled.document,
        ok: true,
        prefillSubmission: compiled.prefillSubmission,
        recipientId: row.recipientId,
        stats: compiled.stats,
      });
    } else {
      allOk = false;
      packets.push({
        ok: false,
        problems: compiled.problems,
        recipientId: row.recipientId,
      });
    }
  }

  return {
    ok: allOk && batchProblems.length === 0,
    packets,
    problems: batchProblems,
    summaryCsv: exportMergeSummaryCsv(summaryRows, summaryCols),
  };
}
