/** Discriminated union of 5 row scalar value shapes in the row automations, cron, and update-request engine. */
export type RowScalarValue =
  | boolean
  | number
  | readonly string[]
  | string
  | null;

/** Structured payload carrying `createdBy`, `id`, `lastEditedBy`, `lockApprovedAt`, `lockApprovedBy`, and more for the row automations, cron, and update-request engine. */
export type RowAutomationRow = Readonly<{
  createdBy?: string;
  id: string;
  lastEditedBy?: string;
  lockApprovedAt?: string;
  lockApprovedBy?: string;
  locked?: boolean;
  lockedReason?: string;
  pendingProposers?: readonly string[];
  revision: number;
  values: Readonly<Record<string, RowScalarValue>>;
}>;

/** Allowed row condition operator values ('contains' | 'empty' | 'eq' | 'gt' | 'gte' (11 variants)) in the row automations, cron, and update-request engine. */
export type RowConditionOperator =
  | 'contains'
  | 'empty'
  | 'eq'
  | 'gt'
  | 'gte'
  | 'in'
  | 'lt'
  | 'lte'
  | 'neq'
  | 'notEmpty'
  | 'notIn';

/** Structured payload carrying `field`, `op`, `value` for the row automations, cron, and update-request engine. */
export type RowFieldCondition = Readonly<{
  field: string;
  op: RowConditionOperator;
  value?: RowScalarValue;
}>;

/** Discriminated union of 3 row condition shapes in the row automations, cron, and update-request engine. */
export type RowCondition =
  | Readonly<{ all: readonly RowCondition[] }>
  | Readonly<{ any: readonly RowCondition[] }>
  | RowFieldCondition;

/** Discriminated union of 5 row action step shapes in the row automations, cron, and update-request engine. */
export type RowActionStep =
  | Readonly<{
      kind: 'approveAndLock';
      patch?: Readonly<Record<string, RowScalarValue>>;
      reason?: string;
    }>
  | Readonly<{
      kind: 'lockRow';
      reason?: string;
    }>
  | Readonly<{
      allowDecision?: boolean;
      editableFields: readonly string[];
      kind: 'requestUpdate';
      message?: string;
      recipientEmail?: string;
      recipientField?: string;
      ttlSec?: number;
      visibleFields?: readonly string[];
    }>
  | Readonly<{
      kind: 'setFields';
      patch: Readonly<Record<string, RowScalarValue>>;
    }>
  | Readonly<{
      eventType: string;
      includeFields?: readonly string[];
      kind: 'webhook';
      url: string;
    }>;

/** Allowed row button variant values ('default' | 'destructive' | 'outline' | 'secondary') in the row automations, cron, and update-request engine. */
export type RowButtonVariant =
  | 'default'
  | 'destructive'
  | 'outline'
  | 'secondary';

/** Structured payload carrying `actions`, `allowedRoles`, `confirmMessage`, `disableIf`, `id`, and more for the row automations, cron, and update-request engine. */
export type RowButtonDefinition = Readonly<{
  actions: readonly RowActionStep[];
  allowedRoles?: readonly string[];
  confirmMessage?: string;
  disableIf?: RowCondition;
  id: string;
  label: string;
  requiresApproval?: boolean;
  requiresDistinctApprover?: boolean;
  variant?: RowButtonVariant;
}>;

/** Discriminated union of 4 row automation trigger shapes in the row automations, cron, and update-request engine. */
export type RowAutomationTrigger =
  | Readonly<{ buttonId: string; kind: 'button' }>
  | Readonly<{ fields: readonly string[]; kind: 'fieldChange' }>
  | Readonly<{ cron: string; filter?: RowCondition; kind: 'schedule' }>
  | Readonly<{
      field: string;
      from?: readonly RowScalarValue[];
      kind: 'statusChange';
      to: readonly RowScalarValue[];
    }>;

/** Structured payload carrying `actions`, `enabled`, `id`, `maxDepth`, `name`, and more for the row automations, cron, and update-request engine. */
export type RowAutomationRule = Readonly<{
  actions: readonly RowActionStep[];
  enabled: boolean;
  id: string;
  maxDepth?: number;
  name: string;
  trigger: RowAutomationTrigger;
  when?: RowCondition;
}>;

/** Structured payload carrying `actorId`, `isAgent`, `isSystem`, `roles` for the row automations, cron, and update-request engine. */
export type RowAutomationActor = Readonly<{
  actorId: string;
  isAgent?: boolean;
  isSystem?: boolean;
  roles?: readonly string[];
}>;

/** Allowed row update request status values ('approved' | 'declined' | 'expired' | 'pending' | 'revoked' | 'submitted') in the row automations, cron, and update-request engine. */
export type RowUpdateRequestStatus =
  | 'approved'
  | 'declined'
  | 'expired'
  | 'pending'
  | 'revoked'
  | 'submitted';

/** Allowed row update request decision values ('approve' | 'decline') in the row automations, cron, and update-request engine. */
export type RowUpdateRequestDecision = 'approve' | 'decline';

/** Structured payload carrying `allowDecision`, `createdAt`, `decision`, `editableFields`, `expiresAt`, and more for the row automations, cron, and update-request engine. */
export type RowUpdateRequest = Readonly<{
  allowDecision: boolean;
  createdAt: string;
  decision?: RowUpdateRequestDecision;
  editableFields: readonly string[];
  expiresAt: string;
  fieldDigest: string;
  message?: string;
  recipientEmail: string;
  requestId: string;
  requesterId: string;
  rowId: string;
  rowRevision: number;
  status: RowUpdateRequestStatus;
  submittedAt?: string;
  submittedBy?: string;
  submittedPatch?: Readonly<Record<string, RowScalarValue>>;
  tableId: string;
  visibleFields: readonly string[];
}>;

/** Structured payload carrying `allowDecision`, `editableFields`, `editableValues`, `expiresAt`, `fieldDigest`, and more for the row automations, cron, and update-request engine. */
export type ProjectedUpdateRequestView = Readonly<{
  allowDecision: boolean;
  editableFields: readonly string[];
  editableValues: Readonly<Record<string, RowScalarValue>>;
  expiresAt: string;
  fieldDigest: string;
  message?: string;
  recipientEmail: string;
  requestId: string;
  rowId: string;
  rowRevision: number;
  status: RowUpdateRequestStatus;
  tableId: string;
  visibleFields: readonly string[];
  visibleValues: Readonly<Record<string, RowScalarValue>>;
}>;

/** Structured payload carrying `correlationId`, `eventId`, `eventType`, `hopDepth`, `maxHopDepth`, and more for the row automations, cron, and update-request engine. */
export type PlannedWebhookDispatch = Readonly<{
  correlationId: string;
  eventId: string;
  eventType: string;
  hopDepth: number;
  maxHopDepth: number;
  payload: Readonly<Record<string, RowScalarValue>>;
  rowId: string;
  ruleId?: string;
  tableId: string;
  url: string;
  visitedRuleRows: readonly string[];
}>;

/** Allowed row automation run status values ('blocked' | 'executed' | 'loop-capped' | 'replayed') in the row automations, cron, and update-request engine. */
export type RowAutomationRunStatus =
  | 'blocked'
  | 'executed'
  | 'loop-capped'
  | 'replayed';

/** Structured payload carrying `actorId`, `actorIsAgent`, `buttonId`, `changedFields`, `correlationId`, and more for the row automations, cron, and update-request engine. */
export type RowAutomationRunRecord = Readonly<{
  actorId: string;
  actorIsAgent?: boolean;
  buttonId?: string;
  changedFields: readonly string[];
  correlationId: string;
  createdUpdateRequestId?: string;
  hopDepth: number;
  idempotencyKey: string;
  reason?: string;
  requestId?: string;
  rowId: string;
  ruleId?: string;
  runId: string;
  status: RowAutomationRunStatus;
  tableId: string;
  timestamp: string;
  triggerKind:
    | 'button'
    | 'fieldChange'
    | 'schedule'
    | 'statusChange'
    | 'unlock'
    | 'updateRequest';
  webhookCount: number;
}>;

/** Allowed row automation error code values ('actor-required' | 'agent-approver-forbidden' | 'button-disabled' | 'button-not-found' | 'cron-invalid' (23 variants)) in the row automations, cron, and update-request engine. */
export type RowAutomationErrorCode =
  | 'actor-required'
  | 'agent-approver-forbidden'
  | 'button-disabled'
  | 'button-not-found'
  | 'cron-invalid'
  | 'duplicate-unlock-approver'
  | 'field-forbidden'
  | 'idempotency-replayed'
  | 'invalid-patch'
  | 'loop-depth-exceeded'
  | 'recipient-invalid'
  | 'role-not-authorized'
  | 'row-approved-locked'
  | 'row-not-locked'
  | 'rule-cycle-detected'
  | 'self-approval-forbidden'
  | 'step-limit-exceeded'
  | 'system-actor-forbidden'
  | 'update-request-already-consumed'
  | 'update-request-decision-forbidden'
  | 'update-request-expired'
  | 'update-request-field-forbidden'
  | 'update-request-revision-drift';

/** Structured payload carrying `code`, `createdUpdateRequests`, `ok`, `pendingWebhooks`, `reason`, and more for the row automations, cron, and update-request engine. */
export type RowAutomationExecutionResult = Readonly<{
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  row: RowAutomationRow;
  runs: readonly RowAutomationRunRecord[];
}>;

/** Structured payload carrying `code`, `createdUpdateRequests`, `ok`, `pendingWebhooks`, `reason`, and more for the row automations, cron, and update-request engine. */
export type RowUpdateRequestSubmissionResult = Readonly<{
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  request: RowUpdateRequest;
  row: RowAutomationRow;
  runs: readonly RowAutomationRunRecord[];
}>;

/** Structured payload carrying `daysOfMonth`, `daysOfWeek`, `domWildcard`, `dowWildcard`, `expression`, and more for the row automations, cron, and update-request engine. */
export type ParsedCronExpression = Readonly<{
  daysOfMonth: ReadonlySet<number>;
  daysOfWeek: ReadonlySet<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
  expression: string;
  hours: ReadonlySet<number>;
  minutes: ReadonlySet<number>;
  months: ReadonlySet<number>;
}>;

/** Structured payload carrying `actor`, `allowAgentApproval`, `button`, `completedIdempotencyKeys`, `correlationId`, and more for the row automations, cron, and update-request engine. */
export type ExecuteRowButtonInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  button: RowButtonDefinition;
  completedIdempotencyKeys?: ReadonlySet<string>;
  correlationId?: string;
  hopDepth?: number;
  idempotencyKey?: string;
  maxHops?: number;
  nowMs: number;
  row: RowAutomationRow;
  rules?: readonly RowAutomationRule[];
  tableId: string;
  visitedRuleRows?: readonly string[];
}>;

/** Structured payload carrying `actor`, `afterRow`, `beforeRow`, `completedIdempotencyKeys`, `correlationId`, and more for the row automations, cron, and update-request engine. */
export type EvaluateRowTriggersInput = Readonly<{
  actor: RowAutomationActor;
  afterRow: RowAutomationRow;
  beforeRow: RowAutomationRow;
  completedIdempotencyKeys?: ReadonlySet<string>;
  correlationId?: string;
  hopDepth?: number;
  maxHops?: number;
  nowMs: number;
  rules: readonly RowAutomationRule[];
  tableId: string;
  visitedRuleRows?: readonly string[];
}>;

/** Structured payload carrying `allowDecision`, `editableFields`, `message`, `nowMs`, `recipientEmail`, and more for the row automations, cron, and update-request engine. */
export type CreateRowUpdateRequestInput = Readonly<{
  allowDecision?: boolean;
  editableFields: readonly string[];
  message?: string;
  nowMs: number;
  recipientEmail: string;
  requestId?: string;
  requesterId: string;
  row: RowAutomationRow;
  tableId: string;
  ttlSec?: number;
  visibleFields?: readonly string[];
}>;

/** Structured payload carrying `actor`, `allowAgentApproval`, `completedIdempotencyKeys`, `decision`, `enforceDistinctApprover`, and more for the row automations, cron, and update-request engine. */
export type SubmitRowUpdateRequestInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  completedIdempotencyKeys?: ReadonlySet<string>;
  decision?: RowUpdateRequestDecision;
  enforceDistinctApprover?: boolean;
  idempotencyKey?: string;
  maxHops?: number;
  nowMs: number;
  patch: Readonly<Record<string, RowScalarValue>>;
  request: RowUpdateRequest;
  row: RowAutomationRow;
  rules?: readonly RowAutomationRule[];
}>;

/** Structured payload carrying `actor`, `allowAgentApproval`, `nowMs`, `reason`, `row`, and more for the row automations, cron, and update-request engine. */
export type UnlockApprovedRowInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  nowMs: number;
  reason?: string;
  row: RowAutomationRow;
  tableId: string;
}>;

/** Structured payload carrying `afterMs`, `completedSlotRowKeys`, `maxHops`, `maxRowsPerTick`, `maxSlotsPerRule`, and more for the row automations, cron, and update-request engine. */
export type EvaluateCronRulesInput = Readonly<{
  afterMs: number;
  completedSlotRowKeys?: ReadonlySet<string>;
  maxHops?: number;
  maxRowsPerTick?: number;
  maxSlotsPerRule?: number;
  nowMs: number;
  rows: readonly RowAutomationRow[];
  rules: readonly RowAutomationRule[];
  tableId: string;
}>;

/** Structured payload carrying `createdUpdateRequests`, `dueSlotsByRule`, `executedCount`, `pendingWebhooks`, `rows`, and more for the row automations, cron, and update-request engine. */
export type CronEvaluationResult = Readonly<{
  createdUpdateRequests: readonly RowUpdateRequest[];
  dueSlotsByRule: Readonly<Record<string, readonly string[]>>;
  executedCount: number;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  rows: readonly RowAutomationRow[];
  runs: readonly RowAutomationRunRecord[];
  skippedIdempotentCount: number;
}>;

/** Default max cascade hops (4) used when callers omit an override in the row automations, cron, and update-request engine. */
export const DEFAULT_MAX_CASCADE_HOPS = 4;

/** Upper safety cap on cascade hops (10) in the row automations, cron, and update-request engine. */
export const HARD_MAX_CASCADE_HOPS = 10;

/** Upper safety cap on actions per rule (25) in the row automations, cron, and update-request engine. */
export const MAX_ACTIONS_PER_RULE = 25;

/** Upper safety cap on rules per table (50) in the row automations, cron, and update-request engine. */
export const MAX_RULES_PER_TABLE = 50;

/** Upper safety cap on condition depth (8) in the row automations, cron, and update-request engine. */
export const MAX_CONDITION_DEPTH = 8;

/** Upper safety cap on cron list items (64) in the row automations, cron, and update-request engine. */
export const MAX_CRON_LIST_ITEMS = 64;

/** Upper safety cap on cron lookback minutes (7 * 24 * 60) in the row automations, cron, and update-request engine. */
export const MAX_CRON_LOOKBACK_MINUTES = 7 * 24 * 60;

/** Default update request ttl sec (7 * 24 * 60 * 60) used when callers omit an override in the row automations, cron, and update-request engine. */
export const DEFAULT_UPDATE_REQUEST_TTL_SEC = 7 * 24 * 60 * 60;

/** Upper safety cap on update request ttl sec (30 * 24 * 60 * 60) in the row automations, cron, and update-request engine. */
export const MAX_UPDATE_REQUEST_TTL_SEC = 30 * 24 * 60 * 60;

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

// Leap-year max days per month (1..12) to reject static impossible dates such as Feb 30 or Apr 31.
export const MAX_DAYS_PER_MONTH: readonly number[] = [
  0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];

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
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalAutomationJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort(compareCodeUnit);
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalAutomationJson(obj[key])}`)
    .join(',')}}`;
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

function parseStrictUnsignedInt(token: string): number | null {
  if (!/^\d+$/.test(token)) return null;
  const parsed = Number(token);
  if (!Number.isSafeInteger(parsed)) return null;
  return parsed;
}

export function parseCronField(
  raw: string,
  min: number,
  max: number,
  isDow = false
): ReadonlySet<number> | null {
  if (!raw || raw.length > 256) return null;
  const parts = raw.split(',');
  if (parts.length === 0 || parts.length > MAX_CRON_LIST_ITEMS) return null;

  const result = new Set<number>();

  for (const part of parts) {
    if (!part) return null;
    const slashParts = part.split('/');
    if (slashParts.length > 2) return null;

    const rangePart = slashParts[0] ?? '';
    let step = 1;
    if (slashParts.length === 2) {
      const parsedStep = parseStrictUnsignedInt(slashParts[1] ?? '');
      const maxStep = isDow ? 7 : max - min + 1;
      if (parsedStep === null || parsedStep <= 0 || parsedStep > maxStep) {
        return null;
      }
      step = parsedStep;
    }

    let start: number;
    let end: number;

    if (rangePart === '*') {
      start = min;
      end = isDow ? 6 : max;
    } else if (rangePart.includes('-')) {
      const bounds = rangePart.split('-');
      if (bounds.length !== 2) return null;
      const parsedStart = parseStrictUnsignedInt(bounds[0] ?? '');
      const parsedEnd = parseStrictUnsignedInt(bounds[1] ?? '');
      if (
        parsedStart === null ||
        parsedEnd === null ||
        parsedStart < min ||
        parsedEnd > max ||
        parsedStart > parsedEnd
      ) {
        return null;
      }
      start = parsedStart;
      end = parsedEnd;
    } else {
      const single = parseStrictUnsignedInt(rangePart);
      if (single === null || single < min || single > max) return null;
      if (slashParts.length === 2) {
        // Vixie cron rejects ambiguous single-value step expressions without an explicit range unless explicitly bounded.
        return null;
      }
      start = single;
      end = single;
    }

    for (let value = start; value <= end; value += step) {
      result.add(isDow && value === 7 ? 0 : value);
    }
  }

  return result.size > 0 ? result : null;
}
