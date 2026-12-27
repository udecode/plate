import { evaluateFormulaAst } from '../records/evaluate';
import type {
  RelationalRow,
  RelationalTableSchema,
} from '../records/relations';
import {
  isBlockedPropertyKey,
  isFormulaError,
  type FormulaLimits,
  type FormulaScalar,
} from '../records/scalars';
import {
  DEFAULT_RULE_STEP_LIMIT,
  isScalarColumn,
  normalizeCellScalar,
  validatePortalConditionAst,
} from './conditions';
import type {
  PortalActor,
  PortalConditionRoot,
  PortalDefinition,
  PortalPermissionFlag,
  PortalRowOwnerMatchKey,
  PortalRuleScope,
} from './model';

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
