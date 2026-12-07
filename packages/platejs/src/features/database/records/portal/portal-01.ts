import {
  type DecimalValue,
  formatFormulaScalar,
  type FormulaAstNode,
  type FormulaLimits,
  type FormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  normalizeCanonicalScalar,
  type RecordFieldValue,
} from '../records/records-01';
import { parseFormula } from '../records/records-02';
import type { RelationalScalarColumnDef } from '../records/records-08';
import type {
  RelationalColumnDef,
  RelationalEvaluateOptions,
  RelationalRow,
} from '../records/records-09';

/** Allowed portal kind values ('approval-dashboard' | 'intake-form' | 'record-portal') in the edge-safe engine. */
export type PortalKind = 'approval-dashboard' | 'intake-form' | 'record-portal';

/** Allowed portal permission flag values ('C' | 'D' | 'R' | 'S' | 'U') in the edge-safe engine. */
export type PortalPermissionFlag = 'C' | 'D' | 'R' | 'S' | 'U';

/** Allowed portal rule scope values ('columns' | 'structure' | 'table') in the edge-safe engine. */
export type PortalRuleScope = 'columns' | 'structure' | 'table';

/** Allowed portal row owner match key values ('email' | 'id') in the edge-safe engine. */
export type PortalRowOwnerMatchKey = 'email' | 'id';

/** Allowed portal condition root values ('form' | 'newRec' | 'rec' | 'user') in the edge-safe engine. */
export type PortalConditionRoot = 'form' | 'newRec' | 'rec' | 'user';

/** Structured payload carrying `attributes`, `email`, `id`, `isOwner`, `role`, and more for the edge-safe engine. */
export type PortalActor = Readonly<{
  attributes?: Readonly<Record<string, FormulaScalar>>;
  email?: string;
  id: string;
  isOwner?: boolean;
  role: string;
  roles?: readonly string[];
  tenantId?: string;
}>;

/** Structured payload carrying `columns`, `condition`, `id`, `memo`, `permissions`, and more for the edge-safe engine. */
export type PortalAccessRule = Readonly<{
  columns?: readonly string[];
  condition?: string;
  id: string;
  memo?: string;
  permissions: Readonly<Partial<Record<PortalPermissionFlag, boolean>>>;
  scope: PortalRuleScope;
  tableId?: string;
}>;

/** Structured payload carrying `columnId`, `defaultValue`, `helperText`, `label`, `locked`, and more for the edge-safe engine. */
export type PortalIntakeFieldSpec = Readonly<{
  columnId: string;
  defaultValue?: FormulaScalar;
  helperText?: string;
  label?: string;
  locked?: boolean;
  options?: readonly string[];
  placeholder?: string;
  required?: boolean;
  requiredWhen?: string;
  visibleWhen?: string;
}>;

/** Structured payload carrying `id`, `label`, `setCells`, `variant`, `visibleWhen` for the edge-safe engine. */
export type PortalApprovalActionSpec = Readonly<{
  id: string;
  label: string;
  setCells: Readonly<Record<string, FormulaScalar>>;
  variant?: 'default' | 'destructive' | 'outline';
  visibleWhen?: string;
}>;

/** Structured payload carrying `actionOnlyColumns`, `approvalActions`, `createdByColumn`, `defaultFilter`, `description`, and more for the edge-safe engine. */
export type PortalDefinition = Readonly<{
  actionOnlyColumns?: readonly string[];
  approvalActions?: readonly PortalApprovalActionSpec[];
  createdByColumn?: string;
  defaultFilter?: string;
  description?: string;
  editableColumns?: readonly string[];
  id: string;
  intake?: Readonly<{
    fields: readonly PortalIntakeFieldSpec[];
    submitLabel?: string;
    successMessage?: string;
  }>;
  kind: PortalKind;
  name: string;
  rowOwnerBypassRoles?: readonly string[];
  rowOwnerColumns?: readonly string[];
  rowOwnerMatchKey?: PortalRowOwnerMatchKey;
  rules: readonly PortalAccessRule[];
  schemaLocked?: boolean;
  tableId: string;
  visibleColumns?: readonly string[];
}>;

/** Structured payload carrying `intakeColumnIds`, `limits`, `scalarColumnIds` for the edge-safe engine. */
export type PortalConditionValidateOptions = Readonly<{
  intakeColumnIds?: ReadonlySet<string>;
  limits?: FormulaLimits;
  scalarColumnIds?: ReadonlySet<string>;
}>;

/** Discriminated union of 2 portal condition validation shapes in the edge-safe engine. */
export type PortalConditionValidation =
  | Readonly<{
      ast: FormulaAstNode;
      ok: true;
      referencedFormColumns: readonly string[];
      referencedRowColumns: readonly string[];
    }>
  | Readonly<{
      error: string;
      ok: false;
    }>;

/** Discriminated union of 2 portal workspace validation shapes in the edge-safe engine. */
export type PortalWorkspaceValidation =
  | Readonly<{
      conditionReadColumns: readonly string[];
      ok: true;
    }>
  | Readonly<{
      errors: readonly string[];
      ok: false;
    }>;

/** Structured payload carrying `id`, `kind`, `name` for the edge-safe engine. */
export type PortalProjectedColumn = Readonly<{
  id: string;
  kind: RelationalColumnDef['kind'];
  name: string;
}>;

/** Structured payload carrying `availableActionIds`, `canDelete`, `canUpdate`, `cells`, `computedCells`, and more for the edge-safe engine. */
export type PortalProjectedRow = Readonly<{
  availableActionIds: readonly string[];
  canDelete: boolean;
  canUpdate: boolean;
  cells: Readonly<Record<string, FormulaScalar>>;
  computedCells: Readonly<Record<string, FormulaScalar>>;
  editableColumns: readonly string[];
  id: string;
}>;

/** Structured payload carrying `columnId`, `error`, `helperText`, `label`, `locked`, and more for the edge-safe engine. */
export type PortalIntakeFieldState = Readonly<{
  columnId: string;
  error?: string;
  helperText?: string;
  label: string;
  locked: boolean;
  options?: readonly string[];
  placeholder?: string;
  required: boolean;
  value: FormulaScalar;
  visible: boolean;
}>;

/** Structured payload carrying `effectiveValues`, `fieldErrors`, `fields`, `hiddenSubmittedColumns`, `lockedTamperedColumns`, and more for the edge-safe engine. */
export type PortalIntakeEvaluation = Readonly<{
  effectiveValues: Readonly<Record<string, FormulaScalar>>;
  fieldErrors: Readonly<Record<string, string>>;
  fields: readonly PortalIntakeFieldState[];
  hiddenSubmittedColumns: readonly string[];
  lockedTamperedColumns: readonly string[];
  ok: boolean;
  unknownSubmittedColumns: readonly string[];
}>;

/** Structured payload carrying `approvalActions`, `budgetExceeded`, `columns`, `description`, `intake`, and more for the edge-safe engine. */
export type PortalProjectionResult = Readonly<{
  approvalActions: ReadonlyArray<
    Readonly<{
      id: string;
      label: string;
      variant?: 'default' | 'destructive' | 'outline';
    }>
  >;
  budgetExceeded?: boolean;
  columns: readonly PortalProjectedColumn[];
  description?: string;
  intake?: PortalIntakeEvaluation;
  invalidPortal?: boolean;
  kind: PortalKind;
  name: string;
  permissions: Readonly<{
    canCreate: boolean;
    canModifySchema: boolean;
  }>;
  portalId: string;
  rows: readonly PortalProjectedRow[];
  schemaLocked: boolean;
  tableId: string;
}>;

/** Structured payload carrying `canReadTableField`, `canReadTableRow`, `canWriteTableField`, `limits`, `maxRows`, and more for the edge-safe engine. */
export type PortalProjectOptions = Readonly<{
  canReadTableField?: (tableId: string, columnId: string) => boolean;
  canReadTableRow?: (tableId: string, row: RelationalRow) => boolean;
  canWriteTableField?: (tableId: string, columnId: string) => boolean;
  limits?: FormulaLimits;
  maxRows?: number;
  relationalLimits?: RelationalEvaluateOptions;
  ruleStepLimit?: number;
}>;

/** Discriminated union of 4 portal mutation input shapes in the edge-safe engine. */
export type PortalMutationInput =
  | Readonly<{
      cells: Readonly<Record<string, unknown>>;
      kind: 'create';
      rowId: string;
    }>
  | Readonly<{
      kind: 'delete';
      rowId: string;
    }>
  | Readonly<{
      kind: 'schema';
      operation:
        | 'add-column'
        | 'edit-formula'
        | 'edit-rules'
        | 'remove-column'
        | 'rename-column';
    }>
  | Readonly<{
      actionId?: string;
      kind: 'update';
      patch?: Readonly<Record<string, unknown>>;
      rowId: string;
    }>;

/** Allowed portal mutation refusal code values ('portal-action-denied' | 'portal-column-write-denied' | 'portal-hidden-field-submitted' | 'portal-invalid-definition' | 'portal-invalid-payload' (12 variants)) in the edge-safe engine. */
export type PortalMutationRefusalCode =
  | 'portal-action-denied'
  | 'portal-column-write-denied'
  | 'portal-hidden-field-submitted'
  | 'portal-invalid-definition'
  | 'portal-invalid-payload'
  | 'portal-locked-field-tamper'
  | 'portal-row-limit-exceeded'
  | 'portal-row-not-found-or-denied'
  | 'portal-row-owner-spoof'
  | 'portal-rule-denied'
  | 'portal-schema-locked'
  | 'portal-validation-failed';

/** Discriminated union of 2 portal mutation decision shapes in the edge-safe engine. */
export type PortalMutationDecision =
  | Readonly<{
      beforeRow?: RelationalRow;
      changedColumns: readonly string[];
      kind: 'create' | 'delete' | 'schema' | 'update';
      nextRow?: RelationalRow;
      ok: true;
      projectedRow?: PortalProjectedRow;
      rowId?: string;
    }>
  | Readonly<{
      code: PortalMutationRefusalCode;
      fieldErrors?: Readonly<Record<string, string>>;
      ok: false;
      reason: string;
    }>;

/** Structured payload carrying `actorRowOwnerIdentity`, `canCreate`, `canModifySchema`, `conditionReadColumns`, `hiddenColumnIds`, and more for the edge-safe engine. */
export type PortalViewAsDiagnostics = Readonly<{
  actorRowOwnerIdentity: string | null;
  canCreate: boolean;
  canModifySchema: boolean;
  conditionReadColumns: readonly string[];
  hiddenColumnIds: readonly string[];
  hiddenRowCount: number;
  rowOwnerBypass: boolean;
  schemaLockedForActor: boolean;
  totalSourceRows: number;
  visibleColumnIds: readonly string[];
  visibleRowCount: number;
}>;

/** Structured payload carrying `diagnostics`, `projection` for the edge-safe engine. */
export type PortalViewAsSimulation = Readonly<{
  diagnostics: PortalViewAsDiagnostics;
  projection: PortalProjectionResult;
}>;

export const MAX_PORTAL_RULES = 64;

export const MAX_PORTAL_COLUMNS = 256;

export const MAX_PORTAL_INTAKE_FIELDS = 128;

export const MAX_PORTAL_APPROVAL_ACTIONS = 32;

export const DEFAULT_MAX_PORTAL_ROWS = 5000;

export const DEFAULT_RULE_STEP_LIMIT = 256;

const IDENTIFIER_SAFE_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export const PORTAL_KINDS = new Set<string>([
  'approval-dashboard',
  'intake-form',
  'record-portal',
]);

export const PERMISSION_FLAGS = new Set<string>(['C', 'D', 'R', 'S', 'U']);

export const RULE_SCOPES = new Set<string>(['columns', 'structure', 'table']);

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

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

function unwrapMemberChain(node: FormulaAstNode): string[] | null {
  if (node.kind === 'identifier') return [node.name];
  if (node.kind === 'member') {
    const parent = unwrapMemberChain(node.object);
    if (!parent) return null;
    return [...parent, node.property];
  }
  return null;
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
