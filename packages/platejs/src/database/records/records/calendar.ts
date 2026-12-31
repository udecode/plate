import type { BasesCalendarConfig, BasesEvaluatedRow } from './bases-types';
import {
  MS_PER_DAY,
  formatIsoDate,
  getUtcDayOfWeek,
  parseIsoDate,
} from './dates';
import {
  CALENDAR_DATE_CANDIDATES,
  CALENDAR_END_CANDIDATES,
  firstPresentField,
  readProjectedRowField,
  resolveRowLabel,
} from './projection';
import { formatFormulaScalar } from './scalars';

const MAX_CALENDAR_ROWS = 500;

const DEFAULT_MAX_CHIPS_PER_DAY = 3;

const HARD_MAX_CHIPS_PER_DAY = 12;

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

const MONTH_NAMES = [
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
] as const;

/**
 * Projects rows onto a UTC Calendar month (6x7) or week (7-day) grid with
 * grid-clipped multi-day spans, `+N more` overflow counts, and an unscheduled tray.
 */
export function projectCalendarView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesCalendarConfig
): CalendarProjection {
  const diagnostics: string[] = [];
  const mode: 'month' | 'week' = config?.mode === 'week' ? 'week' : 'month';
  const weekStart: 'monday' | 'sunday' =
    config?.weekStart === 'sunday' ? 'sunday' : 'monday';
  const rawChips = config?.maxChipsPerDay;
  const maxChipsPerDay = Math.max(
    1,
    Math.min(
      HARD_MAX_CHIPS_PER_DAY,
      typeof rawChips === 'number' && Number.isFinite(rawChips)
        ? Math.trunc(rawChips)
        : DEFAULT_MAX_CHIPS_PER_DAY
    )
  );

  const dateField =
    config?.dateField ?? firstPresentField(rows, CALENDAR_DATE_CANDIDATES);
  const endDateField =
    config?.endDateField ?? firstPresentField(rows, CALENDAR_END_CANDIDATES);

  const boundedRows = rows.slice(0, MAX_CALENDAR_ROWS);
  if (rows.length > MAX_CALENDAR_ROWS) {
    diagnostics.push(
      `Calendar capped at ${MAX_CALENDAR_ROWS} rows (${rows.length - MAX_CALENDAR_ROWS} omitted)`
    );
  }

  const parsedRows: Array<{
    endDay: number;
    row: BasesEvaluatedRow;
    startDay: number;
  }> = [];
  const unscheduled: BasesEvaluatedRow[] = [];

  for (const row of boundedRows) {
    const startDay = parseIsoDate(
      formatFormulaScalar(readProjectedRowField(row, dateField))
    );
    if (startDay === null) {
      unscheduled.push(row);
      continue;
    }
    const rawEnd =
      endDateField && endDateField !== dateField
        ? parseIsoDate(
            formatFormulaScalar(readProjectedRowField(row, endDateField))
          )
        : null;
    let endDay = rawEnd ?? startDay;
    if (endDay < startDay) {
      diagnostics.push(
        `Calendar row "${row.id}" has end date before start date; clamped to start date`
      );
      endDay = startDay;
    }
    parsedRows.push({ endDay, row, startDay });
  }

  let anchorDay: number | null = null;
  if (config?.anchorDate) {
    anchorDay = parseIsoDate(config.anchorDate);
  }
  if (anchorDay === null && typeof config?.month === 'string') {
    const monthMatch = /^(\d{4})-(\d{2})$/.exec(config.month.trim());
    if (monthMatch) {
      anchorDay = parseIsoDate(`${monthMatch[1]}-${monthMatch[2]}-01`);
    }
  }
  if (anchorDay === null && parsedRows.length > 0) {
    anchorDay = parsedRows[0].startDay;
  }
  if (anchorDay === null) {
    anchorDay = parseIsoDate('2026-01-01') ?? 20_454;
  }

  const anchorDateObj = new Date(anchorDay * MS_PER_DAY);
  const anchorYear = anchorDateObj.getUTCFullYear();
  const anchorMonth0 = anchorDateObj.getUTCMonth();
  const anchorIso = formatIsoDate(anchorDay);
  const firstOfMonth = new Date(0);
  firstOfMonth.setUTCFullYear(anchorYear, anchorMonth0, 1);
  firstOfMonth.setUTCHours(0, 0, 0, 0);
  const firstOfMonthDay = Math.floor(firstOfMonth.getTime() / MS_PER_DAY);
  const baseDay = mode === 'week' ? anchorDay : firstOfMonthDay;
  const baseDow = getUtcDayOfWeek(baseDay);
  const baseOffset = weekStart === 'sunday' ? baseDow : (baseDow + 6) % 7;
  const gridStartDay = baseDay - baseOffset;
  const totalGridDays = mode === 'week' ? 7 : 42;
  const gridEndDay = gridStartDay + totalGridDays - 1;
  const gridDayNumbers: number[] = [];
  for (let i = 0; i < totalGridDays; i += 1) {
    gridDayNumbers.push(gridStartDay + i);
  }
  const eventsByDay = new Map<number, BasesEvaluatedRow[]>();

  // Clip every multi-day span strictly to [gridStartDay, gridEndDay] before iterating.
  for (const entry of parsedRows) {
    if (entry.endDay < gridStartDay || entry.startDay > gridEndDay) continue;
    const clippedStart = Math.max(entry.startDay, gridStartDay);
    const clippedEnd = Math.min(entry.endDay, gridEndDay);
    for (let d = clippedStart; d <= clippedEnd; d += 1) {
      const list = eventsByDay.get(d) ?? [];
      list.push(entry.row);
      eventsByDay.set(d, list);
    }
  }

  const weeks: CalendarWeekRow[] = [];
  for (let w = 0; w < gridDayNumbers.length; w += 7) {
    const weekDays = gridDayNumbers.slice(w, w + 7);
    const weekStartDay = weekDays[0] ?? gridStartDay;
    const weekEndDay = weekDays.at(-1) ?? gridEndDay;

    const days: CalendarDayCell[] = weekDays.map((dayNumber) => {
      const iso = formatIsoDate(dayNumber);
      const dObj = new Date(dayNumber * MS_PER_DAY);
      const events = eventsByDay.get(dayNumber) ?? [];
      const visibleEvents = events.slice(0, maxChipsPerDay);
      return {
        date: iso,
        dayNumber,
        dayOfMonth: dObj.getUTCDate(),
        events,
        inCurrentMonth:
          mode === 'week' ||
          (dObj.getUTCFullYear() === anchorYear &&
            dObj.getUTCMonth() === anchorMonth0),
        overflowCount: Math.max(0, events.length - visibleEvents.length),
        visibleEvents,
      };
    });

    const spans: CalendarSpanEvent[] = [];
    for (const entry of parsedRows) {
      if (entry.endDay < weekStartDay || entry.startDay > weekEndDay) continue;
      const segStart = Math.max(entry.startDay, weekStartDay);
      const segEnd = Math.min(entry.endDay, weekEndDay);
      spans.push({
        continuesAfter: entry.endDay > weekEndDay,
        continuesBefore: entry.startDay < weekStartDay,
        endDate: formatIsoDate(entry.endDay),
        id: entry.row.id,
        label: resolveRowLabel(entry.row),
        row: entry.row,
        spanDays: segEnd - segStart + 1,
        startCol: segStart - weekStartDay,
        startDate: formatIsoDate(entry.startDay),
      });
    }

    weeks.push({ days, spans });
  }

  return {
    anchorDate: anchorIso,
    diagnostics,
    gridEndDate: formatIsoDate(gridEndDay),
    gridStartDate: formatIsoDate(gridStartDay),
    maxChipsPerDay,
    mode,
    monthLabel: `${MONTH_NAMES[anchorMonth0]} ${anchorYear}`,
    unscheduled,
    weeks,
    weekStart,
  };
}
