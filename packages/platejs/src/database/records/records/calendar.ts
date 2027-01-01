import { clampCount } from './aggregation';
import type { BasesCalendarConfig, BasesEvaluatedRow } from './bases-types';
import {
  dateOf,
  dayOf,
  daysFrom,
  formatIsoDate,
  parseIsoDate,
  weekOf,
} from './dates';
import { fieldOf, readProjectedRowField, resolveRowLabel } from './projection';
import { formatFormulaScalar } from './scalars';

const MAX_ROWS = 500;
const DEFAULT_ANCHOR = '2026-01-01';

/** Structured payload carrying `continuesAfter`, `continuesBefore`, `endDate`, `id`, `label`, and more for the records formula and workbook engine. */
export type CalendarSpanEvent = Readonly<{
  continuesAfter: boolean;
  continuesBefore: boolean;
  endDate: string;
  id: string;
  label: string;
  row: BasesEvaluatedRow;
  spanDays: number;
  startCol: number;
  startDate: string;
}>;

/** Structured payload carrying `date`, `dayNumber`, `dayOfMonth`, `events`, `inCurrentMonth`, and more for the records formula and workbook engine. */
export type CalendarDayCell = Readonly<{
  date: string;
  dayNumber: number;
  dayOfMonth: number;
  events: readonly BasesEvaluatedRow[];
  inCurrentMonth: boolean;
  overflowCount: number;
  visibleEvents: readonly BasesEvaluatedRow[];
}>;

/** Structured payload carrying `days`, `spans` for the records formula and workbook engine. */
export type CalendarWeekRow = Readonly<{
  days: readonly CalendarDayCell[];
  spans: readonly CalendarSpanEvent[];
}>;

/** Structured payload carrying `anchorDate`, `diagnostics`, `gridEndDate`, `gridStartDate`, `maxChipsPerDay`, and more for the records formula and workbook engine. */
export type CalendarProjection = Readonly<{
  anchorDate: string;
  diagnostics: readonly string[];
  gridEndDate: string;
  gridStartDate: string;
  maxChipsPerDay: number;
  mode: 'month' | 'week';
  monthLabel: string;
  unscheduled: readonly BasesEvaluatedRow[];
  weeks: readonly CalendarWeekRow[];
  weekStart: 'monday' | 'sunday';
}>;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Projects rows onto a UTC Calendar month (6x7) or week (7-day) grid with
 * grid-clipped multi-day spans, `+N more` overflow counts, and an unscheduled tray.
 */
export function projectCalendarView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesCalendarConfig = {}
): CalendarProjection {
  const diagnostics: string[] = [];
  const mode = config.mode === 'week' ? 'week' : 'month';
  const weekStart = config.weekStart === 'sunday' ? 'sunday' : 'monday';
  const maxChipsPerDay = clampCount(config.maxChipsPerDay, 1, 12, 3);
  const startField = fieldOf(rows, 'calendar', 'dateField', config.dateField);
  const endField = fieldOf(
    rows,
    'calendar',
    'endDateField',
    config.endDateField
  );
  if (rows.length > MAX_ROWS) {
    diagnostics.push(
      `Calendar capped at ${MAX_ROWS} rows (${rows.length - MAX_ROWS} omitted)`
    );
  }

  const unscheduled: BasesEvaluatedRow[] = [];
  const events: Array<{ end: number; row: BasesEvaluatedRow; start: number }> =
    [];
  const dayIn = (row: BasesEvaluatedRow, field: string | undefined) =>
    parseIsoDate(formatFormulaScalar(readProjectedRowField(row, field)));
  for (const row of rows.slice(0, MAX_ROWS)) {
    const start = dayIn(row, startField);
    if (start === null) {
      unscheduled.push(row);
      continue;
    }
    const end = dayIn(row, endField) ?? start;
    if (end < start) {
      diagnostics.push(
        `Calendar row "${row.id}" has end date before start date; clamped to start date`
      );
    }
    events.push({ end: Math.max(start, end), row, start });
  }

  const anchor =
    parseIsoDate(config.anchorDate) ??
    parseIsoDate(`${config.month?.trim()}-01`) ??
    events[0]?.start ??
    Number(parseIsoDate(DEFAULT_ANCHOR));
  const year = dateOf(anchor).getUTCFullYear();
  const month = dateOf(anchor).getUTCMonth();
  const isWeek = mode === 'week';
  const first = weekOf(isWeek ? anchor : dayOf(year, month), weekStart);
  const last = first + (isWeek ? 7 : 42) - 1;
  const weeks: CalendarWeekRow[] = [];
  for (let opens = first; opens <= last; opens += 7) {
    const closes = opens + 6;
    const shown = events.filter(
      ({ end, start }) => end >= opens && start <= closes
    );
    weeks.push({
      days: daysFrom(opens, 7).map((day) => {
        const date = dateOf(day);
        const onDay = shown
          .filter(({ end, start }) => start <= day && day <= end)
          .map(({ row }) => row);
        return {
          date: formatIsoDate(day),
          dayNumber: day,
          dayOfMonth: date.getUTCDate(),
          events: onDay,
          inCurrentMonth:
            isWeek ||
            (date.getUTCFullYear() === year && date.getUTCMonth() === month),
          overflowCount: Math.max(0, onDay.length - maxChipsPerDay),
          visibleEvents: onDay.slice(0, maxChipsPerDay),
        };
      }),
      spans: shown.map(({ end, row, start }) => {
        const from = Math.max(start, opens);
        return {
          continuesAfter: end > closes,
          continuesBefore: start < opens,
          endDate: formatIsoDate(end),
          id: row.id,
          label: resolveRowLabel(row),
          row,
          spanDays: Math.min(end, closes) - from + 1,
          startCol: from - opens,
          startDate: formatIsoDate(start),
        };
      }),
    });
  }
  return {
    anchorDate: formatIsoDate(anchor),
    diagnostics,
    gridEndDate: formatIsoDate(last),
    gridStartDate: formatIsoDate(first),
    maxChipsPerDay,
    mode,
    monthLabel: `${MONTHS[month]} ${year}`,
    unscheduled,
    weeks,
    weekStart,
  };
}
