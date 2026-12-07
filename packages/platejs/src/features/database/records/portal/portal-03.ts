import {
  formatFormulaScalar,
  type FormulaLimits,
  type FormulaScalar,
  isBlockedPropertyKey,
} from '../records/records-01';
import {
  DEFAULT_RULE_STEP_LIMIT,
  isSafeScalarValue,
  normalizeCellScalar,
  type PortalActor,
  type PortalConditionRoot,
  type PortalDefinition,
  type PortalIntakeEvaluation,
  type PortalIntakeFieldSpec,
  type PortalIntakeFieldState,
  type PortalProjectionResult,
  validatePortalConditionAst,
} from './portal-01';
import { evaluateConditionBoolean, evaluateTableFlag } from './portal-02';

export function evaluateColumnFlag(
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

/** Evaluates intake form state from `portal`, `actor`, `draftValues`, `limits` deterministically in the edge-safe engine. */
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

export function hasConditionalColumnRule(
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

export const AGGREGATE_FORMULA_RE =
  /\b(?:SUM|AVG|MEAN|MIN|MAX|COUNT|UNIQUE|SUMIF|COUNTIF|XLOOKUP|MATCH|INDEX)\s*\(/i;

export function canActorModifySchema(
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

export function computeTableCanCreate(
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

export interface InternalProjectionContext {
  conditionReadColumns: readonly string[];
  hiddenColumnIds: readonly string[];
  hiddenRowCount: number;
  projection: PortalProjectionResult;
  totalSourceRows: number;
  visibleColumnIds: readonly string[];
}
