// Zero-external-dependency Role-Scoped Database Portal, Row Owner, Grist-style R/U/C/D/S
// cell-condition ACL, Conditional Intake Form, and "View As" engine.
// Imports only ./records-engine and compiles cleanly under strict ES2023+DOM ("types": []).

import {
  type DecimalValue,
  type FormulaAstNode,
  type FormulaLimits,
  type FormulaScalar,
  type RecordFieldValue,
  type RelationalColumnDef,
  type RelationalEvaluateOptions,
  type RelationalNamedRange,
  type RelationalRow,
  type RelationalScalarColumnDef,
  type RelationalTableInput,
  type RelationalTableSchema,
  type RelationalWorkspaceInput,
  evaluateFormulaAst,
  evaluateRelationalWorkspace,
  extractRelationalDependencies,
  formatFormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  isValidRelationalWorkspaceInput,
  normalizeCanonicalScalar,
  parseFormula,
  resolveBacklinkColumnId,
} from './records-engine';

export type PortalKind = 'approval-dashboard' | 'intake-form' | 'record-portal';

export type PortalPermissionFlag = 'C' | 'D' | 'R' | 'S' | 'U';

export type PortalRuleScope = 'columns' | 'structure' | 'table';

export type PortalRowOwnerMatchKey = 'email' | 'id';

export type PortalConditionRoot = 'form' | 'newRec' | 'rec' | 'user';

export type PortalActor = Readonly<{
  attributes?: Readonly<Record<string, FormulaScalar>>;
  email?: string;
  id: string;
  isOwner?: boolean;
  role: string;
  roles?: readonly string[];
  tenantId?: string;
}>;

export type PortalAccessRule = Readonly<{
  columns?: readonly string[];
  condition?: string;
  id: string;
  memo?: string;
  permissions: Readonly<Partial<Record<PortalPermissionFlag, boolean>>>;
  scope: PortalRuleScope;
  tableId?: string;
}>;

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

export type PortalApprovalActionSpec = Readonly<{
  id: string;
  label: string;
  setCells: Readonly<Record<string, FormulaScalar>>;
  variant?: 'default' | 'destructive' | 'outline';
  visibleWhen?: string;
}>;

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

export type PortalConditionValidateOptions = Readonly<{
  intakeColumnIds?: ReadonlySet<string>;
  limits?: FormulaLimits;
  scalarColumnIds?: ReadonlySet<string>;
}>;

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

export type PortalWorkspaceValidation =
  | Readonly<{
      conditionReadColumns: readonly string[];
      ok: true;
    }>
  | Readonly<{
      errors: readonly string[];
      ok: false;
    }>;

export type PortalProjectedColumn = Readonly<{
  id: string;
  kind: RelationalColumnDef['kind'];
  name: string;
}>;

export type PortalProjectedRow = Readonly<{
  availableActionIds: readonly string[];
  canDelete: boolean;
  canUpdate: boolean;
  cells: Readonly<Record<string, FormulaScalar>>;
  computedCells: Readonly<Record<string, FormulaScalar>>;
  editableColumns: readonly string[];
  id: string;
}>;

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

export type PortalIntakeEvaluation = Readonly<{
  effectiveValues: Readonly<Record<string, FormulaScalar>>;
  fieldErrors: Readonly<Record<string, string>>;
  fields: readonly PortalIntakeFieldState[];
  hiddenSubmittedColumns: readonly string[];
  lockedTamperedColumns: readonly string[];
  ok: boolean;
  unknownSubmittedColumns: readonly string[];
}>;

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

export type PortalProjectOptions = Readonly<{
  canReadTableField?: (tableId: string, columnId: string) => boolean;
  canReadTableRow?: (tableId: string, row: RelationalRow) => boolean;
  canWriteTableField?: (tableId: string, columnId: string) => boolean;
  limits?: FormulaLimits;
  maxRows?: number;
  relationalLimits?: RelationalEvaluateOptions;
  ruleStepLimit?: number;
}>;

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

export type PortalViewAsSimulation = Readonly<{
  diagnostics: PortalViewAsDiagnostics;
  projection: PortalProjectionResult;
}>;

const MAX_PORTAL_RULES = 64;
const MAX_PORTAL_COLUMNS = 256;
const MAX_PORTAL_INTAKE_FIELDS = 128;
const MAX_PORTAL_APPROVAL_ACTIONS = 32;
const DEFAULT_MAX_PORTAL_ROWS = 5000;
const DEFAULT_RULE_STEP_LIMIT = 256;
const IDENTIFIER_SAFE_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PORTAL_KINDS = new Set<string>([
  'approval-dashboard',
  'intake-form',
  'record-portal',
]);
const PERMISSION_FLAGS = new Set<string>(['C', 'D', 'R', 'S', 'U']);
const RULE_SCOPES = new Set<string>(['columns', 'structure', 'table']);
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScalarColumn(
  col: RelationalColumnDef
): col is RelationalScalarColumnDef {
  return (
    col.kind !== 'formula' &&
    col.kind !== 'lookup' &&
    col.kind !== 'relation' &&
    col.kind !== 'rollup'
  );
}

function isSafeNonEmptyId(value: unknown): value is string {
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

function isSafeScalarValue(value: unknown): value is FormulaScalar {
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

function normalizeCellScalar(value: unknown): FormulaScalar {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCanonicalScalar(item));
  }
  return normalizeCanonicalScalar(value);
}

function toStoredRecordValue(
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

function allowedRootsForRule(rule: PortalAccessRule): PortalConditionRoot[] {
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

export function isValidPortalDefinition(
  value: unknown,
  limits?: FormulaLimits
): value is PortalDefinition {
  if (!isPlainRecord(value)) return false;
  if (!isSafeNonEmptyId(value.id)) return false;
  if (typeof value.name !== 'string' || !value.name.trim()) return false;
  if (!isSafeNonEmptyId(value.tableId)) return false;
  if (typeof value.kind !== 'string' || !PORTAL_KINDS.has(value.kind)) {
    return false;
  }
  if (
    value.description !== undefined &&
    typeof value.description !== 'string'
  ) {
    return false;
  }
  if (
    value.schemaLocked !== undefined &&
    typeof value.schemaLocked !== 'boolean'
  ) {
    return false;
  }
  if (
    value.rowOwnerMatchKey !== undefined &&
    value.rowOwnerMatchKey !== 'email' &&
    value.rowOwnerMatchKey !== 'id'
  ) {
    return false;
  }
  if (
    value.createdByColumn !== undefined &&
    !isSafeNonEmptyId(value.createdByColumn)
  ) {
    return false;
  }

  const checkIdArray = (raw: unknown, max: number): boolean => {
    if (raw === undefined) return true;
    if (!Array.isArray(raw) || raw.length > max) return false;
    return raw.every((item) => isSafeNonEmptyId(item));
  };

  if (
    !checkIdArray(value.rowOwnerColumns, 16) ||
    !checkIdArray(value.rowOwnerBypassRoles, 32) ||
    !checkIdArray(value.visibleColumns, MAX_PORTAL_COLUMNS) ||
    !checkIdArray(value.editableColumns, MAX_PORTAL_COLUMNS) ||
    !checkIdArray(value.actionOnlyColumns, MAX_PORTAL_COLUMNS)
  ) {
    return false;
  }

  if (value.defaultFilter !== undefined) {
    if (typeof value.defaultFilter !== 'string') return false;
    const check = validatePortalConditionAst(
      value.defaultFilter,
      ['user', 'rec'],
      { limits }
    );
    if (!check.ok) return false;
  }

  if (!Array.isArray(value.rules) || value.rules.length > MAX_PORTAL_RULES) {
    return false;
  }
  const seenRuleIds = new Set<string>();
  for (const ruleUnknown of value.rules) {
    if (!isPlainRecord(ruleUnknown)) return false;
    if (!isSafeNonEmptyId(ruleUnknown.id) || seenRuleIds.has(ruleUnknown.id)) {
      return false;
    }
    seenRuleIds.add(ruleUnknown.id);
    if (
      typeof ruleUnknown.scope !== 'string' ||
      !RULE_SCOPES.has(ruleUnknown.scope)
    ) {
      return false;
    }
    if (
      ruleUnknown.tableId !== undefined &&
      !isSafeNonEmptyId(ruleUnknown.tableId)
    ) {
      return false;
    }
    if (
      ruleUnknown.memo !== undefined &&
      typeof ruleUnknown.memo !== 'string'
    ) {
      return false;
    }
    if (ruleUnknown.scope === 'columns') {
      if (
        !Array.isArray(ruleUnknown.columns) ||
        ruleUnknown.columns.length === 0 ||
        ruleUnknown.columns.length > MAX_PORTAL_COLUMNS ||
        !ruleUnknown.columns.every((c) => isSafeNonEmptyId(c))
      ) {
        return false;
      }
    } else if (ruleUnknown.columns !== undefined) {
      return false;
    }
    if (!isPlainRecord(ruleUnknown.permissions)) return false;
    let flagCount = 0;
    for (const [flagKey, flagVal] of Object.entries(ruleUnknown.permissions)) {
      if (!PERMISSION_FLAGS.has(flagKey) || typeof flagVal !== 'boolean') {
        return false;
      }
      if (ruleUnknown.scope === 'structure' && flagKey !== 'S') return false;
      if (ruleUnknown.scope !== 'structure' && flagKey === 'S') return false;
      if (
        ruleUnknown.scope === 'columns' &&
        flagKey !== 'R' &&
        flagKey !== 'U' &&
        flagKey !== 'C'
      ) {
        return false;
      }
      flagCount += 1;
    }
    if (flagCount === 0) return false;
    if (ruleUnknown.condition !== undefined) {
      if (typeof ruleUnknown.condition !== 'string') return false;
      const allowed = allowedRootsForRule(
        ruleUnknown as unknown as PortalAccessRule
      );
      const check = validatePortalConditionAst(ruleUnknown.condition, allowed, {
        limits,
      });
      if (!check.ok) return false;
    }
  }

  if (value.approvalActions !== undefined) {
    if (
      !Array.isArray(value.approvalActions) ||
      value.approvalActions.length > MAX_PORTAL_APPROVAL_ACTIONS
    ) {
      return false;
    }
    const seenActionIds = new Set<string>();
    for (const actionUnknown of value.approvalActions) {
      if (!isPlainRecord(actionUnknown)) return false;
      if (
        !isSafeNonEmptyId(actionUnknown.id) ||
        seenActionIds.has(actionUnknown.id)
      ) {
        return false;
      }
      seenActionIds.add(actionUnknown.id);
      if (
        typeof actionUnknown.label !== 'string' ||
        !actionUnknown.label.trim()
      ) {
        return false;
      }
      if (
        actionUnknown.variant !== undefined &&
        actionUnknown.variant !== 'default' &&
        actionUnknown.variant !== 'destructive' &&
        actionUnknown.variant !== 'outline'
      ) {
        return false;
      }
      if (!isPlainRecord(actionUnknown.setCells)) return false;
      const cellEntries = Object.entries(actionUnknown.setCells);
      if (cellEntries.length === 0) return false;
      for (const [colId, val] of cellEntries) {
        if (!isSafeNonEmptyId(colId) || !isSafeScalarValue(val)) return false;
      }
      if (actionUnknown.visibleWhen !== undefined) {
        if (typeof actionUnknown.visibleWhen !== 'string') return false;
        const check = validatePortalConditionAst(
          actionUnknown.visibleWhen,
          ['user', 'rec'],
          { limits }
        );
        if (!check.ok) return false;
      }
    }
  }

  if (value.intake !== undefined) {
    if (!isPlainRecord(value.intake)) return false;
    if (
      !Array.isArray(value.intake.fields) ||
      value.intake.fields.length === 0 ||
      value.intake.fields.length > MAX_PORTAL_INTAKE_FIELDS
    ) {
      return false;
    }
    const seenCols = new Set<string>();
    for (const fieldUnknown of value.intake.fields) {
      if (!isPlainRecord(fieldUnknown)) return false;
      if (
        !isSafeNonEmptyId(fieldUnknown.columnId) ||
        seenCols.has(fieldUnknown.columnId)
      ) {
        return false;
      }
      seenCols.add(fieldUnknown.columnId);
      if (
        fieldUnknown.label !== undefined &&
        typeof fieldUnknown.label !== 'string'
      ) {
        return false;
      }
      if (
        fieldUnknown.helperText !== undefined &&
        typeof fieldUnknown.helperText !== 'string'
      ) {
        return false;
      }
      if (
        fieldUnknown.placeholder !== undefined &&
        typeof fieldUnknown.placeholder !== 'string'
      ) {
        return false;
      }
      if (
        fieldUnknown.required !== undefined &&
        typeof fieldUnknown.required !== 'boolean'
      ) {
        return false;
      }
      if (
        fieldUnknown.locked !== undefined &&
        typeof fieldUnknown.locked !== 'boolean'
      ) {
        return false;
      }
      if (
        fieldUnknown.defaultValue !== undefined &&
        !isSafeScalarValue(fieldUnknown.defaultValue)
      ) {
        return false;
      }
      if (
        fieldUnknown.options !== undefined &&
        (!Array.isArray(fieldUnknown.options) ||
          !fieldUnknown.options.every((o) => typeof o === 'string'))
      ) {
        return false;
      }
      if (fieldUnknown.visibleWhen !== undefined) {
        if (typeof fieldUnknown.visibleWhen !== 'string') return false;
        const check = validatePortalConditionAst(
          fieldUnknown.visibleWhen,
          ['user', 'form'],
          { limits }
        );
        if (!check.ok) return false;
      }
      if (fieldUnknown.requiredWhen !== undefined) {
        if (typeof fieldUnknown.requiredWhen !== 'string') return false;
        const check = validatePortalConditionAst(
          fieldUnknown.requiredWhen,
          ['user', 'form'],
          { limits }
        );
        if (!check.ok) return false;
      }
    }
  }

  return true;
}

export function validatePortalForWorkspace(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  limits?: FormulaLimits
): PortalWorkspaceValidation {
  const errors: string[] = [];
  if (!isValidRelationalWorkspaceInput(workspace)) {
    return { errors: ['Invalid relational workspace input'], ok: false };
  }
  if (!isValidPortalDefinition(portal, limits)) {
    return { errors: ['Invalid portal definition'], ok: false };
  }

  const targetTable = workspace.tables.find(
    (t) => t.schema.id === portal.tableId
  );
  if (!targetTable) {
    return {
      errors: [`Target table '${portal.tableId}' not found in workspace`],
      ok: false,
    };
  }

  const allColumnMap = new Map<string, RelationalColumnDef>();
  const scalarColumnIds = new Set<string>();
  for (const col of targetTable.schema.columns) {
    allColumnMap.set(col.id, col);
    if (isScalarColumn(col)) {
      scalarColumnIds.add(col.id);
    }
  }

  for (const colId of portal.rowOwnerColumns ?? []) {
    if (!scalarColumnIds.has(colId)) {
      errors.push(`Row owner column '${colId}' must be a stored scalar column`);
    }
  }
  if (portal.createdByColumn && !scalarColumnIds.has(portal.createdByColumn)) {
    errors.push(
      `createdByColumn '${portal.createdByColumn}' must be a stored scalar column`
    );
  }
  for (const colId of portal.visibleColumns ?? []) {
    if (!allColumnMap.has(colId)) {
      errors.push(
        `visibleColumns entry '${colId}' does not exist on target table`
      );
    }
  }
  for (const colId of portal.editableColumns ?? []) {
    if (!scalarColumnIds.has(colId)) {
      errors.push(
        `editableColumns entry '${colId}' must be a stored scalar column`
      );
    }
  }
  for (const colId of portal.actionOnlyColumns ?? []) {
    if (!scalarColumnIds.has(colId)) {
      errors.push(
        `actionOnlyColumns entry '${colId}' must be a stored scalar column`
      );
    }
  }

  const visibleSet = portal.visibleColumns
    ? new Set(portal.visibleColumns)
    : null;
  const conditionReadColumns = new Set<string>();

  if (portal.defaultFilter) {
    const check = validatePortalConditionAst(
      portal.defaultFilter,
      ['user', 'rec'],
      { limits, scalarColumnIds }
    );
    if (!check.ok) {
      errors.push(`defaultFilter: ${check.error}`);
    } else {
      for (const colId of check.referencedRowColumns) {
        if (visibleSet && !visibleSet.has(colId)) {
          errors.push(
            `defaultFilter references column '${colId}' excluded by visibleColumns`
          );
        }
      }
    }
  }

  const tableById = new Map(workspace.tables.map((t) => [t.schema.id, t]));

  for (const rule of portal.rules) {
    if (rule.tableId && rule.tableId !== portal.tableId) {
      const other = tableById.get(rule.tableId);
      if (!other) {
        errors.push(
          `Rule '${rule.id}' references unknown table '${rule.tableId}'`
        );
        continue;
      }
      const otherScalars = new Set(
        other.schema.columns.filter(isScalarColumn).map((c) => c.id)
      );
      if (rule.condition) {
        const check = validatePortalConditionAst(
          rule.condition,
          allowedRootsForRule(rule),
          { limits, scalarColumnIds: otherScalars }
        );
        if (!check.ok) errors.push(`Rule '${rule.id}': ${check.error}`);
      }
      continue;
    }

    if (rule.scope === 'columns') {
      for (const colId of rule.columns ?? []) {
        if (!allColumnMap.has(colId)) {
          errors.push(`Rule '${rule.id}' references unknown column '${colId}'`);
        }
      }
    }
    if (rule.condition) {
      const check = validatePortalConditionAst(
        rule.condition,
        allowedRootsForRule(rule),
        { limits, scalarColumnIds }
      );
      if (!check.ok) {
        errors.push(`Rule '${rule.id}': ${check.error}`);
      } else {
        for (const colId of check.referencedRowColumns) {
          conditionReadColumns.add(colId);
        }
      }
    }
  }

  for (const action of portal.approvalActions ?? []) {
    for (const colId of Object.keys(action.setCells)) {
      if (!scalarColumnIds.has(colId)) {
        errors.push(
          `Approval action '${action.id}' sets non-scalar or unknown column '${colId}'`
        );
      }
    }
    if (action.visibleWhen) {
      const check = validatePortalConditionAst(
        action.visibleWhen,
        ['user', 'rec'],
        { limits, scalarColumnIds }
      );
      if (!check.ok) {
        errors.push(`Approval action '${action.id}': ${check.error}`);
      } else {
        for (const colId of check.referencedRowColumns) {
          if (visibleSet && !visibleSet.has(colId)) {
            errors.push(
              `Approval action '${action.id}' visibleWhen references hidden column '${colId}'`
            );
          }
        }
      }
    }
  }

  if (portal.kind === 'intake-form' && !portal.intake?.fields?.length) {
    errors.push('intake-form portals require at least one intake field');
  }

  if (portal.intake) {
    const intakeCols = new Set(portal.intake.fields.map((f) => f.columnId));
    const deps = new Map<string, Set<string>>();
    for (const field of portal.intake.fields) {
      if (!scalarColumnIds.has(field.columnId)) {
        errors.push(
          `Intake field '${field.columnId}' must be a stored scalar column`
        );
      }
      const fieldDeps = new Set<string>();
      if (field.visibleWhen) {
        const check = validatePortalConditionAst(
          field.visibleWhen,
          ['user', 'form'],
          { intakeColumnIds: intakeCols, limits }
        );
        if (!check.ok) {
          errors.push(
            `Intake field '${field.columnId}' visibleWhen: ${check.error}`
          );
        } else {
          for (const d of check.referencedFormColumns) fieldDeps.add(d);
        }
      }
      if (field.requiredWhen) {
        const check = validatePortalConditionAst(
          field.requiredWhen,
          ['user', 'form'],
          { intakeColumnIds: intakeCols, limits }
        );
        if (!check.ok) {
          errors.push(
            `Intake field '${field.columnId}' requiredWhen: ${check.error}`
          );
        } else {
          for (const d of check.referencedFormColumns) fieldDeps.add(d);
        }
      }
      deps.set(field.columnId, fieldDeps);
    }

    // Cycle check across intake field dependencies
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (colId: string): boolean => {
      if (visiting.has(colId)) return true;
      if (visited.has(colId)) return false;
      visiting.add(colId);
      for (const dep of deps.get(colId) ?? []) {
        if (hasCycle(dep)) return true;
      }
      visiting.delete(colId);
      visited.add(colId);
      return false;
    };
    for (const colId of intakeCols) {
      if (hasCycle(colId)) {
        errors.push(`Cyclic intake condition dependency involving '${colId}'`);
        break;
      }
    }
  }

  if (errors.length > 0) {
    return { errors, ok: false };
  }

  return {
    conditionReadColumns: [...conditionReadColumns].sort(),
    ok: true,
  };
}

export function normalizePortalOwnerIdentity(
  actor: PortalActor,
  matchKey: PortalRowOwnerMatchKey = 'email'
): string | null {
  if (matchKey === 'id') {
    const trimmed = typeof actor.id === 'string' ? actor.id.trim() : '';
    return trimmed ? trimmed : null;
  }
  const email =
    typeof actor.email === 'string' ? actor.email.trim().toLowerCase() : '';
  if (!email || !email.includes('@')) return null;
  return email;
}

function normalizeOwnerCellToken(
  raw: unknown,
  matchKey: PortalRowOwnerMatchKey
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (matchKey === 'email') {
    const lower = trimmed.toLowerCase();
    return lower.includes('@') ? lower : null;
  }
  return trimmed;
}

export function isPortalRowOwnerBypass(
  portal: PortalDefinition,
  actor: PortalActor
): boolean {
  if (actor.isOwner === true) return true;
  const bypass = portal.rowOwnerBypassRoles;
  if (!bypass || bypass.length === 0) return false;
  const bypassSet = new Set(bypass.map((r) => r.trim().toLowerCase()));
  const actorRoles = [actor.role, ...(actor.roles ?? [])];
  return actorRoles.some(
    (r) => typeof r === 'string' && bypassSet.has(r.trim().toLowerCase())
  );
}

export function matchesPortalRowOwner(
  row: RelationalRow,
  portal: PortalDefinition,
  actor: PortalActor
): boolean {
  const ownerCols = portal.rowOwnerColumns;
  if (!ownerCols || ownerCols.length === 0) return true;
  if (isPortalRowOwnerBypass(portal, actor)) return true;
  const matchKey = portal.rowOwnerMatchKey ?? 'email';
  const identity = normalizePortalOwnerIdentity(actor, matchKey);
  if (!identity) return false;

  for (const colId of ownerCols) {
    const cell = row.cells[colId];
    if (typeof cell === 'string') {
      const token = normalizeOwnerCellToken(cell, matchKey);
      if (token !== null && token === identity) return true;
    } else if (Array.isArray(cell)) {
      for (const item of cell) {
        const token = normalizeOwnerCellToken(item, matchKey);
        if (token !== null && token === identity) return true;
      }
    }
  }
  return false;
}

function buildMemberResolver(
  env: Readonly<{
    actor: PortalActor;
    form?: Readonly<Record<string, FormulaScalar>>;
    newRec?: Readonly<Record<string, FormulaScalar>>;
    rec?: Readonly<Record<string, FormulaScalar>>;
    scalarColumns?: ReadonlySet<string>;
  }>
): (path: readonly string[]) => FormulaScalar | undefined {
  const normalizedRoles = [
    ...new Set(
      [env.actor.role, ...(env.actor.roles ?? [])]
        .filter(
          (r): r is string => typeof r === 'string' && r.trim().length > 0
        )
        .map((r) => r.trim())
    ),
  ];

  return (path: readonly string[]): FormulaScalar | undefined => {
    if (path.length < 2) return undefined;
    for (const seg of path) {
      if (isBlockedPropertyKey(seg)) return { error: '#NAME?' };
    }
    const [root, second, third] = path;
    if (root === 'user') {
      if (path.length === 2) {
        switch (second) {
          case 'id': {
            return env.actor.id || null;
          }
          case 'email': {
            return env.actor.email
              ? env.actor.email.trim().toLowerCase()
              : null;
          }
          case 'role': {
            return env.actor.role || null;
          }
          case 'roles': {
            return normalizedRoles;
          }
          case 'isOwner': {
            return env.actor.isOwner === true;
          }
          case 'tenantId': {
            return env.actor.tenantId ?? null;
          }
          default: {
            return undefined;
          }
        }
      }
      if (path.length === 3 && second === 'attributes' && third) {
        if (
          env.actor.attributes &&
          Object.hasOwn(env.actor.attributes, third)
        ) {
          return normalizeCellScalar(env.actor.attributes[third]);
        }
        return { error: '#NAME?' };
      }
      return undefined;
    }

    if (root === 'rec' && path.length === 2 && env.rec) {
      if (env.scalarColumns && !env.scalarColumns.has(second)) {
        return { error: '#NAME?' };
      }
      return Object.hasOwn(env.rec, second) ? env.rec[second] : null;
    }

    if (root === 'newRec' && path.length === 2 && env.newRec) {
      if (env.scalarColumns && !env.scalarColumns.has(second)) {
        return { error: '#NAME?' };
      }
      return Object.hasOwn(env.newRec, second) ? env.newRec[second] : null;
    }

    if (root === 'form' && path.length === 2 && env.form) {
      if (!Object.hasOwn(env.form, second)) {
        return { error: '#NAME?' };
      }
      return env.form[second];
    }

    return undefined;
  };
}

type ConditionEvalOutcome =
  | Readonly<{ ok: true; value: boolean }>
  | Readonly<{ error: string; ok: false }>;

function evaluateConditionBoolean(
  expression: string,
  allowedRoots: readonly PortalConditionRoot[],
  env: Readonly<{
    actor: PortalActor;
    form?: Readonly<Record<string, FormulaScalar>>;
    newRec?: Readonly<Record<string, FormulaScalar>>;
    rec?: Readonly<Record<string, FormulaScalar>>;
    scalarColumns?: ReadonlySet<string>;
  }>,
  limits?: FormulaLimits,
  ruleStepLimit = DEFAULT_RULE_STEP_LIMIT,
  strictNullComparison = true
): ConditionEvalOutcome {
  const checked = validatePortalConditionAst(expression, allowedRoots, {
    limits,
    scalarColumnIds:
      allowedRoots.includes('rec') || allowedRoots.includes('newRec')
        ? env.scalarColumns
        : undefined,
  });
  if (!checked.ok) return { error: checked.error, ok: false };

  const effectiveLimits: FormulaLimits = {
    ...limits,
    maxSteps: Math.min(limits?.maxSteps ?? ruleStepLimit, ruleStepLimit),
  };

  const res = evaluateFormulaAst(
    checked.ast,
    {
      resolveMember: buildMemberResolver(env),
      strictNullComparison,
    },
    effectiveLimits
  );

  if (isFormulaError(res.value)) {
    return { error: res.value.error, ok: false };
  }
  if (typeof res.value !== 'boolean') {
    return {
      error: 'Condition must evaluate strictly to a boolean',
      ok: false,
    };
  }
  return { ok: true, value: res.value };
}

function rowToScalarRecord(
  row: RelationalRow,
  schema: RelationalTableSchema
): Record<string, FormulaScalar> {
  const out: Record<string, FormulaScalar> = Object.create(null);
  for (const col of schema.columns) {
    if (!isScalarColumn(col)) continue;
    out[col.id] = Object.hasOwn(row.cells, col.id)
      ? normalizeCellScalar(row.cells[col.id])
      : null;
  }
  return out;
}

function evaluateTableFlag(
  portal: PortalDefinition,
  tableId: string,
  flag: PortalPermissionFlag,
  allowedRoots: readonly PortalConditionRoot[],
  env: Readonly<{
    actor: PortalActor;
    newRec?: Readonly<Record<string, FormulaScalar>>;
    rec?: Readonly<Record<string, FormulaScalar>>;
    scalarColumns?: ReadonlySet<string>;
  }>,
  limits?: FormulaLimits,
  ruleStepLimit = DEFAULT_RULE_STEP_LIMIT
): boolean {
  const scope: PortalRuleScope = flag === 'S' ? 'structure' : 'table';
  const rules = portal.rules.filter(
    (r) =>
      r.scope === scope &&
      (r.tableId ?? portal.tableId) === tableId &&
      typeof r.permissions[flag] === 'boolean'
  );

  for (const rule of rules) {
    if (!rule.condition) {
      return rule.permissions[flag] === true;
    }
    const outcome = evaluateConditionBoolean(
      rule.condition,
      allowedRoots,
      env,
      limits,
      ruleStepLimit
    );
    // Error-aborts-scope: any condition error immediately denies the flag
    // without falling through to a later broad allow rule.
    if (!outcome.ok) return false;
    if (outcome.value) {
      return rule.permissions[flag] === true;
    }
  }
  return false;
}

function evaluateColumnFlag(
  portal: PortalDefinition,
  tableId: string,
  columnId: string,
  flag: 'C' | 'R' | 'U',
  tableAllowed: boolean,
  allowedRoots: readonly PortalConditionRoot[],
  env: Readonly<{
    actor: PortalActor;
    newRec?: Readonly<Record<string, FormulaScalar>>;
    rec?: Readonly<Record<string, FormulaScalar>>;
    scalarColumns?: ReadonlySet<string>;
  }>,
  limits?: FormulaLimits,
  ruleStepLimit = DEFAULT_RULE_STEP_LIMIT
): boolean {
  if (!tableAllowed) return false;

  const targeted = portal.rules.filter(
    (r) =>
      r.scope === 'columns' &&
      (r.tableId ?? portal.tableId) === tableId &&
      r.columns?.includes(columnId) &&
      typeof r.permissions[flag] === 'boolean'
  );
  if (targeted.length === 0) return tableAllowed;

  let hasTargetedAllow = false;
  for (const rule of targeted) {
    if (rule.permissions[flag] === true) hasTargetedAllow = true;
    if (!rule.condition) {
      return rule.permissions[flag] === true;
    }
    const outcome = evaluateConditionBoolean(
      rule.condition,
      allowedRoots,
      env,
      limits,
      ruleStepLimit
    );
    if (!outcome.ok) return false;
    if (outcome.value) {
      return rule.permissions[flag] === true;
    }
  }

  // If any targeted column rule was an allowlist grant and none matched, fail closed.
  return hasTargetedAllow ? false : tableAllowed;
}

export function evaluateIntakeFormState(
  portal: PortalDefinition,
  actor: PortalActor,
  draftValues: Readonly<Record<string, unknown>>,
  limits?: FormulaLimits
): PortalIntakeEvaluation {
  const specs = portal.intake?.fields ?? [];
  const specByCol = new Map<string, PortalIntakeFieldSpec>();
  for (const f of specs) specByCol.set(f.columnId, f);

  const effectiveValues: Record<string, FormulaScalar> = Object.create(null);
  const fieldErrors: Record<string, string> = Object.create(null);
  const hiddenSubmittedColumns: string[] = [];
  const lockedTamperedColumns: string[] = [];
  const unknownSubmittedColumns: string[] = [];

  const ownerSet = new Set(portal.rowOwnerColumns);

  for (const key of Object.keys(draftValues)) {
    if (isBlockedPropertyKey(key)) {
      unknownSubmittedColumns.push(key);
      continue;
    }
    if (!specByCol.has(key) && !ownerSet.has(key)) {
      unknownSubmittedColumns.push(key);
    }
  }

  // Initialize all declared form keys to null first so form.<col> resolves cleanly.
  for (const spec of specs) {
    effectiveValues[spec.columnId] = null;
  }

  // Pass 1: materialize locked defaults first so downstream visibleWhen sees them.
  // Locked-field tamper is checked only for visible fields in Pass 2 so hidden locked
  // fields never leak their defaults via a different refusal code.
  for (const spec of specs) {
    if (!spec.locked) continue;
    effectiveValues[spec.columnId] = normalizeCellScalar(
      spec.defaultValue ?? null
    );
  }

  // Build topological evaluation order from visibleWhen/requiredWhen dependencies.
  const depMap = new Map<string, string[]>();
  const intakeColSet = new Set(specs.map((s) => s.columnId));
  for (const spec of specs) {
    const deps = new Set<string>();
    for (const expr of [spec.visibleWhen, spec.requiredWhen]) {
      if (!expr) continue;
      const checked = validatePortalConditionAst(expr, ['user', 'form'], {
        intakeColumnIds: intakeColSet,
        limits,
      });
      if (checked.ok) {
        for (const d of checked.referencedFormColumns) deps.add(d);
      }
    }
    depMap.set(spec.columnId, [...deps]);
  }

  const ordered: PortalIntakeFieldSpec[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (colId: string) => {
    if (visited.has(colId) || visiting.has(colId)) return;
    visiting.add(colId);
    for (const dep of depMap.get(colId) ?? []) {
      visit(dep);
    }
    visiting.delete(colId);
    visited.add(colId);
    const spec = specByCol.get(colId);
    if (spec) ordered.push(spec);
  };
  for (const spec of specs) visit(spec.columnId);

  const stateByCol = new Map<string, PortalIntakeFieldState>();

  for (const spec of ordered) {
    let visible = true;
    if (spec.visibleWhen) {
      const visOut = evaluateConditionBoolean(
        spec.visibleWhen,
        ['user', 'form'],
        { actor, form: effectiveValues },
        limits
      );
      visible = visOut.ok ? visOut.value : false;
    }

    const hasDraft = Object.hasOwn(draftValues, spec.columnId);
    const rawDraft = hasDraft ? draftValues[spec.columnId] : undefined;

    if (!visible) {
      if (hasDraft) {
        hiddenSubmittedColumns.push(spec.columnId);
      }
      effectiveValues[spec.columnId] = null;
      stateByCol.set(spec.columnId, {
        columnId: spec.columnId,
        helperText: spec.helperText,
        label: spec.label ?? spec.columnId,
        locked: spec.locked === true,
        options: spec.options,
        placeholder: spec.placeholder,
        required: false,
        value: null,
        visible: false,
      });
      continue;
    }

    let val: FormulaScalar;
    if (spec.locked) {
      const expected = normalizeCellScalar(spec.defaultValue ?? null);
      if (hasDraft) {
        if (!isSafeScalarValue(rawDraft)) {
          lockedTamperedColumns.push(spec.columnId);
          fieldErrors[spec.columnId] = 'Field is locked';
        } else {
          const provided = normalizeCellScalar(rawDraft);
          if (formatFormulaScalar(provided) !== formatFormulaScalar(expected)) {
            lockedTamperedColumns.push(spec.columnId);
            fieldErrors[spec.columnId] = 'Field is locked';
          }
        }
      }
      val = expected;
    } else if (hasDraft && rawDraft !== undefined) {
      if (!isSafeScalarValue(rawDraft)) {
        fieldErrors[spec.columnId] = 'Invalid scalar value';
        val = null;
      } else {
        val = normalizeCellScalar(rawDraft);
      }
    } else if (spec.defaultValue !== undefined) {
      val = normalizeCellScalar(spec.defaultValue);
    } else {
      val = null;
    }
    effectiveValues[spec.columnId] = val;

    let required = spec.required === true;
    if (!required && spec.requiredWhen) {
      // Evaluate requiredWhen with spreadsheet null coercion (null -> 0 / "" mismatch) so blank
      // triggers do not short-circuit || branches, while failing closed on ALL formula errors
      // (including #VALUE! from string-vs-number type mismatches or invalid function arguments).
      const reqOut = evaluateConditionBoolean(
        spec.requiredWhen,
        ['user', 'form'],
        { actor, form: effectiveValues },
        limits,
        DEFAULT_RULE_STEP_LIMIT,
        false
      );
      required = reqOut.ok ? reqOut.value : true;
    }

    const isEmpty =
      val === null || val === '' || (Array.isArray(val) && val.length === 0);

    if (required && isEmpty && !fieldErrors[spec.columnId]) {
      fieldErrors[spec.columnId] = `${spec.label ?? spec.columnId} is required`;
    } else if (
      !isEmpty &&
      spec.options &&
      spec.options.length > 0 &&
      !spec.options.includes(formatFormulaScalar(val)) &&
      !fieldErrors[spec.columnId]
    ) {
      fieldErrors[spec.columnId] =
        `Value must be one of: ${spec.options.join(', ')}`;
    }

    stateByCol.set(spec.columnId, {
      columnId: spec.columnId,
      ...(fieldErrors[spec.columnId]
        ? { error: fieldErrors[spec.columnId] }
        : {}),
      helperText: spec.helperText,
      label: spec.label ?? spec.columnId,
      locked: spec.locked === true,
      options: spec.options,
      placeholder: spec.placeholder,
      required,
      value: val,
      visible: true,
    });
  }

  // Return fields in original declaration order for stable UI layout.
  const fields = specs
    .map((s) => stateByCol.get(s.columnId))
    .filter((item): item is PortalIntakeFieldState => item !== undefined);

  const ok =
    Object.keys(fieldErrors).length === 0 &&
    hiddenSubmittedColumns.length === 0 &&
    lockedTamperedColumns.length === 0 &&
    unknownSubmittedColumns.length === 0;

  return {
    effectiveValues,
    fieldErrors,
    fields,
    hiddenSubmittedColumns,
    lockedTamperedColumns,
    ok,
    unknownSubmittedColumns,
  };
}

function hasConditionalColumnRule(
  portal: PortalDefinition,
  tableId: string,
  columnId: string,
  flag: 'R',
  limits?: FormulaLimits
): boolean {
  return portal.rules.some((r) => {
    if (
      r.scope !== 'columns' ||
      (r.tableId ?? portal.tableId) !== tableId ||
      !r.columns?.includes(columnId) ||
      typeof r.permissions[flag] !== 'boolean' ||
      typeof r.condition !== 'string'
    ) {
      return false;
    }
    const parsed = validatePortalConditionAst(r.condition, ['user', 'rec'], {
      limits,
    });
    return parsed.ok && parsed.referencedRowColumns.length > 0;
  });
}

const AGGREGATE_FORMULA_RE =
  /\b(?:SUM|AVG|MEAN|MIN|MAX|COUNT|UNIQUE|SUMIF|COUNTIF|XLOOKUP|MATCH|INDEX)\s*\(/i;

function canActorModifySchema(
  portal: PortalDefinition,
  actor: PortalActor,
  limits?: FormulaLimits,
  ruleStepLimit = DEFAULT_RULE_STEP_LIMIT
): boolean {
  if (portal.schemaLocked === false) return true;
  if (actor.isOwner === true) {
    // Even owners obey explicit structure deny rules if present; otherwise allowed.
    const hasStructRule = portal.rules.some((r) => r.scope === 'structure');
    if (!hasStructRule) return true;
  }
  return evaluateTableFlag(
    portal,
    portal.tableId,
    'S',
    ['user'],
    { actor },
    limits,
    ruleStepLimit
  );
}

function computeTableCanCreate(
  portal: PortalDefinition,
  actor: PortalActor,
  scalarColumns: ReadonlySet<string>,
  limits?: FormulaLimits,
  ruleStepLimit = DEFAULT_RULE_STEP_LIMIT
): boolean {
  const tableRules = portal.rules.filter(
    (r) =>
      r.scope === 'table' &&
      (r.tableId ?? portal.tableId) === portal.tableId &&
      typeof r.permissions.C === 'boolean'
  );
  if (tableRules.length === 0) return false;
  // For UI capability flag, check whether any C=true rule could match this actor
  // (evaluating user-only rules directly, and allowing newRec-dependent C=true rules
  // to show the form while exact newRec validation runs on submit).
  for (const rule of tableRules) {
    if (!rule.condition) return rule.permissions.C === true;
    const parsed = validatePortalConditionAst(
      rule.condition,
      ['user', 'newRec'],
      { limits, scalarColumnIds: scalarColumns }
    );
    if (!parsed.ok) return false;
    if (parsed.referencedRowColumns.length > 0) {
      if (rule.permissions.C === true) return true;
      continue;
    }
    const out = evaluateConditionBoolean(
      rule.condition,
      ['user', 'newRec'],
      { actor, newRec: Object.create(null), scalarColumns },
      limits,
      ruleStepLimit
    );
    if (!out.ok) return false;
    if (out.value) return rule.permissions.C === true;
  }
  return false;
}

interface InternalProjectionContext {
  conditionReadColumns: readonly string[];
  hiddenColumnIds: readonly string[];
  hiddenRowCount: number;
  projection: PortalProjectionResult;
  totalSourceRows: number;
  visibleColumnIds: readonly string[];
}

function projectPortalInternal(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options?: PortalProjectOptions
): InternalProjectionContext {
  const validation = validatePortalForWorkspace(
    workspace,
    portal,
    options?.limits
  );
  const emptyProjection = (
    invalidPortal?: boolean,
    budgetExceeded?: boolean
  ): InternalProjectionContext => ({
    conditionReadColumns: [],
    hiddenColumnIds: [],
    hiddenRowCount: 0,
    projection: {
      approvalActions: [],
      ...(budgetExceeded ? { budgetExceeded: true } : {}),
      columns: [],
      description: portal.description,
      ...(invalidPortal ? { invalidPortal: true } : {}),
      kind: portal.kind,
      name: portal.name,
      permissions: { canCreate: false, canModifySchema: false },
      portalId: portal.id,
      rows: [],
      schemaLocked: portal.schemaLocked !== false,
      tableId: portal.tableId,
    },
    totalSourceRows: 0,
    visibleColumnIds: [],
  });

  if (!validation.ok) {
    return emptyProjection(true, false);
  }

  const maxRows = options?.maxRows ?? DEFAULT_MAX_PORTAL_ROWS;
  const totalWorkspaceRows = workspace.tables.reduce(
    (sum, t) => sum + t.rows.length,
    0
  );
  if (totalWorkspaceRows > maxRows) {
    return emptyProjection(false, true);
  }

  const ruleStepLimit = options?.ruleStepLimit ?? DEFAULT_RULE_STEP_LIMIT;
  const targetTable = workspace.tables.find(
    (t) => t.schema.id === portal.tableId
  );
  if (!targetTable) {
    return emptyProjection(true, false);
  }
  const targetScalarIds = new Set(
    targetTable.schema.columns.filter(isScalarColumn).map((c) => c.id)
  );
  const visibleAllowlist = portal.visibleColumns
    ? new Set(portal.visibleColumns)
    : null;
  const editableAllowlist = portal.editableColumns
    ? new Set(portal.editableColumns)
    : null;
  const actionOnlySet = new Set(portal.actionOnlyColumns);
  const ownerColsSet = new Set(portal.rowOwnerColumns);
  const rowOwnerBypass = isPortalRowOwnerBypass(portal, actor);

  // Step 1: Partition readable rows per table (isolated per-row rule budgets).
  // Non-target tables default to 0 rows / 0 columns unless explicitly granted by options.canReadTableRow.
  const survivingRowsByTable = new Map<string, RelationalRow[]>();
  const survivingRowIdsByTable = new Map<string, Set<string>>();

  for (const table of workspace.tables) {
    const isTarget = table.schema.id === portal.tableId;
    const kept: RelationalRow[] = [];
    const keptIds = new Set<string>();
    const tableScalars = new Set(
      table.schema.columns.filter(isScalarColumn).map((c) => c.id)
    );

    for (const row of table.rows) {
      if (
        options?.canReadTableRow &&
        !options.canReadTableRow(table.schema.id, row)
      ) {
        continue;
      }
      if (!isTarget) {
        if (!options?.canReadTableRow) {
          // Cross-table fail-closed default when no explicit read grant is supplied.
          continue;
        }
        const hasCrossTableRowRules = portal.rules.some(
          (r) =>
            r.scope === 'table' &&
            r.tableId === table.schema.id &&
            typeof r.permissions.R === 'boolean'
        );
        if (hasCrossTableRowRules) {
          const rec = rowToScalarRecord(row, table.schema);
          const canReadOther = evaluateTableFlag(
            portal,
            table.schema.id,
            'R',
            ['user', 'rec'],
            { actor, rec, scalarColumns: tableScalars },
            options?.limits,
            ruleStepLimit
          );
          if (!canReadOther) continue;
        }
        kept.push(row);
        keptIds.add(row.id);
        continue;
      }
      if (!matchesPortalRowOwner(row, portal, actor)) {
        continue;
      }
      const rec = rowToScalarRecord(row, table.schema);
      const canRead = evaluateTableFlag(
        portal,
        table.schema.id,
        'R',
        ['user', 'rec'],
        { actor, rec, scalarColumns: tableScalars },
        options?.limits,
        ruleStepLimit
      );
      if (canRead) {
        kept.push(row);
        keptIds.add(row.id);
      }
    }
    survivingRowsByTable.set(table.schema.id, kept);
    survivingRowIdsByTable.set(table.schema.id, keptIds);
  }

  // Step 2: Determine column-level readability (unconditional + per-row conditional).
  const targetSurvivingRows = survivingRowsByTable.get(portal.tableId) ?? [];
  const perRowDeniedScalarCols = new Map<string, Set<string>>();
  const conditionallyDeniedColumns = new Set<string>();
  const readableColsByTable = new Map<string, Set<string>>();

  for (const table of workspace.tables) {
    const isTarget = table.schema.id === portal.tableId;
    const readableCols = new Set<string>();
    const tableScalars = new Set(
      table.schema.columns.filter(isScalarColumn).map((c) => c.id)
    );

    for (const col of table.schema.columns) {
      if (
        options?.canReadTableField &&
        !options.canReadTableField(table.schema.id, col.id)
      ) {
        continue;
      }
      if (!isTarget) {
        if (options?.canReadTableRow && options?.canReadTableField) {
          const hasCrossTableColRules = portal.rules.some(
            (r) =>
              r.scope === 'columns' &&
              r.tableId === table.schema.id &&
              typeof r.permissions.R === 'boolean' &&
              r.columns?.includes(col.id)
          );
          if (hasCrossTableColRules) {
            const otherRows = survivingRowsByTable.get(table.schema.id) ?? [];
            const allAllowed =
              otherRows.length === 0
                ? evaluateColumnFlag(
                    portal,
                    table.schema.id,
                    col.id,
                    'R',
                    true,
                    ['user'],
                    { actor, scalarColumns: tableScalars },
                    options?.limits,
                    ruleStepLimit
                  )
                : otherRows.every((row) => {
                    const rec = rowToScalarRecord(row, table.schema);
                    return evaluateColumnFlag(
                      portal,
                      table.schema.id,
                      col.id,
                      'R',
                      true,
                      ['user', 'rec'],
                      { actor, rec, scalarColumns: tableScalars },
                      options?.limits,
                      ruleStepLimit
                    );
                  });
            if (allAllowed) {
              readableCols.add(col.id);
            }
          } else {
            readableCols.add(col.id);
          }
        }
        continue;
      }
      if (visibleAllowlist && !visibleAllowlist.has(col.id)) {
        continue;
      }

      if (
        hasConditionalColumnRule(
          portal,
          table.schema.id,
          col.id,
          'R',
          options?.limits
        )
      ) {
        let readableOnAny = false;
        let deniedOnAny = false;
        for (const row of targetSurvivingRows) {
          const rec = rowToScalarRecord(row, table.schema);
          const colOk = evaluateColumnFlag(
            portal,
            table.schema.id,
            col.id,
            'R',
            true,
            ['user', 'rec'],
            { actor, rec, scalarColumns: tableScalars },
            options?.limits,
            ruleStepLimit
          );
          if (colOk) {
            readableOnAny = true;
          } else {
            deniedOnAny = true;
            let deniedSet = perRowDeniedScalarCols.get(row.id);
            if (!deniedSet) {
              deniedSet = new Set();
              perRowDeniedScalarCols.set(row.id, deniedSet);
            }
            deniedSet.add(col.id);
          }
        }
        if (deniedOnAny) {
          conditionallyDeniedColumns.add(col.id);
        }
        if (readableOnAny || targetSurvivingRows.length === 0) {
          readableCols.add(col.id);
        }
      } else {
        // Unconditional or user-only column rule (evaluate once with empty rec).
        const colOk = evaluateColumnFlag(
          portal,
          table.schema.id,
          col.id,
          'R',
          true,
          ['user', 'rec'],
          { actor, rec: Object.create(null), scalarColumns: tableScalars },
          options?.limits,
          ruleStepLimit
        );
        if (colOk) {
          readableCols.add(col.id);
        }
      }
    }
    readableColsByTable.set(table.schema.id, readableCols);
  }

  // Step 3: Transitive column taint closure using extractRelationalDependencies.
  const depGraph = extractRelationalDependencies(workspace, options?.limits);
  const colKey = (tId: string, cId: string) => `${tId}.${cId}`;
  const taintedKeys = new Set<string>();

  for (const table of workspace.tables) {
    const readable =
      readableColsByTable.get(table.schema.id) ?? new Set<string>();
    for (const col of table.schema.columns) {
      if (!readable.has(col.id)) {
        taintedKeys.add(colKey(table.schema.id, col.id));
      }
    }
  }

  // Seed cross-row aggregate / rollup taint and transitive per-row conditional taint.
  const crossRowCondTainted = new Set<string>();
  const targetComputedDepsOnCond = new Map<string, Set<string>>();
  for (const colId of conditionallyDeniedColumns) {
    crossRowCondTainted.add(colKey(portal.tableId, colId));
  }

  // Fixed-point BFS taint propagation across formulas, lookups, rollups, and primaryDisplayDeps.
  const colDefByNodeKey = new Map<string, RelationalColumnDef>();
  for (const tbl of workspace.tables) {
    for (const colDef of tbl.schema.columns) {
      colDefByNodeKey.set(colKey(tbl.schema.id, colDef.id), colDef);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [nodeKey, deps] of Object.entries(depGraph.dependenciesByNode)) {
      const colDef = colDefByNodeKey.get(nodeKey);
      const isNodeTarget = nodeKey.startsWith(`${portal.tableId}.`);
      const nodeColId = isNodeTarget
        ? nodeKey.slice(portal.tableId.length + 1)
        : '';

      for (const dep of deps) {
        const dKey = colKey(dep.tableId, dep.columnId);
        if (!taintedKeys.has(nodeKey) && taintedKeys.has(dKey)) {
          taintedKeys.add(nodeKey);
          changed = true;
        }
        // Propagate conditional taint transitively across multi-hop formulas and aggregates.
        if (crossRowCondTainted.has(dKey)) {
          if (
            !taintedKeys.has(nodeKey) &&
            colDef &&
            (colDef.kind === 'rollup' ||
              colDef.kind === 'lookup' ||
              (colDef.kind === 'formula' &&
                AGGREGATE_FORMULA_RE.test(colDef.formula)))
          ) {
            taintedKeys.add(nodeKey);
            changed = true;
          } else if (!crossRowCondTainted.has(nodeKey)) {
            crossRowCondTainted.add(nodeKey);
            changed = true;
          }
          if (isNodeTarget && colDef && !isScalarColumn(colDef)) {
            let condDeps = targetComputedDepsOnCond.get(nodeColId);
            if (!condDeps) {
              condDeps = new Set<string>();
              targetComputedDepsOnCond.set(nodeColId, condDeps);
            }
            if (
              dep.tableId === portal.tableId &&
              conditionallyDeniedColumns.has(dep.columnId)
            ) {
              if (!condDeps.has(dep.columnId)) {
                condDeps.add(dep.columnId);
                changed = true;
              }
            } else if (dep.tableId === portal.tableId) {
              const inherited = targetComputedDepsOnCond.get(dep.columnId);
              if (inherited) {
                for (const originCol of inherited) {
                  if (!condDeps.has(originCol)) {
                    condDeps.add(originCol);
                    changed = true;
                  }
                }
              }
            }
          }
        }
      }
    }
    for (const [nodeKey, dispDep] of Object.entries(
      depGraph.primaryDisplayDeps
    )) {
      if (taintedKeys.has(nodeKey)) continue;
      if (taintedKeys.has(colKey(dispDep.tableId, dispDep.columnId))) {
        taintedKeys.add(nodeKey);
        changed = true;
      }
    }
  }

  // Remove tainted columns from readable sets.
  for (const table of workspace.tables) {
    const readable = readableColsByTable.get(table.schema.id);
    if (!readable) continue;
    for (const colId of [...readable]) {
      if (taintedKeys.has(colKey(table.schema.id, colId))) {
        readable.delete(colId);
      }
    }
  }

  // Step 4: Build sanitized pre-evaluation workspace BEFORE evaluateRelationalWorkspace:
  // - only surviving rows
  // - only readable untainted columns (with denied twoWay backlinks disabled)
  // - link IDs filtered to surviving target row IDs BEFORE maxLinksPerCell caps
  // - per-row conditionally denied scalar cells stripped to null before eval
  // - namedRanges targeting denied columns stripped
  const sanitizedTables: RelationalTableInput[] = workspace.tables.map(
    (table) => {
      const readable =
        readableColsByTable.get(table.schema.id) ?? new Set<string>();
      const keptRows = survivingRowsByTable.get(table.schema.id) ?? [];

      const filteredColumns: RelationalColumnDef[] = table.schema.columns
        .filter((col) => readable.has(col.id))
        .map((col) => {
          if (col.kind === 'relation' && col.twoWay) {
            const backlinkId = resolveBacklinkColumnId(table.schema.id, col);
            const targetReadable =
              readableColsByTable.get(col.targetTable) ?? new Set<string>();
            if (backlinkId && !targetReadable.has(backlinkId)) {
              return { ...col, twoWay: false };
            }
          }
          return col;
        });

      const filteredRows: RelationalRow[] = keptRows.map((row) => {
        const cells: Record<
          string,
          DecimalValue | RecordFieldValue | readonly string[]
        > = Object.create(null);
        const rowDenied =
          table.schema.id === portal.tableId
            ? perRowDeniedScalarCols.get(row.id)
            : undefined;

        for (const col of filteredColumns) {
          if (col.kind === 'relation') {
            if (rowDenied?.has(col.id)) {
              cells[col.id] = [];
              continue;
            }
            const rawLinks = row.cells[col.id];
            const targetSurviving =
              survivingRowIdsByTable.get(col.targetTable) ?? new Set<string>();
            if (Array.isArray(rawLinks)) {
              cells[col.id] = rawLinks.filter(
                (id): id is string =>
                  typeof id === 'string' && targetSurviving.has(id)
              );
            } else if (
              typeof rawLinks === 'string' &&
              targetSurviving.has(rawLinks)
            ) {
              cells[col.id] = [rawLinks];
            } else {
              cells[col.id] = [];
            }
          } else if (isScalarColumn(col)) {
            if (rowDenied?.has(col.id)) {
              cells[col.id] = null;
            } else if (Object.hasOwn(row.cells, col.id)) {
              const val = row.cells[col.id];
              cells[col.id] = isDecimalValue(val)
                ? (toStoredRecordValue(val) ?? null)
                : val;
            }
          }
        }
        return { cells, id: row.id };
      });

      const primaryCol =
        table.schema.primaryColumn && readable.has(table.schema.primaryColumn)
          ? table.schema.primaryColumn
          : filteredColumns[0]?.id;

      return {
        rows: filteredRows,
        schema: {
          columns: filteredColumns,
          id: table.schema.id,
          name: table.schema.name,
          ...(primaryCol ? { primaryColumn: primaryCol } : {}),
        },
      };
    }
  );

  const filteredNamedRanges: Record<string, RelationalNamedRange> =
    Object.create(null);
  if (workspace.namedRanges) {
    for (const [name, nr] of Object.entries(workspace.namedRanges)) {
      const target = workspace.tables.find(
        (t) =>
          t.schema.id.toLowerCase() === nr.table.toLowerCase() ||
          t.schema.name.toLowerCase() === nr.table.toLowerCase()
      );
      const readable = target
        ? readableColsByTable.get(target.schema.id)
        : undefined;
      if (
        target &&
        readable?.has(nr.ref) &&
        !(
          target.schema.id === portal.tableId &&
          conditionallyDeniedColumns.has(nr.ref)
        )
      ) {
        filteredNamedRanges[name] = nr;
      }
    }
  }

  const sanitizedWorkspace: RelationalWorkspaceInput = {
    ...(Object.keys(filteredNamedRanges).length > 0
      ? { namedRanges: filteredNamedRanges }
      : {}),
    tables: sanitizedTables,
  };

  const evalResult = evaluateRelationalWorkspace(sanitizedWorkspace, {
    ...options?.relationalLimits,
    limits: options?.relationalLimits?.limits ?? options?.limits,
  });

  if (evalResult.budgetExceeded) {
    return emptyProjection(false, true);
  }

  const targetReadable =
    readableColsByTable.get(portal.tableId) ?? new Set<string>();
  const targetEval = evalResult.tables[portal.tableId];
  const evalRowById = new Map((targetEval?.rows ?? []).map((r) => [r.id, r]));

  const projectedColumns: PortalProjectedColumn[] = targetTable.schema.columns
    .filter((c) => targetReadable.has(c.id))
    .map((c) => ({ id: c.id, kind: c.kind, name: c.name }));

  const projectedRows: PortalProjectedRow[] = [];

  for (const rawRow of targetSurvivingRows) {
    const evalRow = evalRowById.get(rawRow.id);
    const rowDenied = perRowDeniedScalarCols.get(rawRow.id);
    const wireCells: Record<string, FormulaScalar> = Object.create(null);
    const wireComputed: Record<string, FormulaScalar> = Object.create(null);
    const authorizedScalarRec: Record<string, FormulaScalar> =
      Object.create(null);

    for (const col of projectedColumns) {
      if (rowDenied?.has(col.id)) continue;

      if (
        col.kind !== 'formula' &&
        col.kind !== 'lookup' &&
        col.kind !== 'relation' &&
        col.kind !== 'rollup'
      ) {
        const val = Object.hasOwn(rawRow.cells, col.id)
          ? normalizeCellScalar(rawRow.cells[col.id])
          : null;
        wireCells[col.id] = val;
        authorizedScalarRec[col.id] = val;
      } else if (col.kind === 'relation') {
        // Always emit links strictly from evaluated authorized links, never raw cells.
        const links = evalRow?.links[col.id] ?? [];
        wireCells[col.id] = [...links];
        wireComputed[col.id] = [...links];
      } else {
        // Strip computed cells whose upstream scalar column was conditionally denied on this row.
        const condDeps = targetComputedDepsOnCond.get(col.id);
        let blockedOnRow = false;
        if (condDeps && rowDenied) {
          for (const d of condDeps) {
            if (rowDenied.has(d)) {
              blockedOnRow = true;
              break;
            }
          }
        }
        if (blockedOnRow) continue;
        const val = evalRow?.values[col.id] ?? null;
        wireComputed[col.id] = val;
      }
    }

    // Apply defaultFilter strictly against post-ACL authorized cells.
    if (portal.defaultFilter) {
      const authorizedColSet = new Set(Object.keys(authorizedScalarRec));
      const filterOut = evaluateConditionBoolean(
        portal.defaultFilter,
        ['user', 'rec'],
        {
          actor,
          rec: authorizedScalarRec,
          scalarColumns: authorizedColSet,
        },
        options?.limits,
        ruleStepLimit
      );
      if (!filterOut.ok || !filterOut.value) {
        continue;
      }
    }

    // Compute per-row editableColumns, canDelete, availableActionIds.
    const fullRec = rowToScalarRecord(rawRow, targetTable.schema);
    const tableCanDelete = evaluateTableFlag(
      portal,
      portal.tableId,
      'D',
      ['user', 'rec'],
      { actor, rec: fullRec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );

    // Check table-level U with newRec = fullRec as baseline capability indicator.
    const tableCanUpdateBase = evaluateTableFlag(
      portal,
      portal.tableId,
      'U',
      ['user', 'rec', 'newRec'],
      { actor, newRec: fullRec, rec: fullRec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );

    const editableCols: string[] = [];
    for (const col of projectedColumns) {
      if (
        col.kind === 'formula' ||
        col.kind === 'lookup' ||
        col.kind === 'relation' ||
        col.kind === 'rollup'
      ) {
        continue;
      }
      if (rowDenied?.has(col.id)) continue;
      if (editableAllowlist && !editableAllowlist.has(col.id)) continue;
      if (actionOnlySet.has(col.id)) continue;
      if (portal.createdByColumn && col.id === portal.createdByColumn) continue;
      if (!rowOwnerBypass && ownerColsSet.has(col.id)) continue;
      if (
        options?.canWriteTableField &&
        !options.canWriteTableField(portal.tableId, col.id)
      ) {
        continue;
      }
      const colWritable = evaluateColumnFlag(
        portal,
        portal.tableId,
        col.id,
        'U',
        tableCanUpdateBase,
        ['user', 'rec', 'newRec'],
        {
          actor,
          newRec: fullRec,
          rec: fullRec,
          scalarColumns: targetScalarIds,
        },
        options?.limits,
        ruleStepLimit
      );
      if (colWritable) {
        editableCols.push(col.id);
      }
    }

    const availableActionIds: string[] = [];
    for (const action of portal.approvalActions ?? []) {
      if (action.visibleWhen) {
        const authorizedColSet = new Set(Object.keys(authorizedScalarRec));
        const visOut = evaluateConditionBoolean(
          action.visibleWhen,
          ['user', 'rec'],
          {
            actor,
            rec: authorizedScalarRec,
            scalarColumns: authorizedColSet,
          },
          options?.limits,
          ruleStepLimit
        );
        if (!visOut.ok || !visOut.value) continue;
      }
      // Verify action setCells would pass U rules on this row.
      const patchNewRec: Record<string, FormulaScalar> = { ...fullRec };
      let actionWriteBlocked = false;
      for (const [k, v] of Object.entries(action.setCells)) {
        if (!rowOwnerBypass && ownerColsSet.has(k)) {
          actionWriteBlocked = true;
          break;
        }
        if (
          options?.canWriteTableField &&
          !options.canWriteTableField(portal.tableId, k)
        ) {
          actionWriteBlocked = true;
          break;
        }
        patchNewRec[k] = normalizeCellScalar(v);
      }
      if (actionWriteBlocked) continue;
      const actionTableOk = evaluateTableFlag(
        portal,
        portal.tableId,
        'U',
        ['user', 'rec', 'newRec'],
        {
          actor,
          newRec: patchNewRec,
          rec: fullRec,
          scalarColumns: targetScalarIds,
        },
        options?.limits,
        ruleStepLimit
      );
      if (!actionTableOk) continue;
      let allActionColsOk = true;
      for (const k of Object.keys(action.setCells)) {
        if (
          !evaluateColumnFlag(
            portal,
            portal.tableId,
            k,
            'U',
            actionTableOk,
            ['user', 'rec', 'newRec'],
            {
              actor,
              newRec: patchNewRec,
              rec: fullRec,
              scalarColumns: targetScalarIds,
            },
            options?.limits,
            ruleStepLimit
          )
        ) {
          allActionColsOk = false;
          break;
        }
      }
      if (allActionColsOk) {
        availableActionIds.push(action.id);
      }
    }

    projectedRows.push({
      availableActionIds,
      canDelete: tableCanDelete,
      canUpdate: editableCols.length > 0 || availableActionIds.length > 0,
      cells: wireCells,
      computedCells: wireComputed,
      editableColumns: editableCols,
      id: rawRow.id,
    });
  }

  const canCreate = computeTableCanCreate(
    portal,
    actor,
    targetScalarIds,
    options?.limits,
    ruleStepLimit
  );
  const canModifySchema = canActorModifySchema(
    portal,
    actor,
    options?.limits,
    ruleStepLimit
  );

  const visibleColumnIds = projectedColumns.map((c) => c.id);
  const visibleColumnSet = new Set(visibleColumnIds);
  const hiddenColumnIds = targetTable.schema.columns
    .map((c) => c.id)
    .filter((id) => !visibleColumnSet.has(id));

  const rawIntake =
    canCreate && portal.intake
      ? evaluateIntakeFormState(portal, actor, {}, options?.limits)
      : undefined;
  // Strip hidden intake field metadata and hidden keys from the visitor wire projection DTO.
  const intake = rawIntake
    ? (() => {
        const visibleFields = rawIntake.fields.filter((f) => f.visible);
        const visibleEffectiveValues: Record<string, FormulaScalar> =
          Object.create(null);
        for (const f of visibleFields) {
          visibleEffectiveValues[f.columnId] =
            rawIntake.effectiveValues[f.columnId] ?? null;
        }
        return {
          ...rawIntake,
          effectiveValues: visibleEffectiveValues,
          fields: visibleFields,
        };
      })()
    : undefined;

  return {
    conditionReadColumns: validation.conditionReadColumns,
    hiddenColumnIds,
    hiddenRowCount: Math.max(0, targetTable.rows.length - projectedRows.length),
    projection: {
      approvalActions: (portal.approvalActions ?? []).map((a) => ({
        id: a.id,
        label: a.label,
        ...(a.variant ? { variant: a.variant } : {}),
      })),
      columns: projectedColumns,
      ...(portal.description ? { description: portal.description } : {}),
      ...(intake ? { intake } : {}),
      kind: portal.kind,
      name: portal.name,
      permissions: {
        canCreate,
        canModifySchema,
      },
      portalId: portal.id,
      rows: projectedRows,
      schemaLocked: !canModifySchema,
      tableId: portal.tableId,
    },
    totalSourceRows: targetTable.rows.length,
    visibleColumnIds,
  };
}

export function projectPortalView(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options?: PortalProjectOptions
): PortalProjectionResult {
  return projectPortalInternal(workspace, portal, actor, options).projection;
}

export function evaluatePortalMutation(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  mutation: PortalMutationInput,
  options?: PortalProjectOptions
): PortalMutationDecision {
  const validation = validatePortalForWorkspace(
    workspace,
    portal,
    options?.limits
  );
  if (!validation.ok) {
    return {
      code: 'portal-invalid-definition',
      ok: false,
      reason: validation.errors.join('; '),
    };
  }

  const maxRows = options?.maxRows ?? DEFAULT_MAX_PORTAL_ROWS;
  const totalRows = workspace.tables.reduce((s, t) => s + t.rows.length, 0);
  if (totalRows > maxRows) {
    return {
      code: 'portal-row-limit-exceeded',
      ok: false,
      reason: `Workspace row count exceeds portal limit (${maxRows})`,
    };
  }

  const ruleStepLimit = options?.ruleStepLimit ?? DEFAULT_RULE_STEP_LIMIT;
  const targetTable = workspace.tables.find(
    (t) => t.schema.id === portal.tableId
  );
  if (!targetTable) {
    return {
      code: 'portal-invalid-definition',
      ok: false,
      reason: `Target table '${portal.tableId}' not found in workspace`,
    };
  }
  const targetScalarIds = new Set(
    targetTable.schema.columns.filter(isScalarColumn).map((c) => c.id)
  );
  const editableAllowlist = portal.editableColumns
    ? new Set(portal.editableColumns)
    : null;
  const actionOnlySet = new Set(portal.actionOnlyColumns);
  const ownerColsSet = new Set(portal.rowOwnerColumns);
  const rowOwnerBypass = isPortalRowOwnerBypass(portal, actor);
  const matchKey = portal.rowOwnerMatchKey ?? 'email';

  if (mutation.kind === 'schema') {
    if (!canActorModifySchema(portal, actor, options?.limits, ruleStepLimit)) {
      return {
        code: 'portal-schema-locked',
        ok: false,
        reason: 'Schema modifications are locked for this visitor',
      };
    }
    return {
      changedColumns: [],
      kind: 'schema',
      ok: true,
    };
  }

  if (mutation.kind === 'delete') {
    if (!isSafeNonEmptyId(mutation.rowId)) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const existing = targetTable.rows.find((r) => r.id === mutation.rowId);
    if (
      !existing ||
      (options?.canReadTableRow &&
        !options.canReadTableRow(portal.tableId, existing)) ||
      !matchesPortalRowOwner(existing, portal, actor)
    ) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const rec = rowToScalarRecord(existing, targetTable.schema);
    const canRead = evaluateTableFlag(
      portal,
      portal.tableId,
      'R',
      ['user', 'rec'],
      { actor, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!canRead) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const canDelete = evaluateTableFlag(
      portal,
      portal.tableId,
      'D',
      ['user', 'rec'],
      { actor, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!canDelete) {
      return {
        code: 'portal-rule-denied',
        ok: false,
        reason: 'Delete permission denied by portal access rules',
      };
    }
    return {
      beforeRow: existing,
      changedColumns: [],
      kind: 'delete',
      ok: true,
      rowId: existing.id,
    };
  }

  if (mutation.kind === 'update') {
    if (!isSafeNonEmptyId(mutation.rowId)) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const existing = targetTable.rows.find((r) => r.id === mutation.rowId);
    if (
      !existing ||
      (options?.canReadTableRow &&
        !options.canReadTableRow(portal.tableId, existing)) ||
      !matchesPortalRowOwner(existing, portal, actor)
    ) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const rec = rowToScalarRecord(existing, targetTable.schema);
    const canRead = evaluateTableFlag(
      portal,
      portal.tableId,
      'R',
      ['user', 'rec'],
      { actor, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!canRead) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }

    let effectivePatch: Record<string, FormulaScalar>;
    let isActionUpdate = false;

    if (mutation.actionId !== undefined) {
      if (mutation.patch && Object.keys(mutation.patch).length > 0) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason: 'Action updates cannot include additional raw cell patches',
        };
      }
      const action = (portal.approvalActions ?? []).find(
        (a) => a.id === mutation.actionId
      );
      if (!action) {
        return {
          code: 'portal-action-denied',
          ok: false,
          reason: 'Approval action not found or denied',
        };
      }
      // Re-evaluate action.visibleWhen server-side against post-ACL readable cells.
      const preProjection = projectPortalView(
        workspace,
        portal,
        actor,
        options
      );
      const projectedExisting = preProjection.rows.find(
        (r) => r.id === existing.id
      );
      if (!projectedExisting) {
        return {
          code: 'portal-row-not-found-or-denied',
          ok: false,
          reason: 'Row not found or access denied',
        };
      }
      if (action.visibleWhen) {
        const authCols = new Set(Object.keys(projectedExisting.cells));
        const visOut = evaluateConditionBoolean(
          action.visibleWhen,
          ['user', 'rec'],
          { actor, rec: projectedExisting.cells, scalarColumns: authCols },
          options?.limits,
          ruleStepLimit
        );
        if (!visOut.ok || !visOut.value) {
          return {
            code: 'portal-action-denied',
            ok: false,
            reason: 'Approval action is not available for this row',
          };
        }
      }
      effectivePatch = Object.create(null);
      for (const [k, v] of Object.entries(action.setCells)) {
        effectivePatch[k] = normalizeCellScalar(v);
      }
      isActionUpdate = true;
    } else {
      if (!mutation.patch || !isPlainRecord(mutation.patch)) {
        return {
          code: 'portal-invalid-payload',
          ok: false,
          reason: 'Update mutation requires a non-empty patch object',
        };
      }
      const keys = Object.keys(mutation.patch);
      if (keys.length === 0) {
        return {
          code: 'portal-invalid-payload',
          ok: false,
          reason: 'Update patch must include at least one column',
        };
      }
      effectivePatch = Object.create(null);
      // Key-presence-first check BEFORE comparing values (zero value/existence oracle).
      for (const key of keys) {
        if (!isSafeNonEmptyId(key)) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable in this portal',
          };
        }
        const rawVal = mutation.patch[key];
        if (rawVal === undefined || !isSafeScalarValue(rawVal)) {
          return {
            code: 'portal-invalid-payload',
            ok: false,
            reason: `Invalid scalar value for column '${key}'`,
          };
        }
        if (!rowOwnerBypass && ownerColsSet.has(key)) {
          return {
            code: 'portal-row-owner-spoof',
            ok: false,
            reason: 'Row owner columns cannot be modified by visitors',
          };
        }
        if (portal.createdByColumn && key === portal.createdByColumn) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Creator provenance column is immutable',
          };
        }
        if (
          !targetScalarIds.has(key) ||
          actionOnlySet.has(key) ||
          (editableAllowlist && !editableAllowlist.has(key)) ||
          (options?.canWriteTableField &&
            !options.canWriteTableField(portal.tableId, key))
        ) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable in this portal',
          };
        }
        // Also require column readability on this row so visitors cannot blind-write hidden columns.
        const colReadable =
          (!portal.visibleColumns || portal.visibleColumns.includes(key)) &&
          (!options?.canReadTableField ||
            options.canReadTableField(portal.tableId, key)) &&
          evaluateColumnFlag(
            portal,
            portal.tableId,
            key,
            'R',
            true,
            ['user', 'rec'],
            { actor, rec, scalarColumns: targetScalarIds },
            options?.limits,
            ruleStepLimit
          );
        if (!colReadable) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable in this portal',
          };
        }
        effectivePatch[key] = normalizeCellScalar(rawVal);
      }
    }

    // For action updates, still block non-bypass owner column changes and business write denies.
    if (isActionUpdate) {
      for (const key of Object.keys(effectivePatch)) {
        if (!rowOwnerBypass && ownerColsSet.has(key)) {
          return {
            code: 'portal-row-owner-spoof',
            ok: false,
            reason: 'Action cannot alter row owner column',
          };
        }
        if (portal.createdByColumn && key === portal.createdByColumn) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Action cannot alter creator provenance column',
          };
        }
        if (
          options?.canWriteTableField &&
          !options.canWriteTableField(portal.tableId, key)
        ) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable by this principal',
          };
        }
      }
    }

    const newRec: Record<string, FormulaScalar> = { ...rec };
    const changedColumns = Object.keys(effectivePatch).sort();
    for (const key of changedColumns) {
      newRec[key] = effectivePatch[key];
    }

    const tableCanUpdate = evaluateTableFlag(
      portal,
      portal.tableId,
      'U',
      ['user', 'rec', 'newRec'],
      { actor, newRec, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!tableCanUpdate) {
      return {
        code: 'portal-rule-denied',
        ok: false,
        reason: 'Update denied by portal cell-condition access rules',
      };
    }

    for (const key of changedColumns) {
      const colAllowed = evaluateColumnFlag(
        portal,
        portal.tableId,
        key,
        'U',
        tableCanUpdate,
        ['user', 'rec', 'newRec'],
        { actor, newRec, rec, scalarColumns: targetScalarIds },
        options?.limits,
        ruleStepLimit
      );
      if (!colAllowed) {
        return {
          code: 'portal-rule-denied',
          ok: false,
          reason: `Update to column '${key}' denied by portal access rules`,
        };
      }
    }

    // Preserve all untouched stored cells (including hidden cells and relation links).
    const nextCells: Record<
      string,
      DecimalValue | RecordFieldValue | readonly string[]
    > = {
      ...existing.cells,
    };
    for (const key of changedColumns) {
      nextCells[key] = toStoredRecordValue(effectivePatch[key]);
    }
    const nextRow: RelationalRow = { cells: nextCells, id: existing.id };

    const updatedWorkspace: RelationalWorkspaceInput = {
      ...workspace,
      tables: workspace.tables.map((t) =>
        t.schema.id === portal.tableId
          ? {
              ...t,
              rows: t.rows.map((r) => (r.id === existing.id ? nextRow : r)),
            }
          : t
      ),
    };
    const postProjection = projectPortalView(
      updatedWorkspace,
      portal,
      actor,
      options
    );
    const projectedRow = postProjection.rows.find((r) => r.id === existing.id);

    return {
      beforeRow: existing,
      changedColumns,
      kind: 'update',
      nextRow,
      ok: true,
      ...(projectedRow ? { projectedRow } : {}),
      rowId: existing.id,
    };
  }

  // kind === 'create'
  if (!isSafeNonEmptyId(mutation.rowId)) {
    return {
      code: 'portal-invalid-payload',
      ok: false,
      reason: 'Create mutation requires a valid server-assigned rowId',
    };
  }
  if (!isPlainRecord(mutation.cells)) {
    return {
      code: 'portal-invalid-payload',
      ok: false,
      reason: 'Create mutation requires a cells object',
    };
  }
  if (targetTable.rows.some((r) => r.id === mutation.rowId)) {
    return {
      code: 'portal-invalid-payload',
      ok: false,
      reason: 'Row ID already exists',
    };
  }

  const submittedValues: Record<string, FormulaScalar> = Object.create(null);

  if (portal.intake) {
    const intakeEval = evaluateIntakeFormState(
      portal,
      actor,
      mutation.cells,
      options?.limits
    );
    if (intakeEval.lockedTamperedColumns.length > 0) {
      return {
        code: 'portal-locked-field-tamper',
        fieldErrors: intakeEval.fieldErrors,
        ok: false,
        reason: `Locked intake fields cannot be altered: ${intakeEval.lockedTamperedColumns.join(', ')}`,
      };
    }
    if (intakeEval.hiddenSubmittedColumns.length > 0) {
      return {
        code: 'portal-hidden-field-submitted',
        ok: false,
        reason: `Hidden intake fields cannot be submitted: ${intakeEval.hiddenSubmittedColumns.join(', ')}`,
      };
    }
    if (intakeEval.unknownSubmittedColumns.length > 0) {
      return {
        code: 'portal-column-write-denied',
        ok: false,
        reason: 'Submission contains columns outside the intake form schema',
      };
    }
    if (!intakeEval.ok) {
      return {
        code: 'portal-validation-failed',
        fieldErrors: intakeEval.fieldErrors,
        ok: false,
        reason: 'Intake form validation failed',
      };
    }
    for (const field of intakeEval.fields) {
      if (field.visible) {
        submittedValues[field.columnId] =
          intakeEval.effectiveValues[field.columnId];
      }
    }
  } else {
    for (const [key, rawVal] of Object.entries(mutation.cells)) {
      if (!isSafeNonEmptyId(key) || !targetScalarIds.has(key)) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason: 'Column is not writable in this portal',
        };
      }
      if (rawVal === undefined || !isSafeScalarValue(rawVal)) {
        return {
          code: 'portal-invalid-payload',
          ok: false,
          reason: `Invalid scalar value for column '${key}'`,
        };
      }
      if (
        portal.createdByColumn &&
        key === portal.createdByColumn &&
        !ownerColsSet.has(key)
      ) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason:
            'Creator provenance column is server-stamped and cannot be submitted',
        };
      }
      if (
        !ownerColsSet.has(key) &&
        ((editableAllowlist && !editableAllowlist.has(key)) ||
          actionOnlySet.has(key) ||
          (portal.visibleColumns && !portal.visibleColumns.includes(key)) ||
          (options?.canReadTableField &&
            !options.canReadTableField(portal.tableId, key)))
      ) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason: 'Column is not writable on create',
        };
      }
      if (!ownerColsSet.has(key)) {
        const colReadableOnCreate = evaluateColumnFlag(
          portal,
          portal.tableId,
          key,
          'R',
          true,
          ['user'],
          { actor, scalarColumns: targetScalarIds },
          options?.limits,
          ruleStepLimit
        );
        if (!colReadableOnCreate) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable on create',
          };
        }
      }
      submittedValues[key] = normalizeCellScalar(rawVal);
    }
  }

  // Row Owner anti-spoof & server stamping on Create.
  let creatorStampedByOwnerBlock = false;
  if (portal.rowOwnerColumns && portal.rowOwnerColumns.length > 0) {
    if (!rowOwnerBypass) {
      const identity = normalizePortalOwnerIdentity(actor, matchKey);
      if (!identity) {
        return {
          code: 'portal-row-owner-spoof',
          ok: false,
          reason: `Visitor lacks a valid ${matchKey} identity for Row Owner stamping`,
        };
      }
      for (const ownerCol of portal.rowOwnerColumns) {
        if (Object.hasOwn(mutation.cells, ownerCol)) {
          const rawOwner = mutation.cells[ownerCol];
          if (rawOwner !== undefined && rawOwner !== null && rawOwner !== '') {
            const token = normalizeOwnerCellToken(rawOwner, matchKey);
            if (token === null || token !== identity) {
              return {
                code: 'portal-row-owner-spoof',
                ok: false,
                reason:
                  'Submitted row owner does not match authenticated visitor',
              };
            }
          }
        }
      }
      submittedValues[portal.rowOwnerColumns[0]] = identity;
      if (portal.rowOwnerColumns[0] === portal.createdByColumn) {
        creatorStampedByOwnerBlock = true;
      }
    } else if (!Object.hasOwn(submittedValues, portal.rowOwnerColumns[0])) {
      const identity = normalizePortalOwnerIdentity(actor, matchKey);
      if (identity) {
        submittedValues[portal.rowOwnerColumns[0]] = identity;
        if (portal.rowOwnerColumns[0] === portal.createdByColumn) {
          creatorStampedByOwnerBlock = true;
        }
      }
    }
  }

  // Always server-stamp createdByColumn with the authenticated actor's identity
  // unless the Row Owner block already stamped that same column with the actor's identity.
  if (portal.createdByColumn) {
    if (
      !ownerColsSet.has(portal.createdByColumn) &&
      Object.hasOwn(mutation.cells, portal.createdByColumn)
    ) {
      return {
        code: 'portal-column-write-denied',
        ok: false,
        reason:
          'Creator provenance column is server-stamped and cannot be submitted',
      };
    }
    if (!creatorStampedByOwnerBlock) {
      const stamp =
        normalizePortalOwnerIdentity(actor, 'email') ??
        normalizePortalOwnerIdentity(actor, 'id') ??
        actor.id;
      submittedValues[portal.createdByColumn] = stamp;
    }
  }

  // Check Business write allowlist on submitted columns (excluding server-stamped owner/creator).
  for (const key of Object.keys(submittedValues)) {
    const isServerStamped =
      key === portal.createdByColumn ||
      (!rowOwnerBypass && ownerColsSet.has(key));
    if (
      !isServerStamped &&
      options?.canWriteTableField &&
      !options.canWriteTableField(portal.tableId, key)
    ) {
      return {
        code: 'portal-column-write-denied',
        ok: false,
        reason: 'Column is not writable by this principal',
      };
    }
  }

  // Build exact newRec that will commit and evaluate C rules.
  const newRec: Record<string, FormulaScalar> = Object.create(null);
  for (const col of targetTable.schema.columns) {
    if (!isScalarColumn(col)) continue;
    newRec[col.id] = Object.hasOwn(submittedValues, col.id)
      ? submittedValues[col.id]
      : null;
  }

  const tableCanCreate = evaluateTableFlag(
    portal,
    portal.tableId,
    'C',
    ['user', 'newRec'],
    { actor, newRec, scalarColumns: targetScalarIds },
    options?.limits,
    ruleStepLimit
  );
  if (!tableCanCreate) {
    return {
      code: 'portal-rule-denied',
      ok: false,
      reason: 'Create denied by portal access rules',
    };
  }

  const writtenColumns = Object.keys(submittedValues).sort();
  for (const colId of writtenColumns) {
    const isServerStamped =
      colId === portal.createdByColumn ||
      (!rowOwnerBypass && ownerColsSet.has(colId));
    if (isServerStamped) continue;
    const colOk = evaluateColumnFlag(
      portal,
      portal.tableId,
      colId,
      'C',
      tableCanCreate,
      ['user', 'newRec'],
      { actor, newRec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!colOk) {
      return {
        code: 'portal-rule-denied',
        ok: false,
        reason: `Create for column '${colId}' denied by portal access rules`,
      };
    }
  }

  const storedCells: Record<string, DecimalValue | RecordFieldValue> =
    Object.create(null);
  for (const key of writtenColumns) {
    storedCells[key] = toStoredRecordValue(submittedValues[key]);
  }
  const nextRow: RelationalRow = { cells: storedCells, id: mutation.rowId };

  const updatedWorkspace: RelationalWorkspaceInput = {
    ...workspace,
    tables: workspace.tables.map((t) =>
      t.schema.id === portal.tableId ? { ...t, rows: [...t.rows, nextRow] } : t
    ),
  };
  const postProjection = projectPortalView(
    updatedWorkspace,
    portal,
    actor,
    options
  );
  const projectedRow = postProjection.rows.find((r) => r.id === nextRow.id);

  return {
    changedColumns: writtenColumns,
    kind: 'create',
    nextRow,
    ok: true,
    ...(projectedRow ? { projectedRow } : {}),
    rowId: nextRow.id,
  };
}

export function simulatePortalViewAs(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  targetActor: PortalActor,
  options?: PortalProjectOptions
): PortalViewAsSimulation {
  const internal = projectPortalInternal(
    workspace,
    portal,
    targetActor,
    options
  );
  const matchKey = portal.rowOwnerMatchKey ?? 'email';
  return {
    diagnostics: {
      actorRowOwnerIdentity: normalizePortalOwnerIdentity(
        targetActor,
        matchKey
      ),
      canCreate: internal.projection.permissions.canCreate,
      canModifySchema: internal.projection.permissions.canModifySchema,
      conditionReadColumns: internal.conditionReadColumns,
      hiddenColumnIds: internal.hiddenColumnIds,
      hiddenRowCount: internal.hiddenRowCount,
      rowOwnerBypass: isPortalRowOwnerBypass(portal, targetActor),
      schemaLockedForActor: internal.projection.schemaLocked,
      totalSourceRows: internal.totalSourceRows,
      visibleColumnIds: internal.visibleColumnIds,
      visibleRowCount: internal.projection.rows.length,
    },
    projection: internal.projection,
  };
}
