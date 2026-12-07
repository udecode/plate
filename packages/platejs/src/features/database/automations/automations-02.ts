import { sha256HexSync } from '../../../internal/edge-crypto';
import {
  canonicalAutomationJson,
  collectRowProposers,
  compareCodeUnit,
  type CreateRowUpdateRequestInput,
  DEFAULT_MAX_CASCADE_HOPS,
  DEFAULT_UPDATE_REQUEST_TTL_SEC,
  HARD_MAX_CASCADE_HOPS,
  isBlockedAutomationKey,
  isValidRowScalarValue,
  MAX_CRON_LOOKBACK_MINUTES,
  MAX_DAYS_PER_MONTH,
  MAX_UPDATE_REQUEST_TTL_SEC,
  parseCronField,
  type ParsedCronExpression,
  type ProjectedUpdateRequestView,
  type RowAutomationActor,
  type RowAutomationErrorCode,
  type RowAutomationRow,
  type RowScalarValue,
  type RowUpdateRequest,
} from './automations-01';

/**
 * Strict 5-field UTC Vixie cron parser (`min hour dom month dow`).
 * - Supports `*`, integers, `a-b`, `*\/n`, `a-b/n`, comma lists.
 * - Normalizes Sunday `7 -> 0` after range expansion (`5-7` -> `{5,6,0}`).
 * - Uses POSIX/Vixie OR semantics when both `dom` and `dow` are restricted.
 * - Rejects impossible static `(dom, month)` pairs (e.g. `0 0 30 2 *`) while permitting leap day `0 0 29 2 *`.
 */
export function parseCronExpression(
  expression: string
): ParsedCronExpression | null {
  if (typeof expression !== 'string') return null;
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return null;

  const [rawMin, rawHour, rawDom, rawMonth, rawDow] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minutes = parseCronField(rawMin, 0, 59, false);
  const hours = parseCronField(rawHour, 0, 23, false);
  const daysOfMonth = parseCronField(rawDom, 1, 31, false);
  const months = parseCronField(rawMonth, 1, 12, false);
  const daysOfWeek = parseCronField(rawDow, 0, 7, true);

  if (!minutes || !hours || !daysOfMonth || !months || !daysOfWeek) {
    return null;
  }

  const domWildcard = rawDom === '*';
  const dowWildcard = rawDow === '*';

  // Reject impossible calendar combinations when DOM is explicitly constrained and DOW is wildcard.
  if (!domWildcard && dowWildcard) {
    let anyPossibleDate = false;
    for (const month of months) {
      const maxDays = MAX_DAYS_PER_MONTH[month] ?? 0;
      for (const dom of daysOfMonth) {
        if (dom <= maxDays) {
          anyPossibleDate = true;
          break;
        }
      }
      if (anyPossibleDate) break;
    }
    if (!anyPossibleDate) return null;
  }

  return {
    daysOfMonth,
    daysOfWeek,
    domWildcard,
    dowWildcard,
    expression: trimmed,
    hours,
    minutes,
    months,
  };
}

function matchesParsedCron(parsed: ParsedCronExpression, date: Date): boolean {
  const minute = date.getUTCMinutes();
  const hour = date.getUTCHours();
  const dom = date.getUTCDate();
  const month = date.getUTCMonth() + 1;
  const dow = date.getUTCDay();

  if (
    !parsed.minutes.has(minute) ||
    !parsed.hours.has(hour) ||
    !parsed.months.has(month)
  ) {
    return false;
  }

  const domMatch = parsed.daysOfMonth.has(dom);
  const dowMatch = parsed.daysOfWeek.has(dow);

  if (!parsed.domWildcard && !parsed.dowWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/** Formats utc minute slot from `utcMs` into canonical display or wire text in the row automations, cron, and update-request engine. */
export function formatUtcMinuteSlot(utcMs: number): string {
  const d = new Date(Math.floor(utcMs / 60_000) * 60_000);
  const year = String(d.getUTCFullYear()).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}Z`;
}

/** Returns whether the given input satisfies the cron due check in the row automations, cron, and update-request engine. */
export function isCronDue(expression: string, nowMs: number): boolean {
  if (!Number.isFinite(nowMs)) return false;
  const parsed = parseCronExpression(expression);
  if (!parsed) return false;
  return matchesParsedCron(
    parsed,
    new Date(Math.floor(nowMs / 60_000) * 60_000)
  );
}

/** Computes deterministic cron slot key from `expression`, `nowMs` in the row automations, cron, and update-request engine. */
export function computeCronSlotKey(
  expression: string,
  nowMs: number
): string | null {
  if (!isCronDue(expression, nowMs)) return null;
  return formatUtcMinuteSlot(nowMs);
}

/**
 * Enumerates every due UTC minute slot strictly in `(afterMs, upToMs]`,
 * clamped to a bounded lookback window and `maxSlots` so infrequent Worker ticks
 * never skip due rules and cannot DoS CPU.
 */
export function enumerateDueCronSlots(
  expression: string,
  afterMs: number,
  upToMs: number,
  maxSlots = 60
): readonly string[] {
  if (
    !Number.isFinite(afterMs) ||
    !Number.isFinite(upToMs) ||
    upToMs < afterMs
  ) {
    return [];
  }
  const parsed = parseCronExpression(expression);
  if (!parsed) return [];

  const cap = Math.max(1, Math.min(1440, Math.floor(maxSlots)));
  const endMinuteMs = Math.floor(upToMs / 60_000) * 60_000;
  const earliestAllowedMs = endMinuteMs - MAX_CRON_LOOKBACK_MINUTES * 60_000;
  const rawStartMinuteMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000;
  const startMinuteMs = Math.max(rawStartMinuteMs, earliestAllowedMs);

  if (startMinuteMs > endMinuteMs) return [];

  const slots: string[] = [];
  for (let ms = startMinuteMs; ms <= endMinuteMs; ms += 60_000) {
    if (matchesParsedCron(parsed, new Date(ms))) {
      slots.push(formatUtcMinuteSlot(ms));
      if (slots.length >= cap) break;
    }
  }
  return slots;
}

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

export function clampMaxHops(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return DEFAULT_MAX_CASCADE_HOPS;
  }
  return Math.max(1, Math.min(HARD_MAX_CASCADE_HOPS, Math.floor(requested)));
}

export function makeDeterministicId(
  prefix: string,
  parts: readonly unknown[]
): string {
  return `${prefix}_${sha256HexSync(canonicalAutomationJson(parts)).slice(0, 20)}`;
}
