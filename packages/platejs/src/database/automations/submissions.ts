import {
  isProposer,
  isSamePerson,
  refuseActor,
  refuseApproval,
} from './approval';
import { commit, followUp, refuse } from './execution';
import type {
  RowAutomationErrorCode,
  RowAutomationExecutionResult,
  RowUpdateRequest,
  RowUpdateRequestSubmissionResult,
  SubmitRowUpdateRequestInput,
  UnlockApprovedRowInput,
} from './model';
import { approvedRow, contextOf, editedRow, logRun, patchCells } from './plan';
import { computeUpdateRequestFieldDigest, mintId } from './requests';

/** Answers an update request: checks the link, the live row and the person, then writes the patch and the decision. */
export function submitRowUpdateRequest(
  input: SubmitRowUpdateRequestInput
): RowUpdateRequestSubmissionResult {
  const { actor, decision, maxHops, nowMs, request, row } = input;
  const { editableFields, requestId, tableId, visibleFields } = request;
  const { completedIdempotencyKeys } = input;
  const key = input.idempotencyKey?.trim() || `ur_submit:${requestId}`;
  const context = contextOf(
    { actor, completedIdempotencyKeys, maxHops, nowMs, row, tableId },
    key,
    {
      correlation: [tableId, request.rowId, requestId],
      source: { requestId, triggerKind: 'updateRequest' },
    }
  );
  const fail = (
    code: RowAutomationErrorCode,
    reason: string,
    next: RowUpdateRequest = request
  ) => ({ ...refuse(context, { code, reason }), request: next });

  if (request.status !== 'pending') {
    return fail(
      'update-request-already-consumed',
      `Update request is already ${request.status}.`
    );
  }
  // A date that nobody can read gives `NaN`, so the link counts as expired.
  if (!(nowMs < Date.parse(request.expiresAt))) {
    return fail('update-request-expired', 'Update request link has expired.', {
      ...request,
      status: 'expired',
    });
  }
  if (row.locked) {
    return fail(
      'row-approved-locked',
      'Row is locked and cannot accept external updates.'
    );
  }
  if (
    computeUpdateRequestFieldDigest(row, visibleFields, editableFields) !==
    request.fieldDigest
  ) {
    return fail(
      'update-request-revision-drift',
      'Scoped row fields changed since this Update Request was issued.'
    );
  }
  if (decision && !request.allowDecision) {
    return fail(
      'update-request-decision-forbidden',
      'This Update Request does not permit an approve/decline decision.'
    );
  }
  const { allowAgentApproval, enforceDistinctApprover } = input;
  const { requesterId } = request;
  const sod = decision
    ? refuseApproval({
        actor,
        allowAgentApproval,
        enforceDistinctApprover,
        requesterId,
        row,
      })
    : null;
  if (sod) return fail(sod.code, sod.reason);
  const patch = patchCells(row, input.patch);
  if ('code' in patch) return fail(patch.code, patch.reason);
  for (const field of Object.keys(patch.patch)) {
    if (!editableFields.includes(field)) {
      return fail(
        'update-request-field-forbidden',
        `Field "${field}" is not editable in this Update Request.`
      );
    }
    if (decision && field === 'status') {
      return fail(
        'update-request-field-forbidden',
        'Field "status" is controlled by the approve/decline decision and cannot be patched directly.'
      );
    }
    if (decision === 'approve' && patch.changed.includes(field)) {
      return fail(
        'self-approval-forbidden',
        `Approver cannot modify field "${field}" in the same submission that approves and locks the row.`
      );
    }
  }

  const isApproved = decision === 'approve';
  const answer = { status: isApproved ? 'Approved' : 'Declined' };
  const isMoved = decision && row.values.status !== answer.status;
  const changedFields = [...patch.changed, ...(isMoved ? ['status'] : [])];
  const values = decision ? { ...patch.values, ...answer } : patch.values;
  const reason = `Approved via Update Request ${requestId}`;
  const next = isApproved
    ? approvedRow(row, context, reason, values)
    : editedRow(row, actor, values);
  const out = commit(
    [
      { kind: 'write', row: next },
      logRun(context, {
        changedFields: changedFields.sort(),
        runId: mintId('run', [key, 'ok']),
        status: 'executed',
      }),
    ],
    context
  );
  return {
    ...followUp(out, context, input.rules),
    request: {
      ...request,
      decision,
      status: decision ? (isApproved ? 'approved' : 'declined') : 'submitted',
      submittedAt: new Date(nowMs).toISOString(),
      submittedBy: actor.actorId,
      submittedPatch: patch.patch,
    },
  };
}

/**
 * Takes the approval lock off a row. It needs a second person, who neither approved the row nor wrote to it.
 * No rule, schedule or update request can call it.
 */
export function unlockApprovedRow(
  input: UnlockApprovedRowInput
): RowAutomationExecutionResult {
  const { actor, nowMs, row, tableId } = input;
  const actorId = actor.actorId.trim();
  const place = [tableId, row.id];
  const key = mintId('unlock', [...place, row.revision, actor.actorId, nowMs]);
  const context = contextOf({ actor, nowMs, row, tableId }, key, {
    correlation: [...place, 'unlock', nowMs],
    source: { triggerKind: 'unlock' },
  });
  if (!row.locked) {
    return refuse(context, {
      code: 'row-not-locked',
      reason: 'Row is not locked.',
    });
  }
  const barred = refuseActor(actor, input.allowAgentApproval, {
    needed: 'to unlock',
    verb: 'unlock approval-locked',
  });
  if (barred) return refuse(context, barred);
  if (isSamePerson(row.lockApprovedBy, actorId)) {
    return refuse(context, {
      code: 'duplicate-unlock-approver',
      reason:
        'Dual-control unlock requires an approver distinct from the original approver.',
    });
  }
  if (isProposer(row, actorId)) {
    return refuse(context, {
      code: 'self-approval-forbidden',
      reason:
        'Dual-control unlock requires an approver who did not author or propose the locked row.',
    });
  }
  const isReset = row.values.status === 'Approved';
  const status = { status: 'Pending Review' };
  const next = {
    ...editedRow(row, actor, { ...row.values, ...(isReset ? status : {}) }),
    lastEditedBy: row.lastEditedBy,
    lockApprovedAt: undefined,
    lockApprovedBy: undefined,
    locked: false,
    lockedReason: undefined,
  };
  return commit(
    [
      { kind: 'write', row: next },
      logRun(context, {
        actorId,
        changedFields: isReset ? ['status'] : [],
        reason: input.reason ?? 'Dual-control unlock cleared prior approval.',
        runId: mintId('run', [key, 'ok']),
        status: 'executed',
      }),
    ],
    context
  );
}
