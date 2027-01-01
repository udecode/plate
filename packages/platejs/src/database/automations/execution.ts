import { type Refusal, refuseButton } from './approval';
import { evaluateRowCondition } from './conditions';
import { enumerateDueCronSlots } from './cron';
import {
  type CronEvaluationResult,
  type EvaluateCronRulesInput,
  type EvaluateRowTriggersInput,
  type ExecuteRowButtonInput,
  MAX_RULES_PER_TABLE,
  type PlannedWebhookDispatch,
  type RowAutomationExecutionResult,
  type RowAutomationRow,
  type RowAutomationRule,
  type RowAutomationRunRecord,
  type RowUpdateRequest,
} from './model';
import {
  contextOf,
  type EffectPlan,
  linkOf,
  planActions,
  type PlanContext,
  planRefusal,
  planRule,
} from './plan';
import { mintId } from './requests';

/** The result of one call while it is being made. Only `commit` writes to it. */
type Outcome = {
  -readonly [
    Key in keyof RowAutomationExecutionResult
  ]: RowAutomationExecutionResult[Key];
} & {
  createdUpdateRequests: RowUpdateRequest[];
  pendingWebhooks: PlannedWebhookDispatch[];
  runs: RowAutomationRunRecord[];
};
const open = (row: RowAutomationRow): Outcome => ({
  createdUpdateRequests: [],
  ok: true,
  pendingWebhooks: [],
  row,
  runs: [],
});

/** Carries out a plan. */
export function commit(
  effects: readonly EffectPlan[],
  { row }: Pick<PlanContext, 'row'>,
  out: Outcome = open(row)
): Outcome {
  for (const effect of effects) {
    if (effect.kind === 'log') out.runs.push(effect.run);
    else if (effect.kind === 'write') out.row = effect.row;
    else if (effect.kind === 'webhook') {
      out.pendingWebhooks.push(effect.dispatch);
    } else if (effect.kind === 'request') {
      out.createdUpdateRequests.push(effect.request);
    } else if (effect.kind === 'refuse') {
      out.ok = effect.refusal.code === 'idempotency-replayed';
      Object.assign(out, effect.refusal);
    }
  }
  return out;
}
/** Ends a call before it does anything. `tag` tells its audit entry from others with the same key. */
export const refuse = (
  context: PlanContext,
  refusal: Refusal,
  tag: string = refusal.code,
  status: RowAutomationRunRecord['status'] = 'blocked'
): Outcome => {
  const runId = mintId('run', [context.envelope.idempotencyKey, tag]);
  return commit(planRefusal(context, refusal, { runId, status }), context);
};

/** Runs the rules that a change sets off, round after round, until a round changes nothing or the chain is too long. */
function cascade(
  out: Outcome,
  context: PlanContext,
  rules: readonly RowAutomationRule[]
): Outcome {
  const active = rules.slice(0, MAX_RULES_PER_TABLE);
  let { envelope } = context;
  let delta = { after: out.row, before: context.row };
  for (;;) {
    for (const rule of active) {
      const now = { ...context, envelope, row: out.row };
      const effects = planRule(rule, delta, now);
      commit(effects, now, out);
      const links = effects.flatMap((effect) =>
        effect.kind === 'enter' ? [effect.link] : []
      );
      const originRuleChain = [...envelope.originRuleChain, ...links];
      envelope = { ...envelope, originRuleChain };
      // One audit entry is enough to say that the whole round stopped.
      if (effects.length > 0 && envelope.hopCount >= envelope.maxHops) {
        return out;
      }
    }
    if (out.row === delta.after) return out;
    delta = { after: out.row, before: delta.after };
    envelope = { ...envelope, hopCount: envelope.hopCount + 1 };
  }
}
/** Runs the rules on what a button, a schedule or an answer changed. They are one hop further than it. */
export function followUp(
  out: Outcome,
  context: PlanContext,
  rules: readonly RowAutomationRule[] = []
): Outcome {
  const { envelope } = context;
  const isChanged = out.runs.at(-1)?.changedFields.length;
  return out.ok && isChanged
    ? cascade(
        out,
        {
          ...context,
          envelope: { ...envelope, hopCount: envelope.hopCount + 1 },
        },
        rules
      )
    : out;
}

/** Runs the rules that answer to a change of one row, and the rules that answer to those. */
export function evaluateRowTriggers(
  input: EvaluateRowTriggersInput
): RowAutomationExecutionResult {
  const { afterRow, beforeRow, nowMs, rules, tableId } = input;
  const context = contextOf({ ...input, row: beforeRow }, '', {
    correlation: [tableId, afterRow.id, afterRow.revision, nowMs],
    source: { triggerKind: 'fieldChange' },
  });
  return cascade(open(afterRow), context, rules);
}

/** Presses a button on a row for an actor, then runs the rules that its change sets off. */
export function executeRowButton(
  input: ExecuteRowButtonInput
): RowAutomationExecutionResult {
  const { actor, allowAgentApproval, button, nowMs, row, tableId } = input;
  const place = [tableId, row.id];
  const key =
    input.idempotencyKey?.trim() ||
    mintId('btn', [...place, row.revision, button.id, actor.actorId, nowMs]);
  const context = contextOf(input, key, {
    correlation: [...place, button.id, nowMs],
    source: { buttonId: button.id, triggerKind: 'button' },
  });
  if (input.completedIdempotencyKeys?.has(key)) {
    const reason = 'Idempotency key already executed.';
    const replay = { code: 'idempotency-replayed', reason } as const;
    return refuse(context, replay, 'replay', 'replayed');
  }
  const refusal = refuseButton(row, button, { ...actor, allowAgentApproval });
  if (refusal) return refuse(context, refusal, 'blocked');
  const out = commit(planActions(button.actions, context), context);
  return followUp(out, context, input.rules);
}

const clamp = (value: number, most: number) =>
  Math.max(1, Math.min(most, Math.floor(value)));

/** Runs every schedule that came due since the last tick, once for each row and minute. */
export function evaluateCronRules(
  input: EvaluateCronRulesInput
): CronEvaluationResult {
  const { maxHops, nowMs, tableId } = input;
  const maxRows = clamp(input.maxRowsPerTick ?? 100, 500);
  const maxSlots = clamp(input.maxSlotsPerRule ?? 12, 60);
  const completed = new Set(input.completedSlotRowKeys);
  const rows = new Map(input.rows.map((row) => [row.id, row]));
  const dueSlotsByRule: Record<string, readonly string[]> = {};
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];
  const runs: RowAutomationRunRecord[] = [];
  let executedCount = 0;
  let skippedIdempotentCount = 0;

  for (const rule of input.rules.slice(0, MAX_RULES_PER_TABLE)) {
    const { id: ruleId, trigger, when } = rule;
    if (!rule.enabled || trigger.kind !== 'schedule') continue;
    const slots = enumerateDueCronSlots(
      trigger.cron,
      input.afterMs,
      nowMs,
      maxSlots
    );
    dueSlotsByRule[ruleId] = slots;
    const tests = [trigger.filter, when].filter((test) => test !== undefined);
    let left = maxRows;
    for (const slot of slots) {
      for (const row of rows.values()) {
        if (left === 0) break;
        if (!tests.every((test) => evaluateRowCondition(row, test))) continue;
        const key = JSON.stringify(['cron', tableId, ruleId, slot, row.id]);
        if (completed.has(key)) {
          skippedIdempotentCount += 1;
          continue;
        }
        completed.add(key);
        left -= 1;
        const actor = { actorId: 'system-cron', isSystem: true };
        const visitedRuleRows = [linkOf(ruleId, row.id)];
        const context = contextOf(
          { actor, maxHops, nowMs, row, tableId, visitedRuleRows },
          key,
          { correlation: [key], source: { ruleId, triggerKind: 'schedule' } }
        );
        const out = commit(planActions(rule.actions, context), context);
        if (out.ok) {
          executedCount += 1;
          rows.set(row.id, followUp(out, context, input.rules).row);
        }
        createdUpdateRequests.push(...out.createdUpdateRequests);
        pendingWebhooks.push(...out.pendingWebhooks);
        runs.push(...out.runs);
      }
    }
  }
  return {
    createdUpdateRequests,
    dueSlotsByRule,
    executedCount,
    pendingWebhooks,
    rows: input.rows.map((row) => rows.get(row.id) ?? row),
    runs,
    skippedIdempotentCount,
  };
}
