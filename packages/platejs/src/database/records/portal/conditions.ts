import { evaluateFormulaAst } from '../records/evaluate';
import { childNodes, parseFormula, unwrapMemberChain } from '../records/parser';
import {
  isBlockedPropertyKey,
  isDecimalValue,
  normalizeCanonicalScalar,
  type FormulaAstNode,
  type FormulaLimits,
  type FormulaScalar,
} from '../records/scalars';
import type {
  PortalActor,
  PortalConditionRoot,
  PortalConditionValidateOptions,
  PortalConditionValidation,
} from './model';

export type Values = Readonly<Record<string, FormulaScalar>>;
/** What a condition can read besides the actor. */
export type ConditionFacts = Readonly<{
  form?: Values;
  newRec?: Values;
  rec?: Values;
}>;

const DEFAULT_RULE_STEP_LIMIT = 256;
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const USER_FIELDS = new Set([
  'attributes',
  'email',
  'id',
  'isOwner',
  'role',
  'roles',
  'tenantId',
]);
const UNSUPPORTED = new Set(['cell', 'omitted', 'range', 'sheetRef']);
/** They turn an error into a value, and an error has to refuse. */
const BANNED = new Set(['IFERROR', 'IFNA']);

const DECIMAL = /^-?\d+(?:\.\d+)?$/;
/** Whether a cell can hold a value that somebody sent. */
export const isSafeScalarValue = (value: unknown): value is FormulaScalar =>
  value === null ||
  typeof value === 'string' ||
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value)) ||
  (isDecimalValue(value) && DECIMAL.test(value.value.trim())) ||
  (Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item !== 'number' &&
        item !== null &&
        !Array.isArray(item) &&
        isSafeScalarValue(item)
    ));

/** Validates portal condition ast from `expression`, `allowedRoots`, `options` against safety and schema rules in the edge-safe engine. */
export function validatePortalConditionAst(
  expression: string,
  allowedRoots: readonly PortalConditionRoot[],
  options: PortalConditionValidateOptions = {}
): PortalConditionValidation {
  if (typeof expression !== 'string' || !expression.trim()) {
    return {
      error: 'Condition expression must be a non-empty string',
      ok: false,
    };
  }
  const parsed = parseFormula(expression, options.limits);
  if (!parsed.ok) {
    return { error: `Invalid condition syntax: ${parsed.error}`, ok: false };
  }
  const formColumns = new Set<string>();
  const rowColumns = new Set<string>();

  const problemOfPath = (path: readonly string[]): string | undefined => {
    const [root, name] = path;
    const blocked = path.find(isBlockedPropertyKey);
    if (blocked) return `Blocked property key '${blocked}' in portal condition`;
    if (!allowedRoots.some((allowed) => allowed === root)) {
      return `Root '${root}' is not allowed in this condition (allowed: ${allowedRoots.join(', ')})`;
    }
    const length = root === 'user' && name === 'attributes' ? 3 : 2;
    if (path.length < length) {
      return 'user.attributes requires an attribute key';
    }
    const rest = path.slice(length);
    if (rest.length > 1 || (rest[0] ?? 'length') !== 'length') {
      return `Unsupported nested path '${path.join('.')}'`;
    }
    if (root === 'user') {
      return USER_FIELDS.has(name)
        ? undefined
        : `Unknown user property '${name}'`;
    }
    if (!NAME.test(name)) return `Column '${name}' is not identifier-safe`;
    const isForm = root === 'form';
    const known = isForm ? options.intakeColumnIds : options.scalarColumnIds;
    if (known && !known.has(name)) {
      return isForm
        ? `Form field '${name}' is not declared in portal intake.fields`
        : `Column '${name}' is not a stored scalar column on the target table`;
    }
    (isForm ? formColumns : rowColumns).add(name);
    return undefined;
  };
  const problemOf = (node: FormulaAstNode): string | undefined => {
    if (UNSUPPORTED.has(node.kind)) {
      return `Unsupported node kind '${node.kind}' in portal condition`;
    }
    if (node.kind === 'identifier') {
      return `Bare identifier '${node.name}' is not allowed; qualify with ${allowedRoots.join('/')}.<field>`;
    }
    if (node.kind === 'member') {
      const path = unwrapMemberChain(node);
      return path
        ? problemOfPath(path)
        : 'Member expressions must start from an allowed root';
    }
    if (node.kind === 'call' && BANNED.has(node.name.toUpperCase())) {
      return `Function '${node.name}' is disallowed in portal conditions`;
    }
    if (node.kind === 'method' && isBlockedPropertyKey(node.method)) {
      return `Blocked method '${node.method}'`;
    }
    for (const child of childNodes(node)) {
      const problem = problemOf(child);
      if (problem) return problem;
    }
    return undefined;
  };
  const error = problemOf(parsed.ast);
  if (error) return { error, ok: false };
  return {
    ast: parsed.ast,
    ok: true,
    referencedFormColumns: [...formColumns].sort(),
    referencedRowColumns: [...rowColumns].sort(),
  };
}

/** Reads the conditions of a portal for one actor. */
export function conditionsFor(
  actor: PortalActor,
  {
    limits,
    ruleStepLimit = DEFAULT_RULE_STEP_LIMIT,
  }: Readonly<{ limits?: FormulaLimits; ruleStepLimit?: number }>
) {
  const roles = [actor.role, ...(actor.roles ?? [])]
    .map((role) => (typeof role === 'string' ? role.trim() : ''))
    .filter(Boolean);
  const user: Values = {
    email: actor.email ? actor.email.trim().toLowerCase() : null,
    id: actor.id || null,
    isOwner: actor.isOwner === true,
    role: actor.role || null,
    roles: [...new Set(roles)],
    tenantId: actor.tenantId ?? null,
  };
  const maxSteps = Math.min(limits?.maxSteps ?? ruleStepLimit, ruleStepLimit);
  const checks = new Map<string, PortalConditionValidation>();
  const check = (
    expression: string,
    roots: readonly PortalConditionRoot[]
  ): PortalConditionValidation => {
    const key = `${roots.join(',')} ${expression}`;
    const result =
      checks.get(key) ??
      validatePortalConditionAst(expression, roots, { limits });
    checks.set(key, result);
    return result;
  };
  /** Null means that the condition failed. That has to refuse, and not let a later rule decide. */
  const test = (
    expression: string,
    facts: ConditionFacts,
    strictNullComparison = true
  ): boolean | null => {
    const { form, newRec, rec } = facts;
    const roots = Object.keys(facts) as Array<keyof ConditionFacts>;
    const checked = check(expression, ['user', ...roots]);
    if (!checked.ok) return null;
    // A hidden column fails the whole condition, even in a part that would not run.
    const isMissing = (name: string) =>
      [newRec, rec].some((values) => values && !Object.hasOwn(values, name));
    if (checked.referencedRowColumns.some(isMissing)) return null;
    const roomOf = { form, newRec, rec, user };
    const { value } = evaluateFormulaAst(
      checked.ast,
      {
        resolveMember: ([root, name, key, ...rest]) => {
          const isAttribute = root === 'user' && name === 'attributes';
          if (rest.length > 0 || (key !== undefined) !== isAttribute) {
            return undefined;
          }
          const values = isAttribute
            ? actor.attributes
            : roomOf[root as PortalConditionRoot];
          const field = isAttribute ? key : name;
          return values && Object.hasOwn(values, field)
            ? normalizeCanonicalScalar(values[field])
            : { error: '#NAME?' };
        },
        strictNullComparison,
      },
      { ...limits, maxSteps }
    );
    return typeof value === 'boolean' ? value : null;
  };
  return { check, test };
}
