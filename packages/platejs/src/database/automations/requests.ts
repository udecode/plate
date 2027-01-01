import { sha256HexSync } from '../../internal/edge-crypto';
import { isProposer, type Refusal } from './approval';
import {
  canonicalAutomationJson,
  cellOf,
  isBlockedAutomationKey,
} from './conditions';
import {
  type CreateRowUpdateRequestInput,
  DEFAULT_UPDATE_REQUEST_TTL_SEC,
  MAX_UPDATE_REQUEST_TTL_SEC,
  type ProjectedUpdateRequestView,
  type RowAutomationErrorCode,
  type RowAutomationRow,
  type RowScalarValue,
  type RowUpdateRequest,
} from './model';

/** An id that the same input always gives, so a retry makes nothing twice. It has no dot, which a `webhook-id` forbids. */
export const mintId = (
  prefix: string,
  parts: readonly unknown[],
  size = 20
): string =>
  `${prefix}_${sha256HexSync(canonicalAutomationJson(parts)).slice(0, size)}`;

/** The safe field names of a list, once each and in order. */
export const fieldNames = (names: readonly string[]): readonly string[] =>
  [...new Set(names.map((name) => name.trim()))]
    .filter((name) => !isBlockedAutomationKey(name))
    .sort();

/** Only the named cells of a row. */
export const pickCells = (
  row: RowAutomationRow,
  names: readonly string[]
): Record<string, RowScalarValue> =>
  Object.fromEntries(
    names
      .filter((name) => !isBlockedAutomationKey(name))
      .map((name) => [name, cellOf(row, name)])
  );

/** A digest of the fields that a request shares. A change to any other field keeps its link open. */
export function computeUpdateRequestFieldDigest(
  row: RowAutomationRow,
  visibleFields: readonly string[],
  editableFields: readonly string[]
): string {
  return sha256HexSync(
    canonicalAutomationJson({
      editableFields: fieldNames(editableFields),
      rowId: row.id,
      values: pickCells(row, fieldNames([...visibleFields, ...editableFields])),
      visibleFields: fieldNames(visibleFields),
    })
  );
}

/** Makes a request to one person, or says why it cannot. Nobody who wrote to the row can be asked to approve it. */
export function createRowUpdateRequest(
  input: CreateRowUpdateRequestInput
): Readonly<{
  code?: RowAutomationErrorCode;
  ok: boolean;
  reason?: string;
  request?: RowUpdateRequest;
}> {
  const { nowMs, row, tableId } = input;
  const requesterId = input.requesterId.trim();
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const allowDecision = input.allowDecision === true;
  const editableFields = fieldNames(input.editableFields);
  const refuse = (code: Refusal['code'], reason: string) => ({
    code,
    ok: false,
    reason,
  });
  if (!requesterId) {
    return refuse(
      'actor-required',
      'Update request requires a requester identity.'
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return refuse(
      'recipient-invalid',
      'Update request requires a valid recipient email address.'
    );
  }
  if (allowDecision && isProposer(row, recipientEmail, requesterId)) {
    return refuse(
      'self-approval-forbidden',
      'Approval recipient cannot be the requester or an existing row contributor.'
    );
  }
  if (editableFields.length === 0 && !allowDecision) {
    return refuse(
      'field-forbidden',
      'Update request must include at least one editable field or a decision.'
    );
  }
  const visibleFields = fieldNames([
    ...(input.visibleFields ?? []),
    ...editableFields,
  ]);
  const fieldDigest = computeUpdateRequestFieldDigest(
    row,
    visibleFields,
    editableFields
  );
  const ttlSec = Math.max(
    60,
    Math.min(
      MAX_UPDATE_REQUEST_TTL_SEC,
      Math.floor(input.ttlSec ?? DEFAULT_UPDATE_REQUEST_TTL_SEC)
    )
  );
  return {
    ok: true,
    request: {
      allowDecision,
      createdAt: new Date(nowMs).toISOString(),
      editableFields,
      expiresAt: new Date(nowMs + ttlSec * 1000).toISOString(),
      fieldDigest,
      message: input.message,
      recipientEmail,
      requestId:
        input.requestId?.trim() ||
        mintId('ur', [
          tableId,
          row.id,
          row.revision,
          requesterId,
          recipientEmail,
          nowMs,
          fieldDigest,
        ]),
      requesterId,
      rowId: row.id,
      rowRevision: row.revision,
      status: 'pending',
      tableId,
      visibleFields,
    },
  };
}

/** What the recipient sees: the fields of the request and no other part of the row. */
export function projectUpdateRequestView(
  row: RowAutomationRow,
  request: RowUpdateRequest
): ProjectedUpdateRequestView {
  const { editableFields, visibleFields } = request;
  return {
    allowDecision: request.allowDecision,
    editableFields: [...editableFields],
    editableValues: pickCells(row, editableFields),
    expiresAt: request.expiresAt,
    fieldDigest: request.fieldDigest,
    message: request.message,
    recipientEmail: request.recipientEmail,
    requestId: request.requestId,
    rowId: request.rowId,
    rowRevision: request.rowRevision,
    status: request.status,
    tableId: request.tableId,
    visibleFields: [...visibleFields],
    visibleValues: pickCells(row, visibleFields),
  };
}
