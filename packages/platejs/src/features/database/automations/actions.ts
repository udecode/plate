import { sha256HexSync } from '../../../internal/edge-crypto';
import {
  canonicalAutomationJson,
  checkRowApprovalSod,
  compareCodeUnit,
  isBlockedAutomationKey,
  isValidRowScalarValue,
  normalizeRowScalarEquality,
} from './conditions';
import {
  MAX_ACTIONS_PER_RULE,
  type PlannedWebhookDispatch,
  type RowActionStep,
  type RowAutomationActor,
  type RowAutomationErrorCode,
  type RowAutomationRow,
  type RowAutomationRunRecord,
  type RowScalarValue,
  type RowUpdateRequest,
} from './model';
import { createRowUpdateRequest, normalizeFieldList } from './requests';

export function sanitizePatch(
  patch: Readonly<Record<string, RowScalarValue>>
): Readonly<{
  code?: RowAutomationErrorCode;
  ok: boolean;
  reason?: string;
  sanitized?: Record<string, RowScalarValue>;
}> {
  const sanitized: Record<string, RowScalarValue> = {};
  for (const key of Object.keys(patch)) {
    if (isBlockedAutomationKey(key)) {
      return {
        code: 'invalid-patch',
        ok: false,
        reason: `Blocked field key "${key}".`,
      };
    }
    const value = patch[key];
    if (!isValidRowScalarValue(value)) {
      return {
        code: 'invalid-patch',
        ok: false,
        reason: `Unsupported scalar value for field "${key}".`,
      };
    }
    sanitized[key] = Array.isArray(value) ? [...value] : value;
  }
  return { ok: true, sanitized };
}

export function appendProposer(
  existing: readonly string[] | undefined,
  actor: RowAutomationActor
): readonly string[] {
  const set = new Set<string>(existing);
  if (!actor.isSystem && actor.actorId.trim()) {
    set.add(actor.actorId.trim());
  }
  return [...set].sort(compareCodeUnit);
}

export function makeDeterministicId(
  prefix: string,
  parts: readonly unknown[]
): string {
  return `${prefix}_${sha256HexSync(canonicalAutomationJson(parts)).slice(0, 20)}`;
}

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

  function blocked(
    code: RowAutomationErrorCode | undefined,
    reason: string | undefined
  ): ReturnType<typeof applyActionSteps> {
    return {
      changedFields: [],
      code,
      createdUpdateRequests: [],
      ok: false,
      pendingWebhooks: [],
      reason,
      row: input.row,
      run: {
        actorId: input.actor.actorId,
        actorIsAgent: input.actor.isAgent,
        buttonId: input.buttonId,
        changedFields: [],
        correlationId: input.correlationId,
        hopDepth: input.hopDepth,
        idempotencyKey: input.idempotencyKey,
        reason,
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

  if (input.actions.length > MAX_ACTIONS_PER_RULE) {
    return blocked(
      'step-limit-exceeded',
      `Action step count exceeds maximum of ${MAX_ACTIONS_PER_RULE}.`
    );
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
        return blocked(
          'row-approved-locked',
          'Row is locked and cannot be modified.'
        );
      }
      const checked = sanitizePatch(step.patch);
      if (!checked.ok || !checked.sanitized) {
        return blocked(checked.code ?? 'invalid-patch', checked.reason);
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
        return blocked(
          'system-actor-forbidden',
          'Automated rules and schedules cannot execute approveAndLock.'
        );
      }
      if (currentRow.locked) {
        return blocked(
          'row-approved-locked',
          'Row is already approved and locked.'
        );
      }
      const sod = checkRowApprovalSod({
        actor: input.actor,
        allowAgentApproval: input.allowAgentApproval,
        enforceDistinctApprover: true,
        row: currentRow,
      });
      if (!sod.ok) {
        return blocked(sod.code, sod.reason);
      }
      const nextValues: Record<string, RowScalarValue> = {
        ...currentRow.values,
      };
      if (step.patch) {
        const checked = sanitizePatch(step.patch);
        if (!checked.ok || !checked.sanitized) {
          return blocked(checked.code ?? 'invalid-patch', checked.reason);
        }
        for (const [key, val] of Object.entries(checked.sanitized)) {
          if (
            key !== 'status' &&
            !normalizeRowScalarEquality(nextValues[key], val)
          ) {
            return blocked(
              'self-approval-forbidden',
              `Approver cannot modify non-status field "${key}" while approving and locking a row.`
            );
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
        return blocked('row-approved-locked', 'Row is already locked.');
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
        return blocked(reqResult.code, reqResult.reason);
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
