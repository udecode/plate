import type { RecordFieldValue } from '../records/bases-types';
import { parseFormula, unwrapMemberChain } from '../records/parser';
import type {
  RelationalColumnDef,
  RelationalScalarColumnDef,
} from '../records/relations';
import {
  formatFormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  normalizeCanonicalScalar,
  type DecimalValue,
  type FormulaAstNode,
  type FormulaScalar,
} from '../records/scalars';
import type {
  PortalAccessRule,
  PortalConditionRoot,
  PortalConditionValidateOptions,
  PortalConditionValidation,
  PortalPermissionFlag,
} from './model';

export const MAX_PORTAL_RULES = 64;

export const MAX_PORTAL_COLUMNS = 256;

export const MAX_PORTAL_INTAKE_FIELDS = 128;

export const MAX_PORTAL_APPROVAL_ACTIONS = 32;

export const DEFAULT_MAX_PORTAL_ROWS = 5000;

export const DEFAULT_RULE_STEP_LIMIT = 256;

const IDENTIFIER_SAFE_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const USER_ROOT_PROPS = new Set<string>([
  'attributes',
  'email',
  'id',
  'isOwner',
  'role',
  'roles',
  'tenantId',
]);

const BANNED_CONDITION_FUNCTIONS = new Set<string>(['IFERROR', 'IFNA']);

export function isScalarColumn(
  col: RelationalColumnDef
): col is RelationalScalarColumnDef {
  return (
    col.kind !== 'formula' &&
    col.kind !== 'lookup' &&
    col.kind !== 'relation' &&
    col.kind !== 'rollup'
  );
}

export function isSafeNonEmptyId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (trimmed !== value) return false;
  if (isBlockedPropertyKey(trimmed)) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

const STRICT_DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;

export function isSafeScalarValue(value: unknown): value is FormulaScalar {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    if (typeof value === 'number' && !Number.isFinite(value)) return false;
    return true;
  }
  if (isDecimalValue(value)) {
    return STRICT_DECIMAL_RE.test(value.value.trim());
  }
  if (Array.isArray(value)) {
    return value.every(
      (item) =>
        typeof item === 'string' ||
        typeof item === 'boolean' ||
        (isDecimalValue(item) && STRICT_DECIMAL_RE.test(item.value.trim()))
    );
  }
  return false;
}

export function normalizeCellScalar(value: unknown): FormulaScalar {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCanonicalScalar(item));
  }
  return normalizeCanonicalScalar(value);
}

export function toStoredRecordValue(
  value: FormulaScalar
): DecimalValue | RecordFieldValue {
  if (value === null || isFormulaError(value)) return null;
  if (isDecimalValue(value)) return value;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  return value.map((item) => formatFormulaScalar(item));
}

export function allowedRootsForRule(
  rule: PortalAccessRule
): PortalConditionRoot[] {
  const flags = Object.entries(rule.permissions)
    .filter(([, v]) => typeof v === 'boolean')
    .map(([k]) => k as PortalPermissionFlag);
  if (flags.length === 0) return ['user'];

  const sets: Array<ReadonlySet<PortalConditionRoot>> = flags.map((flag) => {
    switch (flag) {
      case 'R':
      case 'D': {
        return new Set<PortalConditionRoot>(['rec', 'user']);
      }
      case 'C': {
        return new Set<PortalConditionRoot>(['newRec', 'user']);
      }
      case 'U': {
        return new Set<PortalConditionRoot>(['newRec', 'rec', 'user']);
      }
      default: {
        return new Set<PortalConditionRoot>(['user']);
      }
    }
  });

  const all: PortalConditionRoot[] = ['user', 'rec', 'newRec'];
  return all.filter((root) => sets.every((s) => s.has(root)));
}

/** Validates portal condition ast from `expression`, `allowedRoots`, `options` against safety and schema rules in the edge-safe engine. */
export function validatePortalConditionAst(
  expression: string,
  allowedRoots: readonly PortalConditionRoot[],
  options?: PortalConditionValidateOptions
): PortalConditionValidation {
  if (typeof expression !== 'string' || !expression.trim()) {
    return {
      error: 'Condition expression must be a non-empty string',
      ok: false,
    };
  }
  const parsed = parseFormula(expression, options?.limits);
  if (!parsed.ok) {
    return { error: `Invalid condition syntax: ${parsed.error}`, ok: false };
  }

  const allowedSet = new Set<string>(allowedRoots);
  const referencedRowColumns = new Set<string>();
  const referencedFormColumns = new Set<string>();
  let firstError: string | null = null;

  const fail = (message: string) => {
    if (!firstError) firstError = message;
  };

  const walk = (node: FormulaAstNode) => {
    if (firstError) return;
    switch (node.kind) {
      case 'boolean':
      case 'decimal':
      case 'null':
      case 'string': {
        return;
      }
      case 'cell':
      case 'omitted':
      case 'range':
      case 'sheetRef': {
        fail(`Unsupported node kind '${node.kind}' in portal condition`);
        return;
      }
      case 'identifier': {
        fail(
          `Bare identifier '${node.name}' is not allowed; qualify with ${allowedRoots.join('/')}.<field>`
        );
        return;
      }
      case 'unary': {
        walk(node.operand);
        return;
      }
      case 'binary': {
        walk(node.left);
        walk(node.right);
        return;
      }
      case 'call': {
        if (BANNED_CONDITION_FUNCTIONS.has(node.name.toUpperCase())) {
          fail(`Function '${node.name}' is disallowed in portal conditions`);
          return;
        }
        for (const arg of node.args) walk(arg);
        return;
      }
      case 'method': {
        if (isBlockedPropertyKey(node.method)) {
          fail(`Blocked method '${node.method}'`);
          return;
        }
        walk(node.object);
        for (const arg of node.args) walk(arg);
        return;
      }
      case 'member': {
        const chain = unwrapMemberChain(node);
        if (!chain || chain.length < 2) {
          fail('Member expressions must start from an allowed root');
          return;
        }
        for (const seg of chain) {
          if (isBlockedPropertyKey(seg)) {
            fail(`Blocked property key '${seg}' in portal condition`);
            return;
          }
        }
        const [root, second, third] = chain;
        if (!allowedSet.has(root)) {
          fail(
            `Root '${root}' is not allowed in this condition (allowed: ${allowedRoots.join(', ')})`
          );
          return;
        }

        if (root === 'user') {
          if (!USER_ROOT_PROPS.has(second)) {
            fail(`Unknown user property '${second}'`);
            return;
          }
          if (second === 'attributes') {
            if (chain.length < 3 || chain.length > 4) {
              fail('user.attributes requires an attribute key');
              return;
            }
            if (chain.length === 4 && chain[3] !== 'length') {
              fail(`Unsupported nested path '${chain.join('.')}'`);
              return;
            }
          } else if (
            chain.length > 3 ||
            (chain.length === 3 && third !== 'length')
          ) {
            fail(`Unsupported nested path '${chain.join('.')}'`);
            return;
          }
          return;
        }

        if (root === 'rec' || root === 'newRec') {
          if (chain.length > 3 || (chain.length === 3 && third !== 'length')) {
            fail(`Unsupported nested path '${chain.join('.')}'`);
            return;
          }
          if (!IDENTIFIER_SAFE_RE.test(second)) {
            fail(`Column '${second}' is not identifier-safe`);
            return;
          }
          if (
            options?.scalarColumnIds &&
            !options.scalarColumnIds.has(second)
          ) {
            fail(
              `Column '${second}' is not a stored scalar column on the target table`
            );
            return;
          }
          referencedRowColumns.add(second);
          return;
        }

        if (root === 'form') {
          if (chain.length > 3 || (chain.length === 3 && third !== 'length')) {
            fail(`Unsupported nested path '${chain.join('.')}'`);
            return;
          }
          if (!IDENTIFIER_SAFE_RE.test(second)) {
            fail(`Form field '${second}' is not identifier-safe`);
            return;
          }
          if (
            options?.intakeColumnIds &&
            !options.intakeColumnIds.has(second)
          ) {
            fail(
              `Form field '${second}' is not declared in portal intake.fields`
            );
            return;
          }
          referencedFormColumns.add(second);
        }
      }
    }
  };

  walk(parsed.ast);
  if (firstError) return { error: firstError, ok: false };

  return {
    ast: parsed.ast,
    ok: true,
    referencedFormColumns: [...referencedFormColumns].sort(),
    referencedRowColumns: [...referencedRowColumns].sort(),
  };
}
