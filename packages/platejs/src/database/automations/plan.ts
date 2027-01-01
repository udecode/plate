import { type Refusal, refuseApproval } from './approval';
import {
  cellOf,
  evaluateRowCondition,
  isBlockedAutomationKey,
  isValidRowScalarValue,
  normalizeRowScalarEquality,
} from './conditions';
import {
  DEFAULT_MAX_CASCADE_HOPS,
  type ExecuteRowButtonInput,
  HARD_MAX_CASCADE_HOPS,
  MAX_ACTIONS_PER_RULE,
  type PlannedWebhookDispatch,
  type RowActionStep,
  type RowAutomationActor,
  type RowAutomationRow,
  type RowAutomationRule,
  type RowAutomationRunRecord,
  type RowScalarValue,
  type RowUpdateRequest,
} from './model';
import {
  createRowUpdateRequest,
  fieldNames,
  mintId,
  pickCells,
} from './requests';

/** Where a run comes from. It travels with each webhook, so a chain of rules ends before it comes back to itself. */
type CausalEnvelope = Readonly<{
  correlationId: string;
  hopCount: number;
  idempotencyKey: string;
  maxHops: number;
  /** One link for each rule that ran, which names the rule and its row. */
  originRuleChain: readonly string[];
}>;

/** All that a plan reads. It changes none of it. */
export type PlanContext = Readonly<{
  actor: RowAutomationActor;
  allowAgentApproval?: boolean;
  completed?: ReadonlySet<string>;
  envelope: CausalEnvelope;
  nowMs: number;
  row: RowAutomationRow;
  source: Pick<
    RowAutomationRunRecord,
    'buttonId' | 'requestId' | 'ruleId' | 'triggerKind'
  >;
  tableId: string;
}>;

/** The row before and after the change that rules answer to. */
type RowDelta = Readonly<{ after: RowAutomationRow; before: RowAutomationRow }>;

/** One thing for the shell to do. A plan is a list of them, and a refused plan has no `write`, `request` or `webhook`. */
export type EffectPlan =
  | Readonly<{ dispatch: PlannedWebhookDispatch; kind: 'webhook' }>
  | Readonly<{ kind: 'enter'; link: string }>
  | Readonly<{ kind: 'log'; run: RowAutomationRunRecord }>
  | Readonly<{ kind: 'refuse'; refusal: Refusal }>
  | Readonly<{ kind: 'request'; request: RowUpdateRequest }>
  | Readonly<{ kind: 'write'; row: RowAutomationRow }>;

const clampHops = (asked = Number.NaN): number =>
  Number.isFinite(asked)
    ? Math.max(1, Math.min(HARD_MAX_CASCADE_HOPS, Math.floor(asked)))
    : DEFAULT_MAX_CASCADE_HOPS;

/** Puts a call in its chain. `correlation` names the chain when the call starts a new one. */
export function contextOf(
  input: Omit<ExecuteRowButtonInput, 'button' | 'idempotencyKey' | 'rules'>,
  idempotencyKey: string,
  origin: Readonly<{
    correlation: readonly unknown[];
    source: PlanContext['source'];
  }>
): PlanContext {
  return {
    actor: input.actor,
    allowAgentApproval: input.allowAgentApproval,
    completed: input.completedIdempotencyKeys,
    envelope: {
      correlationId:
        input.correlationId?.trim() || mintId('corr', origin.correlation),
      hopCount: Math.max(0, Math.floor(input.hopDepth ?? 0)),
      idempotencyKey,
      maxHops: clampHops(input.maxHops),
      originRuleChain: input.visitedRuleRows ?? [],
    },
    nowMs: input.nowMs,
    row: input.row,
    source: origin.source,
    tableId: input.tableId,
  };
}

/** The audit entry of a run. */
export function logRun(
  context: PlanContext,
  entry: Pick<RowAutomationRunRecord, 'runId' | 'status'> &
    Partial<RowAutomationRunRecord>
): EffectPlan {
  const { actor, envelope, nowMs, row, source, tableId } = context;
  return {
    kind: 'log',
    run: {
      actorId: actor.actorId,
      actorIsAgent: actor.isAgent,
      changedFields: [],
      correlationId: envelope.correlationId,
      hopDepth: envelope.hopCount,
      idempotencyKey: envelope.idempotencyKey,
      rowId: row.id,
      tableId,
      timestamp: new Date(nowMs).toISOString(),
      webhookCount: 0,
      ...source,
      ...entry,
    },
  };
}
/** Does nothing except to say why. */
export const planRefusal = (
  context: PlanContext,
  refusal: Refusal,
  entry: Pick<RowAutomationRunRecord, 'runId'> & Partial<RowAutomationRunRecord>
): readonly EffectPlan[] => [
  { kind: 'refuse', refusal },
  logRun(context, { reason: refusal.reason, status: 'blocked', ...entry }),
];

/** The cells of a row with a patch over them, and the names of those that it changes. */
export function patchCells(
  row: RowAutomationRow,
  patch: RowAutomationRow['values']
):
  | Refusal
  | Readonly<
      Record<'patch' | 'values', RowAutomationRow['values']> & {
        changed: readonly string[];
      }
    > {
  const copy: Record<string, RowScalarValue> = {};
  for (const [field, value] of Object.entries(patch)) {
    const isBlocked = isBlockedAutomationKey(field);
    if (isBlocked || !isValidRowScalarValue(value)) {
      const reason = isBlocked
        ? `Blocked field key "${field}".`
        : `Unsupported scalar value for field "${field}".`;
      return { code: 'invalid-patch', reason };
    }
    copy[field] = Array.isArray(value) ? [...value] : value;
  }
  return {
    changed: Object.keys(copy).filter(
      (field) => !normalizeRowScalarEquality(row.values[field], copy[field])
    ),
    patch: copy,
    values: { ...row.values, ...copy },
  };
}

/** The row after somebody wrote to it. Everyone who did stays a proposer, also when the system writes after them. */
export function editedRow(
  row: RowAutomationRow,
  actor: RowAutomationActor,
  values: RowAutomationRow['values']
): RowAutomationRow {
  const proposers = new Set(row.pendingProposers);
  const actorId = actor.actorId.trim();
  if (!actor.isSystem && actorId) proposers.add(actorId);
  return {
    ...row,
    lastEditedBy: actor.isSystem ? row.lastEditedBy : actor.actorId,
    pendingProposers: [...proposers].sort(),
    revision: row.revision + 1,
    values,
  };
}
/** The row after an approval, which locks it. */
export const approvedRow = (
  row: RowAutomationRow,
  { actor, nowMs }: Pick<PlanContext, 'actor' | 'nowMs'>,
  lockedReason: string,
  values: RowAutomationRow['values']
): RowAutomationRow => ({
  ...row,
  lockApprovedAt: new Date(nowMs).toISOString(),
  lockApprovedBy: actor.actorId,
  locked: true,
  lockedReason,
  revision: row.revision + 1,
  values,
});

type StepPlan = Readonly<{
  changed?: readonly string[];
  effect?: EffectPlan;
  row?: RowAutomationRow;
}>;
const locked = (reason: string): Refusal => ({
  code: 'row-approved-locked',
  reason,
});

function planApproval(
  step: Extract<RowActionStep, { kind: 'approveAndLock' }>,
  context: PlanContext
): Refusal | StepPlan {
  const { row, source } = context;
  if (source.triggerKind !== 'button') {
    return {
      code: 'system-actor-forbidden',
      reason: 'Automated rules and schedules cannot execute approveAndLock.',
    };
  }
  if (row.locked) return locked('Row is already approved and locked.');
  const refusal = refuseApproval(context);
  if (refusal) return refusal;
  const patch = patchCells(row, step.patch ?? {});
  if ('code' in patch) return patch;
  const other = patch.changed.find((field) => field !== 'status');
  if (other !== undefined) {
    return {
      code: 'self-approval-forbidden',
      reason: `Approver cannot modify non-status field "${other}" while approving and locking a row.`,
    };
  }
  const reason = step.reason ?? 'Approved and locked';
  return {
    changed: patch.changed,
    row: approvedRow(row, context, reason, patch.values),
  };
}

function planRequest(
  step: Extract<RowActionStep, { kind: 'requestUpdate' }>,
  { actor, nowMs, row, tableId }: PlanContext
): Refusal | StepPlan {
  const { recipientField = '' } = step;
  const recipient = isBlockedAutomationKey(recipientField)
    ? null
    : cellOf(row, recipientField);
  const { code, reason, request } = createRowUpdateRequest({
    allowDecision: step.allowDecision,
    editableFields: step.editableFields,
    message: step.message,
    nowMs,
    recipientEmail:
      (typeof recipient === 'string' && recipient.trim()) ||
      (step.recipientEmail ?? ''),
    requesterId: actor.actorId,
    row,
    tableId,
    ttlSec: step.ttlSec,
    visibleFields: step.visibleFields,
  });
  return request
    ? { effect: { kind: 'request', request } }
    : { code: code ?? 'recipient-invalid', reason: reason ?? '' };
}

function planWebhook(
  step: Extract<RowActionStep, { kind: 'webhook' }>,
  { envelope, nowMs, row, source, tableId }: PlanContext,
  eventKey: readonly unknown[]
): StepPlan {
  const fields = step.includeFields
    ? fieldNames(step.includeFields)
    : Object.keys(row.values).sort();
  const { eventType, url } = step;
  const dispatch: PlannedWebhookDispatch = {
    correlationId: envelope.correlationId,
    eventId: mintId('evt', [...eventKey, eventType, url, nowMs], 24),
    eventType,
    hopDepth: envelope.hopCount + 1,
    maxHopDepth: envelope.maxHops,
    payload: pickCells(row, fields),
    rowId: row.id,
    ruleId: source.ruleId,
    tableId,
    url,
    visitedRuleRows: envelope.originRuleChain,
  };
  return { effect: { dispatch, kind: 'webhook' } };
}

function planStep(
  step: RowActionStep,
  context: PlanContext,
  eventKey: readonly unknown[]
): Refusal | StepPlan {
  const { actor, row } = context;
  if (step.kind === 'approveAndLock') return planApproval(step, context);
  if (step.kind === 'requestUpdate') return planRequest(step, context);
  if (step.kind === 'webhook') return planWebhook(step, context, eventKey);
  if (step.kind === 'lockRow') {
    if (row.locked) return locked('Row is already locked.');
    const lockedReason =
      step.reason ?? row.lockedReason ?? 'Locked by automation';
    const revision = row.revision + 1;
    return { row: { ...row, locked: true, lockedReason, revision } };
  }
  if (step.kind !== 'setFields') return {};
  if (row.locked) return locked('Row is locked and cannot be modified.');
  const patch = patchCells(row, step.patch);
  return 'code' in patch
    ? patch
    : { changed: patch.changed, row: editedRow(row, actor, patch.values) };
}

/** Plans a list of actions as one unit. When one of them is refused, none of them happens. */
export function planActions(
  actions: readonly RowActionStep[],
  context: PlanContext
): readonly EffectPlan[] {
  const { envelope, source, tableId } = context;
  const runId = mintId('run', [
    tableId,
    context.row.id,
    envelope.correlationId,
    envelope.hopCount,
    source.ruleId ?? source.buttonId ?? source.triggerKind,
    envelope.idempotencyKey,
  ]);
  if (actions.length > MAX_ACTIONS_PER_RULE) {
    const reason = `Action step count exceeds maximum of ${MAX_ACTIONS_PER_RULE}.`;
    return planRefusal(
      context,
      { code: 'step-limit-exceeded', reason },
      { runId }
    );
  }
  let { row } = context;
  const changed = new Set<string>();
  const effects: EffectPlan[] = [];
  for (const [at, step] of actions.entries()) {
    const next = planStep(step, { ...context, row }, [runId, at]);
    if ('code' in next) return planRefusal(context, next, { runId });
    for (const field of next.changed ?? []) changed.add(field);
    if (next.effect) effects.push(next.effect);
    row = next.row ?? row;
  }
  const changedFields = [...changed].sort();
  const request = effects.find((effect) => effect.kind === 'request');
  const done = logRun(context, {
    changedFields,
    createdUpdateRequestId: request?.request.requestId,
    runId,
    status: 'executed',
    webhookCount: effects.filter(({ kind }) => kind === 'webhook').length,
  });
  return row === context.row
    ? [...effects, done]
    : [{ kind: 'write', row }, ...effects, done];
}

/** Names one rule on one row, as a webhook carries it in `visitedRuleRows`. */
export const linkOf = (ruleId: string, rowId: string) =>
  JSON.stringify([ruleId, rowId]);
/** Whether a rule is in a chain, for any row. A rule that comes back through another row is a loop too. */
const hasRun = (chain: readonly string[], ruleId: string): boolean => {
  const start = linkOf(ruleId, '').slice(0, -3);
  return chain.some((link) => link.startsWith(start));
};

/** Whether the change is the event of a rule, and its condition holds. */
function answersTo(
  { enabled, trigger, when }: RowAutomationRule,
  { after, before }: RowDelta
): boolean {
  const isChanged = (field: string) =>
    !isBlockedAutomationKey(field) &&
    !normalizeRowScalarEquality(before.values[field], after.values[field]);
  if (!enabled) return false;
  if (trigger.kind === 'fieldChange') {
    if (!trigger.fields.some(isChanged)) return false;
  } else if (trigger.kind === 'statusChange') {
    const { field, from = [], to } = trigger;
    const isOneOf = (row: RowAutomationRow, values: typeof from) =>
      values.some((v) => normalizeRowScalarEquality(row.values[field], v));
    if (!isChanged(field) || !isOneOf(after, to)) return false;
    if (from.length > 0 && !isOneOf(before, from)) return false;
  } else return false;
  return !when || evaluateRowCondition(after, when);
}

/**
 * Plans what one rule does about a change. An empty plan means that the change is no event for it.
 * `context.row` is the row as the rules before this one left it.
 */
export function planRule(
  rule: RowAutomationRule,
  delta: RowDelta,
  context: PlanContext
): readonly EffectPlan[] {
  if (!answersTo(rule, delta)) return [];
  const { completed, row } = context;
  const { correlationId, hopCount, maxHops, originRuleChain } =
    context.envelope;
  const triggerKind = rule.trigger.kind;
  const origin = { ...context, source: { ruleId: rule.id, triggerKind } };
  const halt = (
    code: Refusal['code'],
    reason: string,
    key: readonly unknown[],
    run: readonly unknown[]
  ) =>
    planRefusal(
      origin,
      { code, reason },
      {
        idempotencyKey: mintId(run.at(-1) as string, key),
        runId: mintId('run', run),
        status: 'loop-capped',
      }
    );
  if (hopCount >= maxHops) {
    return halt(
      'loop-depth-exceeded',
      `Cascade hop depth ${hopCount} reached limit ${maxHops}.`,
      [correlationId, hopCount],
      [correlationId, hopCount, 'cap']
    );
  }
  const limit = clampHops(Math.min(rule.maxDepth ?? maxHops, maxHops));
  if (hopCount >= limit) {
    return halt(
      'loop-depth-exceeded',
      `Rule "${rule.id}" exceeded maxDepth ${limit}.`,
      [correlationId, rule.id, hopCount],
      [correlationId, rule.id, hopCount, 'cap']
    );
  }
  if (hasRun(originRuleChain, rule.id)) {
    return halt(
      'rule-cycle-detected',
      `Cycle blocked for rule "${rule.id}" on row "${row.id}".`,
      [correlationId, rule.id],
      [correlationId, rule.id, hopCount, 'cyc']
    );
  }
  const idempotencyKey = mintId('idem', [
    correlationId,
    rule.id,
    row.id,
    row.revision,
  ]);
  const link = linkOf(rule.id, row.id);
  const inner: PlanContext = {
    ...origin,
    actor: { ...context.actor, isSystem: true },
    envelope: {
      ...context.envelope,
      idempotencyKey,
      originRuleChain: [...originRuleChain, link],
    },
  };
  if (completed?.has(idempotencyKey)) {
    return [
      logRun(inner, {
        reason: 'Replayed idempotent trigger.',
        runId: mintId('run', [idempotencyKey, 'replay']),
        status: 'replayed',
      }),
    ];
  }
  // A refused rule leaves its audit entry. The change that set it off still stands.
  return [
    { kind: 'enter', link },
    ...planActions(rule.actions, inner).filter(({ kind }) => kind !== 'refuse'),
  ];
}
