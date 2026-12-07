import {
  checkRowApprovalSod,
  collectRowProposers,
  compareCodeUnit,
  type CronEvaluationResult,
  type EvaluateCronRulesInput,
  evaluateRowCondition,
  type ExecuteRowButtonInput,
  isRowButtonDisabled,
  MAX_RULES_PER_TABLE,
  normalizeRowScalarEquality,
  type PlannedWebhookDispatch,
  type RowAutomationErrorCode,
  type RowAutomationExecutionResult,
  type RowAutomationRow,
  type RowAutomationRunRecord,
  type RowScalarValue,
  type RowUpdateRequest,
  type RowUpdateRequestStatus,
  type RowUpdateRequestSubmissionResult,
  type SubmitRowUpdateRequestInput,
  type UnlockApprovedRowInput,
} from './automations-01';
import {
  appendProposer,
  clampMaxHops,
  computeUpdateRequestFieldDigest,
  enumerateDueCronSlots,
  makeDeterministicId,
  sanitizePatch,
} from './automations-02';
import { applyActionSteps, evaluateRowTriggers } from './automations-03';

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

  if (input.completedIdempotencyKeys?.has(idempotencyKey)) {
    return {
      code: 'idempotency-replayed',
      createdUpdateRequests: [],
      ok: true,
      pendingWebhooks: [],
      reason: 'Idempotency key already executed.',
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
          reason: 'Idempotency key already executed.',
          rowId: input.row.id,
          runId: makeDeterministicId('run', [idempotencyKey, 'replay']),
          status: 'replayed',
          tableId: input.tableId,
          timestamp,
          triggerKind: 'button',
          webhookCount: 0,
        },
      ],
    };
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

    return {
      code,
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason: disabled.reason,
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
          reason: disabled.reason,
          rowId: input.row.id,
          runId: makeDeterministicId('run', [idempotencyKey, 'blocked']),
          status: 'blocked',
          tableId: input.tableId,
          timestamp,
          triggerKind: 'button',
          webhookCount: 0,
        },
      ],
    };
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

/** Runs submit row update request from `input` within the row automations, cron, and update-request engine. */
export function submitRowUpdateRequest(
  input: SubmitRowUpdateRequestInput
): RowUpdateRequestSubmissionResult {
  const timestamp = new Date(input.nowMs).toISOString();
  const correlationId = makeDeterministicId('corr', [
    input.request.tableId,
    input.request.rowId,
    input.request.requestId,
  ]);
  const idempotencyKey =
    input.idempotencyKey?.trim() || `ur_submit:${input.request.requestId}`;

  const fail = (
    code: RowAutomationErrorCode,
    reason: string,
    nextRequest: RowUpdateRequest = input.request
  ): RowUpdateRequestSubmissionResult => ({
    code,
    createdUpdateRequests: [],
    ok: false,
    pendingWebhooks: [],
    reason,
    request: nextRequest,
    row: input.row,
    runs: [
      {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields: [],
        correlationId,
        hopDepth: 0,
        idempotencyKey,
        reason,
        requestId: input.request.requestId,
        rowId: input.row.id,
        runId: makeDeterministicId('run', [idempotencyKey, code]),
        status: 'blocked',
        tableId: input.request.tableId,
        timestamp,
        triggerKind: 'updateRequest',
        webhookCount: 0,
      },
    ],
  });

  if (input.request.status !== 'pending') {
    return fail(
      'update-request-already-consumed',
      `Update request is already ${input.request.status}.`
    );
  }

  const expiresAtMs = Date.parse(input.request.expiresAt);
  if (!Number.isFinite(expiresAtMs) || input.nowMs >= expiresAtMs) {
    return fail('update-request-expired', 'Update request link has expired.', {
      ...input.request,
      status: 'expired',
    });
  }

  if (input.row.locked) {
    return fail(
      'row-approved-locked',
      'Row is locked and cannot accept external updates.'
    );
  }

  const liveDigest = computeUpdateRequestFieldDigest(
    input.row,
    input.request.visibleFields,
    input.request.editableFields
  );
  if (liveDigest !== input.request.fieldDigest) {
    return fail(
      'update-request-revision-drift',
      'Scoped row fields changed since this Update Request was issued.'
    );
  }

  if (input.decision !== undefined && !input.request.allowDecision) {
    return fail(
      'update-request-decision-forbidden',
      'This Update Request does not permit an approve/decline decision.'
    );
  }

  if (input.decision !== undefined) {
    const sod = checkRowApprovalSod({
      actor: input.actor,
      allowAgentApproval: input.allowAgentApproval,
      enforceDistinctApprover: input.enforceDistinctApprover ?? true,
      requesterId: input.request.requesterId,
      row: input.row,
    });
    if (!sod.ok) {
      return fail(
        sod.code ?? 'self-approval-forbidden',
        sod.reason ?? 'Approval denied.'
      );
    }
  }

  const allowedEditable = new Set(input.request.editableFields);
  const checked = sanitizePatch(input.patch);
  if (!checked.ok || !checked.sanitized) {
    return fail(
      checked.code ?? 'invalid-patch',
      checked.reason ?? 'Invalid update patch.'
    );
  }
  for (const field of Object.keys(checked.sanitized)) {
    if (!allowedEditable.has(field)) {
      return fail(
        'update-request-field-forbidden',
        `Field "${field}" is not editable in this Update Request.`
      );
    }
    if (input.decision !== undefined && field === 'status') {
      return fail(
        'update-request-field-forbidden',
        'Field "status" is controlled by the approve/decline decision and cannot be patched directly.'
      );
    }
    if (
      input.decision === 'approve' &&
      !normalizeRowScalarEquality(
        input.row.values[field],
        checked.sanitized[field]
      )
    ) {
      return fail(
        'self-approval-forbidden',
        `Approver cannot modify field "${field}" in the same submission that approves and locks the row.`
      );
    }
  }

  const nextValues: Record<string, RowScalarValue> = { ...input.row.values };
  const changedFieldSet = new Set<string>();
  for (const [key, val] of Object.entries(checked.sanitized)) {
    if (!normalizeRowScalarEquality(nextValues[key], val)) {
      changedFieldSet.add(key);
    }
    nextValues[key] = val;
  }

  if (input.decision === 'approve') {
    if (!normalizeRowScalarEquality(nextValues.status, 'Approved')) {
      changedFieldSet.add('status');
    }
    nextValues.status = 'Approved';
  } else if (input.decision === 'decline') {
    if (!normalizeRowScalarEquality(nextValues.status, 'Declined')) {
      changedFieldSet.add('status');
    }
    nextValues.status = 'Declined';
  }

  const nextRow: RowAutomationRow =
    input.decision === 'approve'
      ? {
          ...input.row,
          lockApprovedAt: timestamp,
          lockApprovedBy: input.actor.actorId,
          locked: true,
          lockedReason: `Approved via Update Request ${input.request.requestId}`,
          revision: input.row.revision + 1,
          values: nextValues,
        }
      : {
          ...input.row,
          lastEditedBy: input.actor.actorId,
          pendingProposers: appendProposer(
            input.row.pendingProposers,
            input.actor
          ),
          revision: input.row.revision + 1,
          values: nextValues,
        };

  const nextStatus: RowUpdateRequestStatus =
    input.decision === 'approve'
      ? 'approved'
      : input.decision === 'decline'
        ? 'declined'
        : 'submitted';

  const nextRequest: RowUpdateRequest = {
    ...input.request,
    decision: input.decision,
    status: nextStatus,
    submittedAt: timestamp,
    submittedBy: input.actor.actorId,
    submittedPatch: checked.sanitized,
  };

  const changedFields = [...changedFieldSet].sort(compareCodeUnit);
  const primaryRun: RowAutomationRunRecord = {
    actorId: input.actor.actorId,
    actorIsAgent: input.actor.isAgent,
    changedFields,
    correlationId,
    hopDepth: 0,
    idempotencyKey,
    requestId: input.request.requestId,
    rowId: nextRow.id,
    runId: makeDeterministicId('run', [idempotencyKey, 'ok']),
    status: 'executed',
    tableId: input.request.tableId,
    timestamp,
    triggerKind: 'updateRequest',
    webhookCount: 0,
  };

  const allRuns: RowAutomationRunRecord[] = [primaryRun];
  const allRequests: RowUpdateRequest[] = [];
  const allWebhooks: PlannedWebhookDispatch[] = [];
  let finalRow = nextRow;
  let finalCode: RowAutomationErrorCode | undefined;
  let finalReason: string | undefined;

  if (input.rules && input.rules.length > 0 && changedFields.length > 0) {
    const cascade = evaluateRowTriggers({
      actor: input.actor,
      afterRow: nextRow,
      beforeRow: input.row,
      completedIdempotencyKeys: input.completedIdempotencyKeys,
      correlationId,
      hopDepth: 1,
      maxHops: input.maxHops,
      nowMs: input.nowMs,
      rules: input.rules,
      tableId: input.request.tableId,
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
    request: nextRequest,
    row: finalRow,
    runs: allRuns,
  };
}

/**
 * Dual-control unlock for an approval-locked row.
 * Never callable from trigger rules, cron jobs, or Update Requests.
 * Requires a distinct non-agent approver and clears approval lock metadata.
 */
export function unlockApprovedRow(
  input: UnlockApprovedRowInput
): RowAutomationExecutionResult {
  const timestamp = new Date(input.nowMs).toISOString();
  const correlationId = makeDeterministicId('corr', [
    input.tableId,
    input.row.id,
    'unlock',
    input.nowMs,
  ]);
  const idempotencyKey = makeDeterministicId('unlock', [
    input.tableId,
    input.row.id,
    input.row.revision,
    input.actor.actorId,
    input.nowMs,
  ]);

  const fail = (
    code: RowAutomationErrorCode,
    reason: string
  ): RowAutomationExecutionResult => ({
    code,
    createdUpdateRequests: [],
    ok: false,
    pendingWebhooks: [],
    reason,
    row: input.row,
    runs: [
      {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields: [],
        correlationId,
        hopDepth: 0,
        idempotencyKey,
        reason,
        rowId: input.row.id,
        runId: makeDeterministicId('run', [idempotencyKey, code]),
        status: 'blocked',
        tableId: input.tableId,
        timestamp,
        triggerKind: 'unlock',
        webhookCount: 0,
      },
    ],
  });

  if (!input.row.locked) {
    return fail('row-not-locked', 'Row is not locked.');
  }
  const actorId = input.actor.actorId.trim();
  if (!actorId) {
    return fail(
      'actor-required',
      'An authenticated actor is required to unlock.'
    );
  }
  if (input.actor.isSystem) {
    return fail(
      'system-actor-forbidden',
      'System actors cannot unlock approval-locked rows.'
    );
  }
  if (input.actor.isAgent && !input.allowAgentApproval) {
    return fail(
      'agent-approver-forbidden',
      'AI agents cannot unlock approval-locked rows.'
    );
  }
  if (
    input.row.lockApprovedBy &&
    input.row.lockApprovedBy.trim().toLowerCase() === actorId.toLowerCase()
  ) {
    return fail(
      'duplicate-unlock-approver',
      'Dual-control unlock requires an approver distinct from the original approver.'
    );
  }
  const proposers = collectRowProposers(input.row);
  if (proposers.has(actorId.toLowerCase())) {
    return fail(
      'self-approval-forbidden',
      'Dual-control unlock requires an approver who did not author or propose the locked row.'
    );
  }

  const nextValues: Record<string, RowScalarValue> = { ...input.row.values };
  const changedFields: string[] = [];
  if (nextValues.status === 'Approved') {
    nextValues.status = 'Pending Review';
    changedFields.push('status');
  }

  const unlockedRow: RowAutomationRow = {
    ...input.row,
    lockApprovedAt: undefined,
    lockApprovedBy: undefined,
    locked: false,
    lockedReason: undefined,
    pendingProposers: appendProposer(input.row.pendingProposers, input.actor),
    revision: input.row.revision + 1,
    values: nextValues,
  };

  return {
    createdUpdateRequests: [],
    ok: true,
    pendingWebhooks: [],
    row: unlockedRow,
    runs: [
      {
        actorId,
        actorIsAgent: input.actor.isAgent,
        changedFields,
        correlationId,
        hopDepth: 0,
        idempotencyKey,
        reason: input.reason ?? 'Dual-control unlock cleared prior approval.',
        rowId: unlockedRow.id,
        runId: makeDeterministicId('run', [idempotencyKey, 'ok']),
        status: 'executed',
        tableId: input.tableId,
        timestamp,
        triggerKind: 'unlock',
        webhookCount: 0,
      },
    ],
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
