import type {
  RelationalColumnDef,
  RelationalEvaluateOptions,
  RelationalRow,
} from '../records/relations';
import type {
  FormulaAstNode,
  FormulaLimits,
  FormulaScalar,
} from '../records/scalars';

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
