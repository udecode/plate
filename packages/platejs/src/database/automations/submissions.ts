import { appendProposer, makeDeterministicId, sanitizePatch } from './actions';
import {
  checkRowApprovalSod,
  collectRowProposers,
  compareCodeUnit,
  normalizeRowScalarEquality,
} from './conditions';
import { evaluateRowTriggers } from './execution';
import type {
  PlannedWebhookDispatch,
  RowAutomationErrorCode,
  RowAutomationExecutionResult,
  RowAutomationRow,
  RowAutomationRunRecord,
  RowScalarValue,
  RowUpdateRequest,
  RowUpdateRequestStatus,
  RowUpdateRequestSubmissionResult,
  SubmitRowUpdateRequestInput,
  UnlockApprovedRowInput,
} from './model';
import { computeUpdateRequestFieldDigest } from './requests';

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
