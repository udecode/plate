import { sha256HexSync } from '../../../internal/edge-crypto';
import {
  canonicalAutomationJson,
  collectRowProposers,
  compareCodeUnit,
  isBlockedAutomationKey,
} from './conditions';
import {
  DEFAULT_UPDATE_REQUEST_TTL_SEC,
  MAX_UPDATE_REQUEST_TTL_SEC,
  type CreateRowUpdateRequestInput,
  type ProjectedUpdateRequestView,
  type RowAutomationErrorCode,
  type RowAutomationRow,
  type RowScalarValue,
  type RowUpdateRequest,
} from './model';

export function normalizeFieldList(
  fields: readonly string[]
): readonly string[] {
  const unique = new Set<string>();
  for (const field of fields) {
    const trimmed = field.trim();
    if (!trimmed || isBlockedAutomationKey(trimmed)) continue;
    unique.add(trimmed);
  }
  return [...unique].sort(compareCodeUnit);
}

/**
 * Computes a deterministic SHA-256 digest over ONLY the visible and editable
 * fields of an Update Request so unrelated column mutations never break open links.
 */
export function computeUpdateRequestFieldDigest(
  row: RowAutomationRow,
  visibleFields: readonly string[],
  editableFields: readonly string[]
): string {
  const scopedFields = normalizeFieldList([
    ...visibleFields,
    ...editableFields,
  ]);
  const projected: Record<string, RowScalarValue> = {};
  for (const field of scopedFields) {
    projected[field] = Object.hasOwn(row.values, field)
      ? (row.values[field] ?? null)
      : null;
  }
  return sha256HexSync(
    canonicalAutomationJson({
      editableFields: normalizeFieldList(editableFields),
      rowId: row.id,
      values: projected,
      visibleFields: normalizeFieldList(visibleFields),
    })
  );
}

/** Constructs row update request from `input` for the row automations, cron, and update-request engine. */
export function createRowUpdateRequest(
  input: CreateRowUpdateRequestInput
): Readonly<{
  code?: RowAutomationErrorCode;
  ok: boolean;
  reason?: string;
  request?: RowUpdateRequest;
}> {
  const requesterId = input.requesterId.trim();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  if (!requesterId) {
    return {
      code: 'actor-required',
      ok: false,
      reason: 'Update request requires a requester identity.',
    };
  }
  if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return {
      code: 'recipient-invalid',
      ok: false,
      reason: 'Update request requires a valid recipient email address.',
    };
  }

  const allowDecision = input.allowDecision === true;
  if (allowDecision) {
    const proposers = collectRowProposers(input.row, requesterId);
    if (proposers.has(recipientEmail)) {
      return {
        code: 'self-approval-forbidden',
        ok: false,
        reason:
          'Approval recipient cannot be the requester or an existing row contributor.',
      };
    }
  }

  const editableFields = normalizeFieldList(input.editableFields);
  const visibleFields = normalizeFieldList([
    ...(input.visibleFields ?? []),
    ...editableFields,
  ]);
  if (editableFields.length === 0 && !allowDecision) {
    return {
      code: 'field-forbidden',
      ok: false,
      reason:
        'Update request must include at least one editable field or a decision.',
    };
  }

  const ttlSec = Math.max(
    60,
    Math.min(
      MAX_UPDATE_REQUEST_TTL_SEC,
      Math.floor(input.ttlSec ?? DEFAULT_UPDATE_REQUEST_TTL_SEC)
    )
  );
  const createdAt = new Date(input.nowMs).toISOString();
  const expiresAt = new Date(input.nowMs + ttlSec * 1000).toISOString();
  const fieldDigest = computeUpdateRequestFieldDigest(
    input.row,
    visibleFields,
    editableFields
  );
  const requestId =
    input.requestId?.trim() ||
    `ur_${sha256HexSync(
      canonicalAutomationJson([
        input.tableId,
        input.row.id,
        input.row.revision,
        requesterId,
        recipientEmail,
        input.nowMs,
        fieldDigest,
      ])
    ).slice(0, 20)}`;

  return {
    ok: true,
    request: {
      allowDecision,
      createdAt,
      editableFields,
      expiresAt,
      fieldDigest,
      message: input.message,
      recipientEmail,
      requestId,
      requesterId,
      rowId: input.row.id,
      rowRevision: input.row.revision,
      status: 'pending',
      tableId: input.tableId,
      visibleFields,
    },
  };
}

/**
 * Projects ONLY the request's `visibleFields` and `editableFields` from a single row.
 * Never returns unshared columns or sibling rows.
 */
export function projectUpdateRequestView(
  row: RowAutomationRow,
  request: RowUpdateRequest
): ProjectedUpdateRequestView {
  const visibleValues: Record<string, RowScalarValue> = {};
  const editableValues: Record<string, RowScalarValue> = {};

  for (const field of request.visibleFields) {
    if (isBlockedAutomationKey(field)) continue;
    visibleValues[field] = Object.hasOwn(row.values, field)
      ? (row.values[field] ?? null)
      : null;
  }
  for (const field of request.editableFields) {
    if (isBlockedAutomationKey(field)) continue;
    editableValues[field] = Object.hasOwn(row.values, field)
      ? (row.values[field] ?? null)
      : null;
  }

  return {
    allowDecision: request.allowDecision,
    editableFields: [...request.editableFields],
    editableValues,
    expiresAt: request.expiresAt,
    fieldDigest: request.fieldDigest,
    message: request.message,
    recipientEmail: request.recipientEmail,
    requestId: request.requestId,
    rowId: request.rowId,
    rowRevision: request.rowRevision,
    status: request.status,
    tableId: request.tableId,
    visibleFields: [...request.visibleFields],
    visibleValues,
  };
}
