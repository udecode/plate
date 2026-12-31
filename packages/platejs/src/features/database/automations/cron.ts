import { parseVixieCronField } from '../../../internal/edge-cron';
import {
  MAX_CRON_LIST_ITEMS,
  MAX_CRON_LOOKBACK_MINUTES,
  type ParsedCronExpression,
} from './model';

// Leap-year max days per month (1..12) to reject static impossible dates such as Feb 30 or Apr 31.
const MAX_DAYS_PER_MONTH: readonly number[] = [
  0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,
];

function parseCronField(raw: string, min: number, max: number, isDow = false) {
  const parsed = parseVixieCronField(raw, min, max, {
    allowSingleStep: false,
    maxLength: 256,
    maxListItems: MAX_CRON_LIST_ITEMS,
    maxStep: isDow ? 7 : max - min + 1,
    normalizeSevenToZero: isDow,
    trimField: false,
    wildcardMax: isDow ? 6 : max,
  });
  return parsed.ok ? parsed : null;
}

/**
 * Strict 5-field UTC Vixie cron parser (`min hour dom month dow`).
 * - Supports `*`, integers, `a-b`, `*\/n`, `a-b/n`, comma lists.
 * - Normalizes Sunday `7 -> 0` after range expansion (`5-7` -> `{5,6,0}`).
 * - Runs on either day field when no part of `dom` or `dow` starts with `*`.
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

  const domWildcard = daysOfMonth.wildcard;
  const dowWildcard = daysOfWeek.wildcard;

  // Reject impossible calendar combinations when DOM is explicitly constrained and DOW is wildcard.
  if (!domWildcard && dowWildcard) {
    let anyPossibleDate = false;
    for (const month of months.values) {
      const maxDays = MAX_DAYS_PER_MONTH[month] ?? 0;
      for (const dom of daysOfMonth.values) {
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
    daysOfMonth: daysOfMonth.valueSet,
    daysOfWeek: daysOfWeek.valueSet,
    domWildcard,
    dowWildcard,
    expression: trimmed,
    hours: hours.valueSet,
    minutes: minutes.valueSet,
    months: months.valueSet,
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
    !Number.isFinite(maxSlots) ||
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
