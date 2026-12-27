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
