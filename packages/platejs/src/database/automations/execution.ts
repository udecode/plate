import { applyActionSteps, makeDeterministicId } from './actions';
import {
  evaluateRowCondition,
  isBlockedAutomationKey,
  isRowButtonDisabled,
  normalizeRowScalarEquality,
} from './conditions';
import { enumerateDueCronSlots } from './cron';
import {
  DEFAULT_MAX_CASCADE_HOPS,
  HARD_MAX_CASCADE_HOPS,
  MAX_RULES_PER_TABLE,
  type CronEvaluationResult,
  type EvaluateCronRulesInput,
  type EvaluateRowTriggersInput,
  type ExecuteRowButtonInput,
  type PlannedWebhookDispatch,
  type RowAutomationErrorCode,
  type RowAutomationExecutionResult,
  type RowAutomationRow,
  type RowAutomationRule,
  type RowAutomationRunRecord,
  type RowUpdateRequest,
} from './model';

function clampMaxHops(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return DEFAULT_MAX_CASCADE_HOPS;
  }
  return Math.max(1, Math.min(HARD_MAX_CASCADE_HOPS, Math.floor(requested)));
}

function matchesRowTrigger(
  rule: RowAutomationRule,
  beforeRow: RowAutomationRow,
  afterRow: RowAutomationRow
): boolean {
  if (!rule.enabled) return false;
  if (rule.trigger.kind === 'statusChange') {
    const { field } = rule.trigger;
    if (isBlockedAutomationKey(field)) return false;
    const prev = beforeRow.values[field] ?? null;
    const next = afterRow.values[field] ?? null;
    if (normalizeRowScalarEquality(prev, next)) return false;
    if (
      rule.trigger.from &&
      rule.trigger.from.length > 0 &&
      !rule.trigger.from.some((f) => normalizeRowScalarEquality(prev, f))
    ) {
      return false;
    }
    if (!rule.trigger.to.some((t) => normalizeRowScalarEquality(next, t))) {
      return false;
    }
  } else if (rule.trigger.kind === 'fieldChange') {
    const anyChanged = rule.trigger.fields.some((field) => {
      if (isBlockedAutomationKey(field)) return false;
      return !normalizeRowScalarEquality(
        beforeRow.values[field] ?? null,
        afterRow.values[field] ?? null
      );
    });
    if (!anyChanged) return false;
  } else {
    return false;
  }

  if (rule.when && !evaluateRowCondition(afterRow, rule.when)) {
    return false;
  }
  return true;
}

/** Evaluates row triggers from `input` deterministically in the row automations, cron, and update-request engine. */
export function evaluateRowTriggers(
  input: EvaluateRowTriggersInput
): RowAutomationExecutionResult {
  const maxHops = clampMaxHops(input.maxHops);
  const startHop = Math.max(0, Math.floor(input.hopDepth ?? 0));
  const correlationId =
    input.correlationId?.trim() ||
    makeDeterministicId('corr', [
      input.tableId,
      input.afterRow.id,
      input.afterRow.revision,
      input.nowMs,
    ]);
  const timestamp = new Date(input.nowMs).toISOString();
  const visited = new Set<string>(input.visitedRuleRows);
  const runs: RowAutomationRunRecord[] = [];
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];
  const activeRules = input.rules.slice(0, MAX_RULES_PER_TABLE);

  let currentRow = input.afterRow;
  let prevRow = input.beforeRow;
  let hop = startHop;
  let loopCappedCode: RowAutomationErrorCode | undefined;
  let loopCappedReason: string | undefined;

  while (true) {
    const matched = activeRules.filter((rule) =>
      matchesRowTrigger(rule, prevRow, currentRow)
    );
    if (matched.length === 0) break;

    if (hop >= maxHops) {
      loopCappedCode = 'loop-depth-exceeded';
      loopCappedReason = `Cascade hop depth ${hop} reached limit ${maxHops}.`;
      runs.push({
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields: [],
        correlationId,
        hopDepth: hop,
        idempotencyKey: makeDeterministicId('cap', [correlationId, hop]),
        reason: loopCappedReason,
        rowId: currentRow.id,
        ruleId: matched[0]?.id,
        runId: makeDeterministicId('run', [correlationId, hop, 'cap']),
        status: 'loop-capped',
        tableId: input.tableId,
        timestamp,
        triggerKind:
          matched[0]?.trigger.kind === 'fieldChange'
            ? 'fieldChange'
            : 'statusChange',
        webhookCount: 0,
      });
      break;
    }

    const roundStartRow = currentRow;
    let anyRuleMutated = false;

    for (const rule of matched) {
      const ruleMaxDepth = clampMaxHops(
        rule.maxDepth !== undefined ? Math.min(rule.maxDepth, maxHops) : maxHops
      );
      if (hop >= ruleMaxDepth) {
        loopCappedCode = 'loop-depth-exceeded';
        loopCappedReason = `Rule "${rule.id}" exceeded maxDepth ${ruleMaxDepth}.`;
        runs.push({
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          changedFields: [],
          correlationId,
          hopDepth: hop,
          idempotencyKey: makeDeterministicId('cap', [
            correlationId,
            rule.id,
            hop,
          ]),
          reason: loopCappedReason,
          rowId: currentRow.id,
          ruleId: rule.id,
          runId: makeDeterministicId('run', [
            correlationId,
            rule.id,
            hop,
            'cap',
          ]),
          status: 'loop-capped',
          tableId: input.tableId,
          timestamp,
          triggerKind:
            rule.trigger.kind === 'fieldChange'
              ? 'fieldChange'
              : 'statusChange',
          webhookCount: 0,
        });
        continue;
      }

      const cycleKey = JSON.stringify([rule.id, currentRow.id]);
      if (visited.has(cycleKey)) {
        loopCappedCode = 'rule-cycle-detected';
        loopCappedReason = `Cycle blocked for rule "${rule.id}" on row "${currentRow.id}".`;
        runs.push({
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          changedFields: [],
          correlationId,
          hopDepth: hop,
          idempotencyKey: makeDeterministicId('cyc', [correlationId, rule.id]),
          reason: loopCappedReason,
          rowId: currentRow.id,
          ruleId: rule.id,
          runId: makeDeterministicId('run', [
            correlationId,
            rule.id,
            hop,
            'cyc',
          ]),
          status: 'loop-capped',
          tableId: input.tableId,
          timestamp,
          triggerKind:
            rule.trigger.kind === 'fieldChange'
              ? 'fieldChange'
              : 'statusChange',
          webhookCount: 0,
        });
        continue;
      }

      const ruleIdempotencyKey = makeDeterministicId('idem', [
        correlationId,
        rule.id,
        currentRow.id,
        currentRow.revision,
      ]);
      if (input.completedIdempotencyKeys?.has(ruleIdempotencyKey)) {
        runs.push({
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          changedFields: [],
          correlationId,
          hopDepth: hop,
          idempotencyKey: ruleIdempotencyKey,
          reason: 'Replayed idempotent trigger.',
          rowId: currentRow.id,
          ruleId: rule.id,
          runId: makeDeterministicId('run', [ruleIdempotencyKey, 'replay']),
          status: 'replayed',
          tableId: input.tableId,
          timestamp,
          triggerKind:
            rule.trigger.kind === 'fieldChange'
              ? 'fieldChange'
              : 'statusChange',
          webhookCount: 0,
        });
        continue;
      }

      visited.add(cycleKey);
      const stepRes = applyActionSteps({
        actions: rule.actions,
        actor: {
          actorId: input.actor.actorId,
          isAgent: input.actor.isAgent,
          isSystem: true,
          roles: input.actor.roles,
        },
        correlationId,
        hopDepth: hop,
        idempotencyKey: ruleIdempotencyKey,
        maxHops,
        nowMs: input.nowMs,
        row: currentRow,
        ruleId: rule.id,
        tableId: input.tableId,
        triggerKind:
          rule.trigger.kind === 'fieldChange' ? 'fieldChange' : 'statusChange',
        visitedRuleRows: [...visited],
      });
      runs.push(stepRes.run);
      if (stepRes.ok) {
        if (stepRes.row.revision !== currentRow.revision) {
          anyRuleMutated = true;
        }
        currentRow = stepRes.row;
        createdUpdateRequests.push(...stepRes.createdUpdateRequests);
        pendingWebhooks.push(...stepRes.pendingWebhooks);
      }
    }

    if (!anyRuleMutated) break;
    prevRow = roundStartRow;
    hop += 1;
  }

  return {
    code: loopCappedCode,
    createdUpdateRequests,
    ok: loopCappedCode === undefined,
    pendingWebhooks,
    reason: loopCappedReason,
    row: currentRow,
    runs,
  };
}

/** Runs execute row button from `input` within the row automations, cron, and update-request engine. */
export function executeRowButton(
  input: ExecuteRowButtonInput
): RowAutomationExecutionResult {
  const maxHops = clampMaxHops(input.maxHops);
  const hopDepth = Math.max(0, Math.floor(input.hopDepth ?? 0));
  const correlationId =
    input.correlationId?.trim() ||
    makeDeterministicId('corr', [
      input.tableId,
      input.row.id,
      input.button.id,
      input.nowMs,
    ]);
  const idempotencyKey =
    input.idempotencyKey?.trim() ||
    makeDeterministicId('btn', [
      input.tableId,
      input.row.id,
      input.row.revision,
      input.button.id,
      input.actor.actorId,
      input.nowMs,
    ]);
  const timestamp = new Date(input.nowMs).toISOString();

  function skipButton(
    code: RowAutomationErrorCode,
    reason: string | undefined
  ): RowAutomationExecutionResult {
    const replay = code === 'idempotency-replayed';
    return {
      code,
      createdUpdateRequests: [],
      ok: replay,
      pendingWebhooks: [],
      reason,
      row: input.row,
      runs: [
        {
          actorId: input.actor.actorId,
          actorIsAgent: input.actor.isAgent,
          buttonId: input.button.id,
          changedFields: [],
          correlationId,
          hopDepth,
          idempotencyKey,
          reason,
          rowId: input.row.id,
          runId: makeDeterministicId('run', [
            idempotencyKey,
            replay ? 'replay' : 'blocked',
          ]),
          status: replay ? 'replayed' : 'blocked',
          tableId: input.tableId,
          timestamp,
          triggerKind: 'button',
          webhookCount: 0,
        },
      ],
    };
  }

  if (input.completedIdempotencyKeys?.has(idempotencyKey)) {
    return skipButton(
      'idempotency-replayed',
      'Idempotency key already executed.'
    );
  }

  const disabled = isRowButtonDisabled(input.row, input.button, {
    actorId: input.actor.actorId,
    allowAgentApproval: input.allowAgentApproval,
    isAgent: input.actor.isAgent,
    isSystem: input.actor.isSystem,
    roles: input.actor.roles,
  });
  if (disabled.disabled) {
    const needsApproval =
      input.button.requiresApproval ||
      input.button.requiresDistinctApprover ||
      input.button.actions.some((a) => a.kind === 'approveAndLock');
    const code: RowAutomationErrorCode = input.row.locked
      ? 'row-approved-locked'
      : needsApproval && !input.actor.actorId.trim()
        ? 'actor-required'
        : needsApproval && input.actor.isSystem
          ? 'system-actor-forbidden'
          : needsApproval && input.actor.isAgent && !input.allowAgentApproval
            ? 'agent-approver-forbidden'
            : disabled.reason?.includes('self-approve')
              ? 'self-approval-forbidden'
              : disabled.reason?.startsWith('Requires role')
                ? 'role-not-authorized'
                : 'button-disabled';

    return skipButton(code, disabled.reason);
  }

  const primary = applyActionSteps({
    actions: input.button.actions,
    actor: input.actor,
    allowAgentApproval: input.allowAgentApproval,
    buttonId: input.button.id,
    correlationId,
    hopDepth,
    idempotencyKey,
    maxHops,
    nowMs: input.nowMs,
    row: input.row,
    tableId: input.tableId,
    triggerKind: 'button',
    visitedRuleRows: input.visitedRuleRows ?? [],
  });

  if (!primary.ok) {
    return {
      code: primary.code,
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason: primary.reason,
      row: input.row,
      runs: [primary.run],
    };
  }

  const allRuns: RowAutomationRunRecord[] = [primary.run];
  const allRequests: RowUpdateRequest[] = [...primary.createdUpdateRequests];
  const allWebhooks: PlannedWebhookDispatch[] = [...primary.pendingWebhooks];
  let finalRow = primary.row;
  let finalCode: RowAutomationErrorCode | undefined;
  let finalReason: string | undefined;

  if (
    input.rules &&
    input.rules.length > 0 &&
    primary.changedFields.length > 0
  ) {
    const cascade = evaluateRowTriggers({
      actor: input.actor,
      afterRow: primary.row,
      beforeRow: input.row,
      completedIdempotencyKeys: input.completedIdempotencyKeys,
      correlationId,
      hopDepth: hopDepth + 1,
      maxHops,
      nowMs: input.nowMs,
      rules: input.rules,
      tableId: input.tableId,
      visitedRuleRows: input.visitedRuleRows,
    });
    finalRow = cascade.row;
    allRuns.push(...cascade.runs);
    allRequests.push(...cascade.createdUpdateRequests);
    allWebhooks.push(...cascade.pendingWebhooks);
    if (!cascade.ok) {
      finalCode = cascade.code;
      finalReason = cascade.reason;
    }
  }

  return {
    code: finalCode,
    createdUpdateRequests: allRequests,
    ok: finalCode === undefined,
    pendingWebhooks: allWebhooks,
    reason: finalReason,
    row: finalRow,
    runs: allRuns,
  };
}

/** Evaluates cron rules from `input` deterministically in the row automations, cron, and update-request engine. */
export function evaluateCronRules(
  input: EvaluateCronRulesInput
): CronEvaluationResult {
  const maxHops = clampMaxHops(input.maxHops);
  const maxRowsPerTick = Math.max(
    1,
    Math.min(500, Math.floor(input.maxRowsPerTick ?? 100))
  );
  const maxSlotsPerRule = Math.max(
    1,
    Math.min(60, Math.floor(input.maxSlotsPerRule ?? 12))
  );
  const dueSlotsByRule: Record<string, readonly string[]> = {};
  const runs: RowAutomationRunRecord[] = [];
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];
  const rowMap = new Map<string, RowAutomationRow>(
    input.rows.map((r) => [r.id, r])
  );
  const localCompleted = new Set<string>(input.completedSlotRowKeys);
  let executedCount = 0;
  let skippedIdempotentCount = 0;

  const scheduleRules = input.rules
    .slice(0, MAX_RULES_PER_TABLE)
    .filter((rule) => rule.enabled && rule.trigger.kind === 'schedule');

  for (const rule of scheduleRules) {
    if (rule.trigger.kind !== 'schedule') continue;
    const dueSlots = enumerateDueCronSlots(
      rule.trigger.cron,
      input.afterMs,
      input.nowMs,
      maxSlotsPerRule
    );
    dueSlotsByRule[rule.id] = dueSlots;
    if (dueSlots.length === 0) continue;

    let processedForRule = 0;
    for (const slot of dueSlots) {
      for (const row of rowMap.values()) {
        if (processedForRule >= maxRowsPerTick) break;
        if (
          rule.trigger.filter &&
          !evaluateRowCondition(row, rule.trigger.filter)
        ) {
          continue;
        }
        if (rule.when && !evaluateRowCondition(row, rule.when)) {
          continue;
        }

        const slotKey = JSON.stringify([
          'cron',
          input.tableId,
          rule.id,
          slot,
          row.id,
        ]);
        if (localCompleted.has(slotKey)) {
          skippedIdempotentCount += 1;
          continue;
        }

        const correlationId = makeDeterministicId('corr', [slotKey]);
        const res = applyActionSteps({
          actions: rule.actions,
          actor: { actorId: 'system-cron', isSystem: true },
          correlationId,
          hopDepth: 0,
          idempotencyKey: slotKey,
          maxHops,
          nowMs: input.nowMs,
          row,
          ruleId: rule.id,
          tableId: input.tableId,
          triggerKind: 'schedule',
          visitedRuleRows: [JSON.stringify([rule.id, row.id])],
        });
        runs.push(res.run);
        localCompleted.add(slotKey);
        processedForRule += 1;

        if (res.ok) {
          executedCount += 1;
          let updatedRow = res.row;
          createdUpdateRequests.push(...res.createdUpdateRequests);
          pendingWebhooks.push(...res.pendingWebhooks);

          if (res.changedFields.length > 0) {
            const cascade = evaluateRowTriggers({
              actor: { actorId: 'system-cron', isSystem: true },
              afterRow: updatedRow,
              beforeRow: row,
              correlationId,
              hopDepth: 1,
              maxHops,
              nowMs: input.nowMs,
              rules: input.rules,
              tableId: input.tableId,
              visitedRuleRows: [JSON.stringify([rule.id, row.id])],
            });
            updatedRow = cascade.row;
            runs.push(...cascade.runs);
            createdUpdateRequests.push(...cascade.createdUpdateRequests);
            pendingWebhooks.push(...cascade.pendingWebhooks);
          }

          rowMap.set(row.id, updatedRow);
        }
      }
    }
  }

  return {
    createdUpdateRequests,
    dueSlotsByRule,
    executedCount,
    pendingWebhooks,
    rows: input.rows.map((r) => rowMap.get(r.id) ?? r),
    runs,
    skippedIdempotentCount,
  };
}
