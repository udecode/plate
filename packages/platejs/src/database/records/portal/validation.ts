import { hasControlCharacter, isRecord } from '../../../internal/engine-kit';
import { arrange } from '../../formula-vm';
import {
  type Check,
  isDistinct,
  isFlag,
  isOneOf,
  isText,
  listOf,
  mapOf,
  optional,
  shapeOf,
} from '../records/checks';
import {
  isScalarColumn,
  isValidRelationalWorkspaceInput,
  type RelationalTableSchema,
  type RelationalWorkspaceInput,
} from '../records/relations';
import { isBlockedPropertyKey, type FormulaLimits } from '../records/scalars';
import { isSafeScalarValue, validatePortalConditionAst } from './conditions';
import type {
  PortalAccessRule,
  PortalConditionRoot,
  PortalConditionValidateOptions,
  PortalDefinition,
  PortalPermissionFlag,
  PortalWorkspaceValidation,
} from './model';

const MAX_RULES = 64;
const MAX_COLUMNS = 256;
const MAX_INTAKE_FIELDS = 128;
const MAX_APPROVAL_ACTIONS = 32;

/** The flags that each kind of rule can set. */
const FLAGS = {
  columns: ['C', 'R', 'U'],
  structure: ['S'],
  table: ['C', 'D', 'R', 'U'],
} as const;
const USER_AND_ROW = ['user', 'rec'] as const;
const USER_AND_FORM = ['user', 'form'] as const;
/** What a rule about each flag can read. A new row is there only for a write, and the old one not for an insert. */
const ROOTS: Readonly<
  Record<PortalPermissionFlag, readonly PortalConditionRoot[]>
> = {
  C: ['user', 'newRec'],
  D: USER_AND_ROW,
  R: USER_AND_ROW,
  S: ['user'],
  U: ['user', 'rec', 'newRec'],
};
/** A rule with more than one flag can only read what all of them can. */
const rootsOf = ({ permissions }: Pick<PortalAccessRule, 'permissions'>) =>
  ROOTS.U.filter((root) =>
    Object.keys(permissions).every((flag) =>
      ROOTS[flag as PortalPermissionFlag].includes(root)
    )
  );

/** Whether a name is safe as a key, and looks the same to everybody who reads it. */
export const isSafeNonEmptyId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  value.length <= 128 &&
  value.trim() === value &&
  !hasControlCharacter(value) &&
  !isBlockedPropertyKey(value);

const isLabel: Check = (value) => typeof value === 'string' && !!value.trim();
const idList = (max: number) => optional(listOf(isSafeNonEmptyId, max));
const isNonEmpty: Check = (value) => Object.keys(value as object).length > 0;

/** Returns whether the given input satisfies the valid portal definition check in the edge-safe engine. */
export function isValidPortalDefinition(
  value: unknown,
  limits?: FormulaLimits
): value is PortalDefinition {
  const condition = (roots: readonly PortalConditionRoot[]): Check =>
    optional(
      (source) =>
        typeof source === 'string' &&
        validatePortalConditionAst(source, roots, { limits }).ok
    );
  const isRule: Check = (rule) => {
    if (!isRecord(rule)) return false;
    const { columns, permissions, scope } = rule;
    if (!isOneOf(Object.keys(FLAGS))(scope)) return false;
    const flags = FLAGS[scope as keyof typeof FLAGS];
    return (
      isSafeNonEmptyId(rule.id) &&
      optional(isSafeNonEmptyId)(rule.tableId) &&
      optional(isText)(rule.memo) &&
      (scope === 'columns'
        ? listOf(isSafeNonEmptyId, MAX_COLUMNS, 1)(columns)
        : columns === undefined) &&
      mapOf(isOneOf(flags), isFlag)(permissions) &&
      isNonEmpty(permissions) &&
      condition(rootsOf(rule as PortalAccessRule))(rule.condition)
    );
  };
  const isAction = shapeOf({
    id: isSafeNonEmptyId,
    label: isLabel,
    setCells: (cells) =>
      mapOf(isSafeNonEmptyId, isSafeScalarValue)(cells) && isNonEmpty(cells),
    variant: optional(isOneOf(['default', 'destructive', 'outline'])),
    visibleWhen: condition(USER_AND_ROW),
  });
  const isField = shapeOf({
    columnId: isSafeNonEmptyId,
    defaultValue: optional(isSafeScalarValue),
    helperText: optional(isText),
    label: optional(isText),
    locked: optional(isFlag),
    options: optional(listOf(isText)),
    placeholder: optional(isText),
    required: optional(isFlag),
    requiredWhen: condition(USER_AND_FORM),
    visibleWhen: condition(USER_AND_FORM),
  });
  const isPortal = shapeOf({
    actionOnlyColumns: idList(MAX_COLUMNS),
    approvalActions: optional(listOf(isAction, MAX_APPROVAL_ACTIONS)),
    createdByColumn: optional(isSafeNonEmptyId),
    defaultFilter: condition(USER_AND_ROW),
    description: optional(isText),
    editableColumns: idList(MAX_COLUMNS),
    id: isSafeNonEmptyId,
    intake: optional(
      shapeOf({ fields: listOf(isField, MAX_INTAKE_FIELDS, 1) })
    ),
    kind: isOneOf(['approval-dashboard', 'intake-form', 'record-portal']),
    name: isLabel,
    rowOwnerBypassRoles: idList(32),
    rowOwnerColumns: idList(16),
    rowOwnerMatchKey: optional(isOneOf(['email', 'id'])),
    rules: listOf(isRule, MAX_RULES),
    schemaLocked: optional(isFlag),
    tableId: isSafeNonEmptyId,
    visibleColumns: idList(MAX_COLUMNS),
  });
  if (!isPortal(value)) return false;
  const { approvalActions = [], intake, rules } = value as PortalDefinition;
  return (
    isDistinct(rules, 'id') &&
    isDistinct(approvalActions, 'id') &&
    isDistinct(intake?.fields ?? [], 'columnId')
  );
}

const scalarIds = ({ columns }: RelationalTableSchema) =>
  new Set(columns.filter(isScalarColumn).map(({ id }) => id));

/** Validates portal for workspace from `workspace`, `portal`, `limits` against safety and schema rules in the edge-safe engine. */
export function validatePortalForWorkspace(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  limits?: FormulaLimits
): PortalWorkspaceValidation {
  if (!isValidRelationalWorkspaceInput(workspace)) {
    return { errors: ['Invalid relational workspace input'], ok: false };
  }
  if (!isValidPortalDefinition(portal, limits)) {
    return { errors: ['Invalid portal definition'], ok: false };
  }
  const schemas = new Map(
    workspace.tables.map(({ schema }) => [schema.id, schema])
  );
  const target = schemas.get(portal.tableId);
  if (!target) {
    const error = `Target table '${portal.tableId}' not found in workspace`;
    return { errors: [error], ok: false };
  }
  const errors: string[] = [];
  const stored = scalarIds(target);
  const all = new Set(target.columns.map(({ id }) => id));
  const needStored = (where: string, ids: readonly string[] = []) => {
    for (const id of ids.filter((name) => !stored.has(name))) {
      errors.push(`${where} '${id}' must be a stored scalar column`);
    }
  };
  const needKnown = (where: string, ids: readonly string[] = []) => {
    for (const id of ids.filter((name) => !all.has(name))) {
      errors.push(`${where} '${id}' does not exist on target table`);
    }
  };
  const read = (
    where: string,
    condition: string | undefined,
    roots: readonly PortalConditionRoot[],
    known: PortalConditionValidateOptions
  ) => {
    if (!condition) return { form: [], row: [] };
    const options = { limits, ...known };
    const checked = validatePortalConditionAst(condition, roots, options);
    if (!checked.ok) {
      errors.push(`${where}: ${checked.error}`);
      return { form: [], row: [] };
    }
    const { referencedFormColumns: form, referencedRowColumns: row } = checked;
    return { form, row };
  };
  /** A condition that the visitor can watch must not read what they can't see. */
  const readShown = (where: string, condition: string | undefined) => {
    const known = { scalarColumnIds: stored };
    for (const id of read(where, condition, USER_AND_ROW, known).row) {
      if (portal.visibleColumns?.includes(id) ?? true) continue;
      errors.push(`${where} references hidden column '${id}'`);
    }
  };

  needStored('Row owner column', portal.rowOwnerColumns);
  if (portal.createdByColumn) {
    needStored('createdByColumn', [portal.createdByColumn]);
  }
  needKnown('visibleColumns entry', portal.visibleColumns);
  needStored('editableColumns entry', portal.editableColumns);
  needStored('actionOnlyColumns entry', portal.actionOnlyColumns);
  readShown('defaultFilter', portal.defaultFilter);

  const conditionReadColumns = new Set<string>();
  for (const rule of portal.rules) {
    const where = `Rule '${rule.id}'`;
    const schema = schemas.get(rule.tableId ?? portal.tableId);
    if (!schema) {
      errors.push(`${where} references unknown table '${rule.tableId}'`);
      continue;
    }
    const known = { scalarColumnIds: scalarIds(schema) };
    const { row } = read(where, rule.condition, rootsOf(rule), known);
    if (schema !== target) continue;
    needKnown(`${where}: column`, rule.columns);
    for (const id of row) conditionReadColumns.add(id);
  }
  for (const { id, setCells, visibleWhen } of portal.approvalActions ?? []) {
    needStored(`Approval action '${id}': column`, Object.keys(setCells));
    readShown(`Approval action '${id}'`, visibleWhen);
  }

  const fields = portal.intake?.fields ?? [];
  if (portal.kind === 'intake-form' && fields.length === 0) {
    errors.push('intake-form portals require at least one intake field');
  }
  const ids = fields.map(({ columnId }) => columnId);
  needStored('Intake field', ids);
  const known = { intakeColumnIds: new Set(ids) };
  const edges = fields.map(({ columnId, requiredWhen, visibleWhen }) =>
    Object.entries({ requiredWhen, visibleWhen })
      .flatMap(([name, condition]) => {
        const where = `Intake field '${columnId}' ${name}`;
        return read(where, condition, USER_AND_FORM, known).form;
      })
      .map((id) => ids.indexOf(id))
  );
  for (const at of arrange(edges).cyclic) {
    errors.push(`Cyclic intake condition dependency involving '${ids[at]}'`);
  }
  return errors.length > 0
    ? { errors, ok: false }
    : { conditionReadColumns: [...conditionReadColumns].sort(), ok: true };
}
