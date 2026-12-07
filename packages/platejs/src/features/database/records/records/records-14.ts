import {
  addScaled,
  type BasesCalendarConfig,
  type BasesEvaluatedRow,
  type BasesGalleryConfig,
  type BasesPivotConfig,
  type DecimalValue,
  divScaled,
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaScalar,
  type LedgerSummaryKind,
  scalarToScaled,
  SCALE_FACTOR,
} from './records-01';
import {
  CALENDAR_DATE_CANDIDATES,
  CALENDAR_END_CANDIDATES,
  type CalendarDayCell,
  type CalendarProjection,
  type CalendarSpanEvent,
  type CalendarWeekRow,
  DEFAULT_MAX_CHIPS_PER_DAY,
  formatIsoDate,
  type GalleryCardItem,
  type GalleryProjection,
  getUtcDayOfWeek,
  HARD_MAX_CHIPS_PER_DAY,
  HARD_MAX_PIVOT_CELLS,
  MAX_CALENDAR_ROWS,
  MAX_PIVOT_COL_FIELDS,
  MAX_PIVOT_ROW_FIELDS,
  MS_PER_DAY,
  parseIsoDate,
  type PivotCell,
  type PivotProjection,
  type PivotRow,
} from './records-12';
import {
  firstPresentField,
  MONTH_NAMES,
  readProjectedRowField,
  resolveRowLabel,
} from './records-13';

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

/**
 * Validates Gallery cover URLs via `new URL`, permitting only safe `http:`,
 * `https:`, or clean same-origin root-relative paths while rejecting
 * `javascript:`, `data:`, `vbscript:`, protocol-relative `//`, `/\`, and
 * ASCII control characters.
 */
export function sanitizeGalleryUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) return null;
  if (trimmed.startsWith('/')) {
    try {
      const parsed = new URL(trimmed, 'https://local.invalid');
      if (parsed.origin !== 'https://local.invalid') return null;
      const normalized = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (normalized.startsWith('//') || normalized.startsWith('/\\')) {
        return null;
      }
      return normalized;
    } catch {
      return null;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

/** Projects gallery view from `rows`, `config` into a view-ready structure for the records formula and workbook engine. */
export function projectGalleryView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesGalleryConfig
): GalleryProjection {
  const aspectRatio = config?.aspectRatio ?? '16:9';
  const fit = config?.fit ?? 'cover';
  const coverField =
    config?.coverField ??
    firstPresentField(rows, ['cover', 'image', 'thumbnail', 'avatar']);

  const cards: GalleryCardItem[] = rows.map((row) => {
    const coverRaw = readProjectedRowField(row, coverField);
    const coverUrl = sanitizeGalleryUrl(formatFormulaScalar(coverRaw));
    const fields: Array<{ key: string; value: string }> = [];
    for (const [k, v] of Object.entries(row.values)) {
      if (k === coverField || k === 'file.name') continue;
      const text = formatFormulaScalar(v);
      if (text) fields.push({ key: k, value: text });
    }
    return {
      coverUrl,
      fields,
      id: row.id,
      row,
      title: resolveRowLabel(row),
    };
  });

  return {
    aspectRatio,
    cards,
    fit,
  };
}

export type AggregateAccumulator = {
  budgetExceeded: boolean;
  count: number;
  maxScaled: bigint | null;
  minScaled: bigint | null;
  numericCount: number;
  sumScaled: bigint;
};

export function createAccumulator(): AggregateAccumulator {
  return {
    budgetExceeded: false,
    count: 0,
    maxScaled: null,
    minScaled: null,
    numericCount: 0,
    sumScaled: 0n,
  };
}

export function pushToAccumulator(
  acc: AggregateAccumulator,
  value: FormulaScalar
): void {
  acc.count += 1;
  const scaled = scalarToScaled(value);
  if (scaled === null) return;
  acc.numericCount += 1;
  if (acc.minScaled === null || scaled < acc.minScaled) acc.minScaled = scaled;
  if (acc.maxScaled === null || scaled > acc.maxScaled) acc.maxScaled = scaled;
  if (!acc.budgetExceeded) {
    try {
      acc.sumScaled = addScaled(acc.sumScaled, scaled);
    } catch {
      acc.budgetExceeded = true;
    }
  }
}

export function finalizeAccumulator(
  acc: AggregateAccumulator,
  agg: LedgerSummaryKind
): PivotCell {
  if (agg === 'count') {
    const dec: DecimalValue = {
      kind: 'decimal',
      value: String(acc.count),
    };
    return {
      count: acc.count,
      display: dec.value,
      numericCount: acc.count,
      value: dec,
    };
  }
  if (acc.numericCount === 0) {
    return {
      count: acc.count,
      display: '',
      numericCount: 0,
      value: null,
    };
  }
  if (acc.budgetExceeded && (agg === 'sum' || agg === 'avg')) {
    return {
      count: acc.count,
      display: '#BUDGET!',
      numericCount: acc.numericCount,
      value: { error: '#BUDGET!' },
    };
  }
  let scaledResult: bigint | null = null;
  switch (agg) {
    case 'sum': {
      scaledResult = acc.sumScaled;
      break;
    }
    case 'avg': {
      try {
        scaledResult = divScaled(
          acc.sumScaled,
          BigInt(acc.numericCount) * SCALE_FACTOR
        );
      } catch {
        return {
          count: acc.count,
          display: '#BUDGET!',
          numericCount: acc.numericCount,
          value: { error: '#BUDGET!' },
        };
      }
      break;
    }
    case 'min': {
      scaledResult = acc.minScaled;
      break;
    }
    case 'max': {
      scaledResult = acc.maxScaled;
      break;
    }
  }
  if (scaledResult === null) {
    return {
      count: acc.count,
      display: '',
      numericCount: acc.numericCount,
      value: null,
    };
  }
  const formatted = formatScaledDecimal(scaledResult);
  return {
    count: acc.count,
    display: formatted,
    numericCount: acc.numericCount,
    value: { kind: 'decimal', value: formatted },
  };
}

function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function compareNaturalCodeUnits(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(j);
    const da = ca >= 48 && ca <= 57;
    const db = cb >= 48 && cb <= 57;
    if (da && db) {
      let iEnd = i;
      while (
        iEnd < a.length &&
        a.charCodeAt(iEnd) >= 48 &&
        a.charCodeAt(iEnd) <= 57
      ) {
        iEnd += 1;
      }
      let jEnd = j;
      while (
        jEnd < b.length &&
        b.charCodeAt(jEnd) >= 48 &&
        b.charCodeAt(jEnd) <= 57
      ) {
        jEnd += 1;
      }
      const na = BigInt(a.slice(i, iEnd));
      const nb = BigInt(b.slice(j, jEnd));
      if (na !== nb) return na < nb ? -1 : 1;
      if (iEnd - i !== jEnd - j) return iEnd - i - (jEnd - j);
      i = iEnd;
      j = jEnd;
      continue;
    }
    if (ca !== cb) return ca - cb;
    i += 1;
    j += 1;
  }
  return a.length - b.length;
}

export function mergeAccumulator(
  target: AggregateAccumulator,
  source: AggregateAccumulator
): void {
  target.count += source.count;
  if (source.numericCount === 0) return;
  target.numericCount += source.numericCount;
  if (
    source.minScaled !== null &&
    (target.minScaled === null || source.minScaled < target.minScaled)
  ) {
    target.minScaled = source.minScaled;
  }
  if (
    source.maxScaled !== null &&
    (target.maxScaled === null || source.maxScaled > target.maxScaled)
  ) {
    target.maxScaled = source.maxScaled;
  }
  if (source.budgetExceeded) {
    target.budgetExceeded = true;
  } else if (!target.budgetExceeded) {
    try {
      target.sumScaled = addScaled(target.sumScaled, source.sumScaled);
    } catch {
      target.budgetExceeded = true;
    }
  }
}

/**
 * Projects rows into an exact-decimal multi-dimensional Pivot matrix with
 * collision-free tuple keys, pre-allocation Cartesian cell cap enforcement, and
 * raw-population row/col/grand `avg` totals.
 */
export function projectPivotView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesPivotConfig
): PivotProjection {
  const diagnostics: string[] = [];
  const rowFields = config.rowFields.slice(0, MAX_PIVOT_ROW_FIELDS);
  const colFields = (config.colFields ?? []).slice(0, MAX_PIVOT_COL_FIELDS);
  if (config.rowFields.length > MAX_PIVOT_ROW_FIELDS) {
    diagnostics.push(`Pivot rowFields capped at ${MAX_PIVOT_ROW_FIELDS}`);
  }
  if ((config.colFields?.length ?? 0) > MAX_PIVOT_COL_FIELDS) {
    diagnostics.push(`Pivot colFields capped at ${MAX_PIVOT_COL_FIELDS}`);
  }
  const rawMaxCells = config.maxCells;
  const maxCells = Math.max(
    1,
    Math.min(
      HARD_MAX_PIVOT_CELLS,
      typeof rawMaxCells === 'number' && Number.isFinite(rawMaxCells)
        ? Math.trunc(rawMaxCells)
        : HARD_MAX_PIVOT_CELLS
    )
  );
  const { agg } = config;
  const valueField = config.valueField ?? null;

  const rowLabelsMap = new Map<string, readonly string[]>();
  const colLabelsMap = new Map<string, readonly string[]>();
  const cellAcc = new Map<string, AggregateAccumulator>();
  const rowTotalAcc = new Map<string, AggregateAccumulator>();
  const colTotalAcc = new Map<string, AggregateAccumulator>();
  const grandTotalAcc = createAccumulator();

  let budgetExceeded = false;

  for (const row of rows) {
    const rLabels = rowFields.map(
      (f) =>
        formatFormulaScalar(readProjectedRowField(row, f)) || 'Uncategorized'
    );
    const rKey = JSON.stringify(rLabels);
    const cLabels =
      colFields.length > 0
        ? colFields.map(
            (f) =>
              formatFormulaScalar(readProjectedRowField(row, f)) ||
              'Uncategorized'
          )
        : ['Value'];
    const cKey = JSON.stringify(cLabels);

    if (!rowLabelsMap.has(rKey)) rowLabelsMap.set(rKey, rLabels);
    if (!colLabelsMap.has(cKey)) colLabelsMap.set(cKey, cLabels);

    if (rowLabelsMap.size * Math.max(1, colLabelsMap.size) > maxCells) {
      budgetExceeded = true;
      diagnostics.push(`Pivot matrix exceeded maxCells cap (${maxCells})`);
      break;
    }

    const val = valueField ? readProjectedRowField(row, valueField) : null;
    const cellKey = JSON.stringify([rKey, cKey]);
    let acc = cellAcc.get(cellKey);
    if (!acc) {
      acc = createAccumulator();
      cellAcc.set(cellKey, acc);
    }
    pushToAccumulator(acc, val);

    let rAcc = rowTotalAcc.get(rKey);
    if (!rAcc) {
      rAcc = createAccumulator();
      rowTotalAcc.set(rKey, rAcc);
    }
    pushToAccumulator(rAcc, val);

    let cAcc = colTotalAcc.get(cKey);
    if (!cAcc) {
      cAcc = createAccumulator();
      colTotalAcc.set(cKey, cAcc);
    }
    pushToAccumulator(cAcc, val);

    pushToAccumulator(grandTotalAcc, val);
  }

  if (budgetExceeded) {
    return {
      agg,
      budgetExceeded: true,
      colFields,
      colHeaders: [],
      colTotals: [],
      diagnostics,
      grandTotal: null,
      rowFields,
      rows: [],
      valueField,
    };
  }

  const sortedRowKeys = [...rowLabelsMap.keys()].sort(compareCodeUnits);
  const sortedColKeys = [...colLabelsMap.keys()].sort(compareCodeUnits);

  const colHeaders = sortedColKeys.map((key) => ({
    key,
    labels: colLabelsMap.get(key) ?? ['Value'],
  }));

  const showRowTotals = config.showRowTotals !== false;
  const showColTotals = config.showColTotals !== false;
  const showGrandTotal = config.showGrandTotal !== false;

  const pivotRows: PivotRow[] = sortedRowKeys.map((rKey) => {
    const cells = sortedColKeys.map((cKey) => {
      const acc = cellAcc.get(JSON.stringify([rKey, cKey]));
      return acc ? finalizeAccumulator(acc, agg) : null;
    });
    const rAcc = rowTotalAcc.get(rKey);
    return {
      cells,
      key: rKey,
      labels: rowLabelsMap.get(rKey) ?? [],
      total: showRowTotals && rAcc ? finalizeAccumulator(rAcc, agg) : null,
    };
  });

  const colTotals = showColTotals
    ? sortedColKeys.map((cKey) => {
        const cAcc = colTotalAcc.get(cKey);
        return cAcc ? finalizeAccumulator(cAcc, agg) : null;
      })
    : [];

  const grandTotal =
    showGrandTotal && grandTotalAcc.count > 0
      ? finalizeAccumulator(grandTotalAcc, agg)
      : null;

  return {
    agg,
    budgetExceeded: false,
    colFields,
    colHeaders,
    colTotals,
    diagnostics,
    grandTotal,
    rowFields,
    rows: pivotRows,
    valueField,
  };
}
