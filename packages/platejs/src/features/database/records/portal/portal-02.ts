import {
  type FormulaLimits,
  type FormulaScalar,
  isBlockedPropertyKey,
  isFormulaError,
} from '../records/records-01';
import { evaluateFormulaAst } from '../records/records-05';
import {
  isValidRelationalWorkspaceInput,
  type RelationalColumnDef,
  type RelationalRow,
  type RelationalTableSchema,
  type RelationalWorkspaceInput,
} from '../records/records-09';
import {
  allowedRootsForRule,
  DEFAULT_RULE_STEP_LIMIT,
  isPlainRecord,
  isSafeNonEmptyId,
  isSafeScalarValue,
  isScalarColumn,
  MAX_PORTAL_APPROVAL_ACTIONS,
  MAX_PORTAL_COLUMNS,
  MAX_PORTAL_INTAKE_FIELDS,
  MAX_PORTAL_RULES,
  normalizeCellScalar,
  PERMISSION_FLAGS,
  PORTAL_KINDS,
  type PortalAccessRule,
  type PortalActor,
  type PortalConditionRoot,
  type PortalDefinition,
  type PortalPermissionFlag,
  type PortalRowOwnerMatchKey,
  type PortalRuleScope,
  type PortalWorkspaceValidation,
  RULE_SCOPES,
  validatePortalConditionAst,
} from './portal-01';

/** Returns whether the given input satisfies the valid portal definition check in the edge-safe engine. */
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

/** Validates portal for workspace from `workspace`, `portal`, `limits` against safety and schema rules in the edge-safe engine. */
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

/** Normalizes portal owner identity from `actor`, `matchKey` for safe handling in the edge-safe engine. */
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

export function normalizeOwnerCellToken(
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

/** Returns whether the given input satisfies the portal row owner bypass check in the edge-safe engine. */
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

/** Runs matches portal row owner from `row`, `portal`, `actor` within the edge-safe engine. */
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

export function evaluateConditionBoolean(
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

export function rowToScalarRecord(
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

export function evaluateTableFlag(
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
