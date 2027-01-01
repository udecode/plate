/** One cell of a row, as JSON holds it. */
export type RowScalarValue =
  | boolean
  | number
  | readonly string[]
  | string
  | null;

/** Field names with the value that each one gets or has. */
type RowValues = Readonly<Record<string, RowScalarValue>>;

/** A row with its revision, its approval lock and the people who wrote to it. */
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
  values: RowValues;
}>;

/** How a condition compares a field. */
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

/** Compares one field with one value. */
export type RowFieldCondition = Readonly<{
  field: string;
  op: RowConditionOperator;
  value?: RowScalarValue;
}>;

/** A test on a row: one field, or groups of tests up to eight levels deep. */
export type RowCondition =
  | Readonly<{ all: readonly RowCondition[] }>
  | Readonly<{ any: readonly RowCondition[] }>
  | RowFieldCondition;

/** One thing that a button or a rule does. Only a button can use `approveAndLock`. */
export type RowActionStep =
  | Readonly<{ kind: 'approveAndLock'; patch?: RowValues; reason?: string }>
  | Readonly<{ kind: 'lockRow'; reason?: string }>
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
  | Readonly<{ kind: 'setFields'; patch: RowValues }>
  | Readonly<{
      eventType: string;
      includeFields?: readonly string[];
      kind: 'webhook';
      url: string;
    }>;

/** The look of a row button. */
export type RowButtonVariant =
  | 'default'
  | 'destructive'
  | 'outline'
  | 'secondary';

/** A button on a row, with the actions it runs and who can press it. */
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

/** What starts a rule. */
export type RowAutomationTrigger =
  | Readonly<{ buttonId: string; kind: 'button' }>
  | Readonly<{ cron: string; filter?: RowCondition; kind: 'schedule' }>
  | Readonly<{ fields: readonly string[]; kind: 'fieldChange' }>
  | Readonly<{
      field: string;
      from?: readonly RowScalarValue[];
      kind: 'statusChange';
      to: readonly RowScalarValue[];
    }>;

/** An event, a condition and the actions that follow when both hold. */
export type RowAutomationRule = Readonly<{
  actions: readonly RowActionStep[];
  enabled: boolean;
  id: string;
  maxDepth?: number;
  name: string;
  trigger: RowAutomationTrigger;
  when?: RowCondition;
}>;

/** Who acts on a row. An agent and the system can never approve on their own. */
export type RowAutomationActor = Readonly<{
  actorId: string;
  isAgent?: boolean;
  isSystem?: boolean;
  roles?: readonly string[];
}>;

/** Where an update request stands. Only a `pending` one can be answered. */
export type RowUpdateRequestStatus =
  | 'approved'
  | 'declined'
  | 'expired'
  | 'pending'
  | 'revoked'
  | 'submitted';

/** The answer to a request that asks for an approval. */
export type RowUpdateRequestDecision = 'approve' | 'decline';

/** Asks one person to fill in some fields of one row, and to approve it when `allowDecision` is set. */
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
  submittedPatch?: RowValues;
  tableId: string;
  visibleFields: readonly string[];
}>;

/** What the recipient of an update request may see. It has no requester and no other field of the row. */
export type ProjectedUpdateRequestView = Readonly<
  Omit<
    RowUpdateRequest,
    | 'createdAt'
    | 'decision'
    | 'requesterId'
    | 'submittedAt'
    | 'submittedBy'
    | 'submittedPatch'
  > & { editableValues: RowValues; visibleValues: RowValues }
>;

/** A webhook to send. `hopDepth` and `visitedRuleRows` come back with the answer, so a loop through another service stops. */
export type PlannedWebhookDispatch = Readonly<{
  correlationId: string;
  eventId: string;
  eventType: string;
  hopDepth: number;
  maxHopDepth: number;
  payload: RowValues;
  rowId: string;
  ruleId?: string;
  tableId: string;
  url: string;
  visitedRuleRows: readonly string[];
}>;

/** How a run ended. */
export type RowAutomationRunStatus =
  | 'blocked'
  | 'executed'
  | 'loop-capped'
  | 'replayed';

/** The audit entry of one run, also when it was refused. */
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
  triggerKind: RowAutomationTrigger['kind'] | 'unlock' | 'updateRequest';
  webhookCount: number;
}>;

/** Why an automation did not do what somebody asked. */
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

/** The row after an automation, with what the caller still has to store and send. */
export type RowAutomationExecutionResult = Readonly<{
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  row: RowAutomationRow;
  runs: readonly RowAutomationRunRecord[];
}>;

/** The result of an answer, with the request as it stands after it. */
export type RowUpdateRequestSubmissionResult = RowAutomationExecutionResult &
  Readonly<{ request: RowUpdateRequest }>;

/** A cron expression as the values that each of its fields lets through. */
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

/** Where a change comes from. A chain that started somewhere else passes its own values on. */
type CascadeInput = Readonly<{
  actor: RowAutomationActor;
  completedIdempotencyKeys?: ReadonlySet<string>;
  correlationId?: string;
  hopDepth?: number;
  maxHops?: number;
  nowMs: number;
  tableId: string;
  visitedRuleRows?: readonly string[];
}>;

/** A press of a button on a row. `rules` are the ones that the change can set off. */
export type ExecuteRowButtonInput = CascadeInput &
  Readonly<{
    allowAgentApproval?: boolean;
    button: RowButtonDefinition;
    idempotencyKey?: string;
    row: RowAutomationRow;
    rules?: readonly RowAutomationRule[];
  }>;

/** A change to a row, and the rules that it can set off. */
export type EvaluateRowTriggersInput = CascadeInput &
  Readonly<{
    afterRow: RowAutomationRow;
    beforeRow: RowAutomationRow;
    rules: readonly RowAutomationRule[];
  }>;

/** What somebody asks for, from whom, and for how long the link works. */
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

/** An answer to an update request, with the live row to check it against. */
export type SubmitRowUpdateRequestInput = Pick<
  CascadeInput,
  'actor' | 'completedIdempotencyKeys' | 'maxHops' | 'nowMs'
> &
  Readonly<{
    allowAgentApproval?: boolean;
    decision?: RowUpdateRequestDecision;
    enforceDistinctApprover?: boolean;
    idempotencyKey?: string;
    patch: RowValues;
    request: RowUpdateRequest;
    row: RowAutomationRow;
    rules?: readonly RowAutomationRule[];
  }>;

/** A second person who takes the approval lock off a row. */
export type UnlockApprovedRowInput = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  nowMs: number;
  reason?: string;
  row: RowAutomationRow;
  tableId: string;
}>;

/** One tick of the scheduler. It covers every minute after `afterMs`, up to `nowMs`. */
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

/** All rows after one tick, with what the caller still has to store and send. */
export type CronEvaluationResult = Pick<
  RowAutomationExecutionResult,
  'createdUpdateRequests' | 'pendingWebhooks' | 'runs'
> &
  Readonly<{
    dueSlotsByRule: Readonly<Record<string, readonly string[]>>;
    executedCount: number;
    rows: readonly RowAutomationRow[];
    skippedIdempotentCount: number;
  }>;

/** How many rounds of rules one change can set off when the caller gives no number. */
export const DEFAULT_MAX_CASCADE_HOPS = 4;
/** The most rounds that a caller can ask for. */
export const HARD_MAX_CASCADE_HOPS = 10;
/** The most actions in one rule or button. More of them refuse the run. */
export const MAX_ACTIONS_PER_RULE = 25;
/** The most rules that a table runs. The ones after it do nothing. */
export const MAX_RULES_PER_TABLE = 50;
/** How deep groups of conditions can go. A deeper one never holds. */
export const MAX_CONDITION_DEPTH = 8;
/** The most parts in one list of a cron field. */
export const MAX_CRON_LIST_ITEMS = 64;
/** How far back a late tick looks for minutes that it missed: seven days. */
export const MAX_CRON_LOOKBACK_MINUTES = 7 * 24 * 60;
/** How long an update request stays open when the caller gives no time: seven days. */
export const DEFAULT_UPDATE_REQUEST_TTL_SEC = 7 * 24 * 60 * 60;
/** The longest that an update request can stay open: 30 days. */
export const MAX_UPDATE_REQUEST_TTL_SEC = 30 * 24 * 60 * 60;
