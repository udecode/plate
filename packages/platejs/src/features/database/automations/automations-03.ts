import { sha256HexSync } from '../../../internal/edge-crypto';
import {
  canonicalAutomationJson,
  checkRowApprovalSod,
  compareCodeUnit,
  evaluateRowCondition,
  type EvaluateRowTriggersInput,
  isBlockedAutomationKey,
  MAX_ACTIONS_PER_RULE,
  MAX_RULES_PER_TABLE,
  normalizeRowScalarEquality,
  type PlannedWebhookDispatch,
  type RowActionStep,
  type RowAutomationActor,
  type RowAutomationErrorCode,
  type RowAutomationExecutionResult,
  type RowAutomationRow,
  type RowAutomationRule,
  type RowAutomationRunRecord,
  type RowScalarValue,
  type RowUpdateRequest,
} from './automations-01';
import {
  appendProposer,
  clampMaxHops,
  createRowUpdateRequest,
  makeDeterministicId,
  normalizeFieldList,
  sanitizePatch,
} from './automations-02';

export function applyActionSteps(
  input: Readonly<{
    actor: RowAutomationActor;
    actions: readonly RowActionStep[];
    allowAgentApproval?: boolean;
    buttonId?: string;
    correlationId: string;
    hopDepth: number;
    idempotencyKey: string;
    maxHops: number;
    nowMs: number;
    row: RowAutomationRow;
    ruleId?: string;
    tableId: string;
    triggerKind: RowAutomationRunRecord['triggerKind'];
    visitedRuleRows: readonly string[];
  }>
): Readonly<{
  changedFields: readonly string[];
  code?: RowAutomationErrorCode;
  createdUpdateRequests: readonly RowUpdateRequest[];
  ok: boolean;
  pendingWebhooks: readonly PlannedWebhookDispatch[];
  reason?: string;
  row: RowAutomationRow;
  run: RowAutomationRunRecord;
}> {
  const timestamp = new Date(input.nowMs).toISOString();
  const runId = makeDeterministicId('run', [
    input.tableId,
    input.row.id,
    input.correlationId,
    input.hopDepth,
    input.ruleId ?? input.buttonId ?? input.triggerKind,
    input.idempotencyKey,
  ]);

  if (input.actions.length > MAX_ACTIONS_PER_RULE) {
    return {
      changedFields: [],
      code: 'step-limit-exceeded',
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason: `Action step count exceeds maximum of ${MAX_ACTIONS_PER_RULE}.`,
      row: input.row,
      run: {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        buttonId: input.buttonId,
        changedFields: [],
        correlationId: input.correlationId,
        hopDepth: input.hopDepth,
        idempotencyKey: input.idempotencyKey,
        reason: `Action step count exceeds maximum of ${MAX_ACTIONS_PER_RULE}.`,
        rowId: input.row.id,
        ruleId: input.ruleId,
        runId,
        status: 'blocked',
        tableId: input.tableId,
        timestamp,
        triggerKind: input.triggerKind,
        webhookCount: 0,
      },
    };
  }

  let currentRow: RowAutomationRow = input.row;
  const changedFieldSet = new Set<string>();
  const createdUpdateRequests: RowUpdateRequest[] = [];
  const pendingWebhooks: PlannedWebhookDispatch[] = [];

  for (let stepIndex = 0; stepIndex < input.actions.length; stepIndex += 1) {
    const step = input.actions[stepIndex];
    if (!step) continue;

    if (step.kind === 'setFields') {
      if (currentRow.locked) {
        return {
          changedFields: [],
          code: 'row-approved-locked',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: 'Row is locked and cannot be modified.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: 'Row is locked and cannot be modified.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const checked = sanitizePatch(step.patch);
      if (!checked.ok || !checked.sanitized) {
        return {
          changedFields: [],
          code: checked.code ?? 'invalid-patch',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: checked.reason,
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: checked.reason,
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const nextValues: Record<string, RowScalarValue> = Object.assign(
        {},
        currentRow.values
      );
      for (const [key, val] of Object.entries(checked.sanitized)) {
        if (!normalizeRowScalarEquality(nextValues[key], val)) {
          changedFieldSet.add(key);
        }
        nextValues[key] = val;
      }
      currentRow = Object.assign({}, currentRow, {
        lastEditedBy: input.actor.isSystem
          ? currentRow.lastEditedBy
          : input.actor.actorId,
        pendingProposers: appendProposer(
          currentRow.pendingProposers,
          input.actor
        ),
        revision: currentRow.revision + 1,
        values: nextValues,
      });
    } else if (step.kind === 'approveAndLock') {
      if (input.triggerKind !== 'button') {
        return {
          changedFields: [],
          code: 'system-actor-forbidden',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason:
            'Automated rules and schedules cannot execute approveAndLock.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason:
              'Automated rules and schedules cannot execute approveAndLock.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      if (currentRow.locked) {
        return {
          changedFields: [],
          code: 'row-approved-locked',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: 'Row is already approved and locked.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: 'Row is already approved and locked.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const sod = checkRowApprovalSod({
        actor: input.actor,
        allowAgentApproval: input.allowAgentApproval,
        enforceDistinctApprover: true,
        row: currentRow,
      });
      if (!sod.ok) {
        return {
          changedFields: [],
          code: sod.code,
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: sod.reason,
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: sod.reason,
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      const nextValues: Record<string, RowScalarValue> = {
        ...currentRow.values,
      };
      if (step.patch) {
        const checked = sanitizePatch(step.patch);
        if (!checked.ok || !checked.sanitized) {
          return {
            changedFields: [],
            code: checked.code ?? 'invalid-patch',
            createdUpdateRequests: [],
            ok: false,
            pendingWebhooks: [],
            reason: checked.reason,
            row: input.row,
            run: {
              actorId: input.actor.actorId,
              actorIsAgent: input.actor.isAgent,
              buttonId: input.buttonId,
              changedFields: [],
              correlationId: input.correlationId,
              hopDepth: input.hopDepth,
              idempotencyKey: input.idempotencyKey,
              reason: checked.reason,
              rowId: input.row.id,
              ruleId: input.ruleId,
              runId,
              status: 'blocked',
              tableId: input.tableId,
              timestamp,
              triggerKind: input.triggerKind,
              webhookCount: 0,
            },
          };
        }
        for (const [key, val] of Object.entries(checked.sanitized)) {
          if (
            key !== 'status' &&
            !normalizeRowScalarEquality(nextValues[key], val)
          ) {
            return {
              changedFields: [],
              code: 'self-approval-forbidden',
              createdUpdateRequests: [],
              ok: false,
              pendingWebhooks: [],
              reason: `Approver cannot modify non-status field "${key}" while approving and locking a row.`,
              row: input.row,
              run: {
                actorId: input.actor.actorId,
                actorIsAgent: input.actor.isAgent,
                buttonId: input.buttonId,
                changedFields: [],
                correlationId: input.correlationId,
                hopDepth: input.hopDepth,
                idempotencyKey: input.idempotencyKey,
                reason: `Approver cannot modify non-status field "${key}" while approving and locking a row.`,
                rowId: input.row.id,
                ruleId: input.ruleId,
                runId,
                status: 'blocked',
                tableId: input.tableId,
                timestamp,
                triggerKind: input.triggerKind,
                webhookCount: 0,
              },
            };
          }
          if (!normalizeRowScalarEquality(nextValues[key], val)) {
            changedFieldSet.add(key);
          }
          nextValues[key] = val;
        }
      }
      currentRow = {
        ...currentRow,
        lockApprovedAt: timestamp,
        lockApprovedBy: input.actor.actorId,
        locked: true,
        lockedReason: step.reason ?? 'Approved and locked',
        revision: currentRow.revision + 1,
        values: nextValues,
      };
    } else if (step.kind === 'lockRow') {
      if (currentRow.locked) {
        return {
          changedFields: [],
          code: 'row-approved-locked',
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: 'Row is already locked.',
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: 'Row is already locked.',
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      currentRow = {
        ...currentRow,
        locked: true,
        lockedReason:
          step.reason ?? currentRow.lockedReason ?? 'Locked by automation',
        revision: currentRow.revision + 1,
      };
    } else if (step.kind === 'requestUpdate') {
      const recipientFromField =
        step.recipientField && !isBlockedAutomationKey(step.recipientField)
          ? currentRow.values[step.recipientField]
          : undefined;
      const recipientEmail =
        (typeof recipientFromField === 'string' && recipientFromField.trim()) ||
        step.recipientEmail?.trim() ||
        '';
      const reqResult = createRowUpdateRequest({
        allowDecision: step.allowDecision,
        editableFields: step.editableFields,
        message: step.message,
        nowMs: input.nowMs,
        recipientEmail,
        requesterId: input.actor.actorId,
        row: currentRow,
        tableId: input.tableId,
        ttlSec: step.ttlSec,
        visibleFields: step.visibleFields,
      });
      if (!reqResult.ok || !reqResult.request) {
        return {
          changedFields: [],
          code: reqResult.code,
          createdUpdateRequests: [],
          ok: false,
          pendingWebhooks: [],
          reason: reqResult.reason,
          row: input.row,
          run: {
            actorId: input.actor.actorId,
            actorIsAgent: input.actor.isAgent,
            buttonId: input.buttonId,
            changedFields: [],
            correlationId: input.correlationId,
            hopDepth: input.hopDepth,
            idempotencyKey: input.idempotencyKey,
            reason: reqResult.reason,
            rowId: input.row.id,
            ruleId: input.ruleId,
            runId,
            status: 'blocked',
            tableId: input.tableId,
            timestamp,
            triggerKind: input.triggerKind,
            webhookCount: 0,
          },
        };
      }
      createdUpdateRequests.push(reqResult.request);
    } else if (step.kind === 'webhook') {
      const projected: Record<string, RowScalarValue> = {};
      const fields = step.includeFields
        ? normalizeFieldList(step.includeFields)
        : Object.keys(currentRow.values)
            .filter((k) => !isBlockedAutomationKey(k))
            .sort(compareCodeUnit);
      for (const field of fields) {
        projected[field] = Object.hasOwn(currentRow.values, field)
          ? (currentRow.values[field] ?? null)
          : null;
      }
      // Standard Webhooks forbids '.' in webhook-id; keep eventId dot-free.
      const eventId = `evt_${sha256HexSync(
        canonicalAutomationJson([
          runId,
          stepIndex,
          step.eventType,
          step.url,
          input.nowMs,
        ])
      ).slice(0, 24)}`;
      pendingWebhooks.push({
        correlationId: input.correlationId,
        eventId,
        eventType: step.eventType,
        hopDepth: input.hopDepth + 1,
        maxHopDepth: input.maxHops,
        payload: projected,
        rowId: currentRow.id,
        ruleId: input.ruleId,
        tableId: input.tableId,
        url: step.url,
        visitedRuleRows: [...input.visitedRuleRows],
      });
    }
  }

  const changedFields = [...changedFieldSet].sort(compareCodeUnit);
  return {
    changedFields,
    createdUpdateRequests,
    ok: true,
    pendingWebhooks,
    row: currentRow,
    run: {
      actorId: input.actor.actorId,
      actorIsAgent: input.actor.isAgent,
      buttonId: input.buttonId,
      changedFields,
      correlationId: input.correlationId,
      createdUpdateRequestId: createdUpdateRequests[0]?.requestId,
      hopDepth: input.hopDepth,
      idempotencyKey: input.idempotencyKey,
      rowId: currentRow.id,
      ruleId: input.ruleId,
      runId,
      status: 'executed',
      tableId: input.tableId,
      timestamp,
      triggerKind: input.triggerKind,
      webhookCount: pendingWebhooks.length,
    },
  };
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
