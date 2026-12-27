import { canonicalJson } from '../../../internal/engine-kit';
import {
  MAX_CONDITION_DEPTH,
  type RowAutomationActor,
  type RowAutomationErrorCode,
  type RowAutomationRow,
  type RowButtonDefinition,
  type RowCondition,
  type RowScalarValue,
} from './model';

const BLOCKED_KEYS = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'prototype',
  'toLocaleString',
  'toString',
  'valueOf',
]);

/** Returns whether the given input satisfies the blocked automation key check in the row automations, cron, and update-request engine. */
export function isBlockedAutomationKey(key: string): boolean {
  if (!key || key.length > 128) return true;
  if (BLOCKED_KEYS.has(key) || key in Object.prototype) return true;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Returns whether the given input satisfies the valid row scalar value check in the row automations, cron, and update-request engine. */
export function isValidRowScalarValue(value: unknown): value is RowScalarValue {
  if (value === null) return true;
  if (typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string');
  }
  return false;
}

export function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Serializes a JSON-compatible value with deterministic code-unit key ordering for automation hashing and digests. */
export function canonicalAutomationJson(value: unknown): string {
  return canonicalJson(value);
}

/** Normalizes row scalar equality from `a`, `b` for safe handling in the row automations, cron, and update-request engine. */
export function normalizeRowScalarEquality(
  a: RowScalarValue | undefined,
  b: RowScalarValue | undefined
): boolean {
  const left = a === undefined ? null : a;
  const right = b === undefined ? null : b;
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) return false;
    }
    return true;
  }
  return false;
}

function toFiniteNumber(value: RowScalarValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isEmptyScalar(value: RowScalarValue | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** Evaluates row condition from `row`, `condition`, `depth` deterministically in the row automations, cron, and update-request engine. */
export function evaluateRowCondition(
  row: RowAutomationRow,
  condition: RowCondition,
  depth = 0
): boolean {
  if (depth > MAX_CONDITION_DEPTH) return false;
  if ('all' in condition) {
    return condition.all.every((child) =>
      evaluateRowCondition(row, child, depth + 1)
    );
  }
  if ('any' in condition) {
    return condition.any.some((child) =>
      evaluateRowCondition(row, child, depth + 1)
    );
  }
  if (isBlockedAutomationKey(condition.field)) return false;

  const actual: RowScalarValue = Object.hasOwn(row.values, condition.field)
    ? (row.values[condition.field] ?? null)
    : null;
  const expected = condition.value;

  switch (condition.op) {
    case 'empty': {
      return isEmptyScalar(actual);
    }
    case 'notEmpty': {
      return !isEmptyScalar(actual);
    }
    case 'eq': {
      return normalizeRowScalarEquality(actual, expected);
    }
    case 'neq': {
      return !normalizeRowScalarEquality(actual, expected);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const lhs = toFiniteNumber(actual);
      const rhs = toFiniteNumber(expected);
      if (lhs === null || rhs === null) return false;
      if (condition.op === 'gt') return lhs > rhs;
      if (condition.op === 'gte') return lhs >= rhs;
      if (condition.op === 'lt') return lhs < rhs;
      return lhs <= rhs;
    }
    case 'in': {
      if (!Array.isArray(expected)) return false;
      if (Array.isArray(actual)) {
        return actual.some((item) => expected.includes(item));
      }
      return typeof actual === 'string' && expected.includes(actual);
    }
    case 'notIn': {
      if (!Array.isArray(expected)) return true;
      if (Array.isArray(actual)) {
        return actual.every((item) => !expected.includes(item));
      }
      return !(typeof actual === 'string' && expected.includes(actual));
    }
    case 'contains': {
      if (typeof expected !== 'string') return false;
      const needle = expected.toLowerCase();
      if (typeof actual === 'string') {
        return actual.toLowerCase().includes(needle);
      }
      if (Array.isArray(actual)) {
        return actual.some((item) => item.toLowerCase().includes(needle));
      }
      return false;
    }
    default: {
      return false;
    }
  }
}

/** Runs collect row proposers from `row`, `extraRequesterId` within the row automations, cron, and update-request engine. */
export function collectRowProposers(
  row: RowAutomationRow,
  extraRequesterId?: string
): ReadonlySet<string> {
  const proposers = new Set<string>();
  const add = (candidate?: string): void => {
    const trimmed = candidate?.trim();
    if (trimmed) proposers.add(trimmed.toLowerCase());
  };
  add(row.createdBy);
  add(row.lastEditedBy);
  add(extraRequesterId);
  if (row.pendingProposers) {
    for (const proposer of row.pendingProposers) {
      add(proposer);
    }
  }
  return proposers;
}

/** Runs check row approval sod from `input` within the row automations, cron, and update-request engine. */
export function checkRowApprovalSod(
  input: Readonly<{
    actor: RowAutomationActor;
    allowAgentApproval?: boolean;
    enforceDistinctApprover?: boolean;
    requesterId?: string;
    row: RowAutomationRow;
  }>
): Readonly<{ code?: RowAutomationErrorCode; ok: boolean; reason?: string }> {
  const actorId = input.actor.actorId.trim();
  if (!actorId) {
    return {
      code: 'actor-required',
      ok: false,
      reason: 'An authenticated actor is required for approval.',
    };
  }
  if (input.actor.isSystem) {
    return {
      code: 'system-actor-forbidden',
      ok: false,
      reason: 'System actors cannot approve or sign off rows.',
    };
  }
  if (input.actor.isAgent && !input.allowAgentApproval) {
    return {
      code: 'agent-approver-forbidden',
      ok: false,
      reason: 'AI agents cannot approve or sign off rows.',
    };
  }
  if (input.enforceDistinctApprover !== false) {
    const proposers = collectRowProposers(input.row, input.requesterId);
    if (proposers.has(actorId.toLowerCase())) {
      return {
        code: 'self-approval-forbidden',
        ok: false,
        reason: `Actor "${actorId}" contributed to or requested this row and cannot self-approve.`,
      };
    }
  }
  return { ok: true };
}

/** Returns whether the given input satisfies the row button disabled check in the row automations, cron, and update-request engine. */
export function isRowButtonDisabled(
  row: RowAutomationRow,
  button: RowButtonDefinition,
  actor?: Readonly<{
    actorId?: string;
    allowAgentApproval?: boolean;
    isAgent?: boolean;
    isSystem?: boolean;
    roles?: readonly string[];
  }>
): Readonly<{ disabled: boolean; reason?: string }> {
  if (row.locked) {
    return {
      disabled: true,
      reason: row.lockApprovedBy
        ? `Locked after approval by ${row.lockApprovedBy}`
        : row.lockedReason || 'Row is locked',
    };
  }
  if (button.disableIf && evaluateRowCondition(row, button.disableIf)) {
    return { disabled: true, reason: 'Disabled by row condition' };
  }
  if (button.allowedRoles && button.allowedRoles.length > 0 && actor) {
    const actorRoles = actor.roles ?? [];
    const permitted = button.allowedRoles.some((role) =>
      actorRoles.includes(role)
    );
    if (!permitted) {
      return {
        disabled: true,
        reason: `Requires role: ${button.allowedRoles.join(', ')}`,
      };
    }
  }
  const needsApprovalSod =
    button.requiresDistinctApprover === true ||
    button.requiresApproval === true ||
    button.actions.some((step) => step.kind === 'approveAndLock');
  if (needsApprovalSod && actor) {
    const sod = checkRowApprovalSod({
      actor: {
        actorId: actor.actorId ?? '',
        isAgent: actor.isAgent,
        isSystem: actor.isSystem,
        roles: actor.roles,
      },
      allowAgentApproval: actor.allowAgentApproval,
      enforceDistinctApprover: true,
      row,
    });
    if (!sod.ok) {
      return { disabled: true, reason: sod.reason };
    }
  }
  return { disabled: false };
}
