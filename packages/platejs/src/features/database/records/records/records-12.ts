import {
  type BasesBoardGroup,
  type BasesChartType,
  type BasesEvalOptions,
  type BasesEvaluatedRow,
  type BasesFilterNode,
  type BasesQueryResult,
  type BasesQuerySpec,
  type DecimalValue,
  formatFormulaScalar,
  type FormulaScalar,
  isBlockedPropertyKey,
  type LedgerSummaryKind,
  type LedgerTableNodeLike,
  normalizeCanonicalScalar,
  type TimelineDependencyType,
  type TimelineZoomScale,
  type WorkspaceRecord,
} from './records-01';
import { toBoolean } from './records-02';
import {
  compareScalars,
  extractNodeText,
  readFileMetaProperty,
  slugifyColumnHeader,
} from './records-03';
import { evaluateFormula } from './records-05';
import { isPlainObj, readRecordValue } from './records-07';
import { extractViewDependencies } from './records-08';
import type {
  DocumentWorkbookExtraction,
  WorkbookSheetInput,
} from './records-09';

const HEADING_BLOCK_TYPES = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
]);

/**
 * Extracts all top-level Plate `table` nodes in document order into a
 * multi-sheet `WorkbookInput` without storing undeclared properties on
 * `BaseTablePlugin` nodes. Derives unique case-insensitive underscore-slug
 * sheet names from each table's preceding heading (fallback `SheetN`) while
 * registering raw heading text as an alias for quoted `'Rate Card'!A1` refs.
 */
export function extractDocumentWorkbook(
  nodes: readonly unknown[],
  options?: Readonly<{ authoredMode?: 'accepted' | 'all' | 'original' }>
): DocumentWorkbookExtraction {
  const authoredMode = options?.authoredMode ?? 'accepted';
  const sheets: WorkbookSheetInput[] = [];
  const sheetIdByTableNode = new WeakMap<object, string>();
  const sheetNameById: Record<string, string> = Object.create(null);
  const usedNamesLower = new Set<string>();
  let pendingHeading: string | null = null;

  for (const rawNode of nodes) {
    if (!isPlainObj(rawNode)) continue;
    const node = rawNode as LedgerTableNodeLike;
    if (typeof node.type === 'string' && HEADING_BLOCK_TYPES.has(node.type)) {
      const text = extractNodeText(node, authoredMode).trim();
      pendingHeading = text || null;
      continue;
    }
    if (node.type === 'table') {
      const ordinal = sheets.length + 1;
      const fallbackName = `Sheet${ordinal}`;
      const rawHeading = pendingHeading;
      pendingHeading = null;
      const baseName = rawHeading
        ? slugifyColumnHeader(rawHeading, ordinal - 1)
        : fallbackName;
      let name = baseName;
      let suffix = 2;
      while (usedNamesLower.has(name.toLowerCase())) {
        name = `${baseName}_${suffix}`;
        suffix += 1;
      }
      usedNamesLower.add(name.toLowerCase());
      const id = name;
      const aliases: string[] = [];
      if (
        rawHeading &&
        !isBlockedPropertyKey(rawHeading) &&
        rawHeading.toLowerCase() !== name.toLowerCase()
      ) {
        aliases.push(rawHeading);
      }
      if (fallbackName.toLowerCase() !== name.toLowerCase()) {
        aliases.push(fallbackName);
      }
      sheets.push({
        ...(aliases.length > 0 ? { aliases } : {}),
        id,
        name,
        table: node,
      });
      sheetIdByTableNode.set(node, id);
      sheetNameById[id] = name;
    }
  }

  return { sheetIdByTableNode, sheetNameById, sheets };
}

// --- Multi-View Dataviz Engine (UTC Dates, Ledger Adapter, Timeline, Calendar, Gallery, Pivot, SVG Charts) ---

export const MS_PER_DAY = 86_400_000;

const ISO_DATE_PREFIX_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

export const TIMELINE_DEP_TAIL_RE = /^(.+?):(FS|SS|FF|SF)([+-]\d+)?$/i;

export const TIMELINE_START_CANDIDATES = [
  'start',
  'start_date',
  'startDate',
  'date',
] as const;

export const TIMELINE_END_CANDIDATES = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;

export const TIMELINE_DEP_CANDIDATES = [
  'depends_on',
  'dependencies',
  'blocked_by',
] as const;

export const TIMELINE_COLOR_CANDIDATES = [
  'status',
  'stage',
  'category',
  'owner',
] as const;

export const TIMELINE_MILESTONE_CANDIDATES = [
  'milestone',
  'is_milestone',
] as const;

export const CALENDAR_DATE_CANDIDATES = [
  'date',
  'start',
  'start_date',
  'startDate',
  'due',
  'due_date',
] as const;

export const CALENDAR_END_CANDIDATES = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;

/** Evaluates bases query from `spec`, `records`, `options` deterministically in the records formula and workbook engine. */
export function evaluateBasesQuery(
  spec: BasesQuerySpec,
  records: readonly WorkspaceRecord[],
  options?: BasesEvalOptions
): BasesQueryResult {
  const specFormulas = spec.formulas ?? {};
  const specProperties = spec.properties ?? {};
  const specSummaries = spec.summaries ?? {};
  const view = (options?.viewName
    ? spec.views.find((v) => v.name === options.viewName)
    : undefined) ??
    spec.views[0] ?? { name: 'Table', type: 'table' as const };

  const diagnostics: string[] = [];
  const currentRecord = options?.currentRecord ?? null;

  const evalRecordFormulas = (
    record: WorkspaceRecord
  ): Record<string, FormulaScalar> => {
    const precomputed = options?.precomputedFormulas?.get(record);
    const results: Record<string, FormulaScalar> = precomputed
      ? { ...precomputed }
      : {};
    const visiting = new Set<string>();

    const resolveThis = (path: readonly string[]): FormulaScalar => {
      if (!currentRecord) return null;
      if (path[0] === 'file' && path[1]) {
        return readFileMetaProperty(currentRecord.file, path[1]);
      }
      if (path[0] === 'properties' && path[1]) {
        return Object.hasOwn(currentRecord.properties, path[1])
          ? normalizeCanonicalScalar(currentRecord.properties[path[1]])
          : null;
      }
      if (path[0] && Object.hasOwn(currentRecord.properties, path[0])) {
        return normalizeCanonicalScalar(currentRecord.properties[path[0]]);
      }
      return null;
    };

    const resolveFormulaByName = (name: string): FormulaScalar => {
      if (Object.hasOwn(results, name)) return results[name] ?? null;
      if (!Object.hasOwn(specFormulas, name)) return { error: '#NAME?' };
      if (visiting.has(name)) return { error: '#CYCLE!' };
      visiting.add(name);
      const expr = specFormulas[name] ?? '';
      const res = evaluateFormula(
        expr,
        {
          currentFile: currentRecord?.file ?? null,
          file: record.file,
          resolveField: (fieldName) =>
            readRecordValue(record, results, fieldName),
          resolveFormula: resolveFormulaByName,
          resolveThis,
        },
        options?.limits
      );
      visiting.delete(name);
      results[name] = res.value;
      return res.value;
    };

    for (const fName of Object.keys(specFormulas)) {
      resolveFormulaByName(fName);
    }
    return results;
  };

  const matchesFilter = (
    filter: BasesFilterNode | undefined,
    record: WorkspaceRecord,
    formulas: Readonly<Record<string, FormulaScalar>>
  ): boolean => {
    if (!filter) return true;
    if (typeof filter === 'string') {
      const res = evaluateFormula(
        filter,
        {
          currentFile: currentRecord?.file ?? null,
          file: record.file,
          resolveField: (fieldName) =>
            readRecordValue(record, formulas, fieldName),
          resolveFormula: (fName) =>
            Object.hasOwn(formulas, fName)
              ? (formulas[fName] ?? null)
              : { error: '#NAME?' },
          resolveThis: (path) => {
            if (!currentRecord) return null;
            if (path[0] === 'file' && path[1]) {
              return readFileMetaProperty(currentRecord.file, path[1]);
            }
            const propKey =
              path[0] === 'properties' && path[1] ? path[1] : (path[0] ?? '');
            if (propKey && Object.hasOwn(currentRecord.properties, propKey)) {
              return normalizeCanonicalScalar(
                currentRecord.properties[propKey]
              );
            }
            return null;
          },
        },
        options?.limits
      );
      return toBoolean(res.value);
    }
    if ('and' in filter) {
      return filter.and.every((child) =>
        matchesFilter(child, record, formulas)
      );
    }
    if ('or' in filter) {
      return filter.or.some((child) => matchesFilter(child, record, formulas));
    }
    return !filter.not.some((child) => matchesFilter(child, record, formulas));
  };

  // Determine ordered columns.
  const columns: string[] = [];
  const seenCols = new Set<string>();
  const addCol = (col: string) => {
    if (!seenCols.has(col)) {
      seenCols.add(col);
      columns.push(col);
    }
  };
  if (view.order && view.order.length > 0) {
    for (const col of view.order) addCol(col);
  } else if (!options?.explicitEmptyOrder) {
    addCol('file.name');
    for (const record of records) {
      for (const key of Object.keys(record.properties)) addCol(key);
    }
    for (const fName of Object.keys(specFormulas)) {
      addCol(`formula.${fName}`);
    }
  }

  const columnLabels = Object.create(null) as Record<string, string>;
  for (const col of columns) {
    if (isBlockedPropertyKey(col)) continue;
    const customLabel = Object.hasOwn(specProperties, col)
      ? specProperties[col]?.displayName
      : undefined;
    if (customLabel) {
      columnLabels[col] = customLabel;
    } else if (col === 'file.name') {
      columnLabels[col] = 'Name';
    } else if (col.startsWith('formula.')) {
      columnLabels[col] = col.slice('formula.'.length);
    } else if (col.startsWith('file.')) {
      columnLabels[col] = col.slice('file.'.length);
    } else {
      columnLabels[col] = col;
    }
  }

  const searchLower = options?.search?.trim().toLowerCase() ?? '';
  const matched: BasesEvaluatedRow[] = [];

  for (const record of records) {
    const formulas = evalRecordFormulas(record);
    if (!matchesFilter(spec.filters, record, formulas)) continue;
    if (!matchesFilter(view.filters, record, formulas)) continue;

    const values: Record<string, FormulaScalar> = {};
    for (const col of columns) {
      values[col] = readRecordValue(record, formulas, col);
    }
    // Include sort/groupBy/summary and dataviz view config properties before projecting display columns.
    const extraKeys = new Set<string>(extractViewDependencies(view));
    if (view.type === 'timeline') {
      if (!view.timeline?.startField) {
        for (const fallback of TIMELINE_START_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.endField) {
        for (const fallback of TIMELINE_END_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.dependencyField) {
        for (const fallback of TIMELINE_DEP_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.colorField) {
        for (const fallback of TIMELINE_COLOR_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.timeline?.milestoneField) {
        for (const fallback of TIMELINE_MILESTONE_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
    }
    if (view.type === 'calendar') {
      if (!view.calendar?.dateField) {
        for (const fallback of CALENDAR_DATE_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
      if (!view.calendar?.endDateField) {
        for (const fallback of CALENDAR_END_CANDIDATES) {
          extraKeys.add(fallback);
        }
      }
    }
    if (view.type === 'gallery' && !view.gallery?.coverField) {
      for (const fallback of ['cover', 'image', 'thumbnail', 'avatar']) {
        extraKeys.add(fallback);
      }
    }
    for (const key of extraKeys) {
      if (!Object.hasOwn(values, key)) {
        values[key] = readRecordValue(record, formulas, key);
      }
    }

    if (searchLower) {
      const fieldsToSearch = options?.searchFields ?? columns;
      const hit = fieldsToSearch.some((field) => {
        const val = Object.hasOwn(values, field)
          ? (values[field] ?? null)
          : readRecordValue(record, formulas, field);
        return formatFormulaScalar(val).toLowerCase().includes(searchLower);
      });
      if (!hit) continue;
    }

    matched.push({
      file: record.file,
      formulas,
      id: record.id,
      values,
    });
  }

  const totalMatched = matched.length;

  const sortRules = view.sort;
  if (sortRules && sortRules.length > 0) {
    matched.sort((a, b) => {
      for (const rule of sortRules) {
        const av = a.values[rule.property] ?? null;
        const bv = b.values[rule.property] ?? null;
        const cmp = compareScalars(av, bv) ?? 0;
        if (cmp !== 0) return rule.direction === 'desc' ? -cmp : cmp;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  const limited =
    view.limit !== undefined ? matched.slice(0, view.limit) : matched;

  // Strip temporary sort/groupBy keys that are not in visible `columns`.
  const finalRows: BasesEvaluatedRow[] = limited.map((row) => {
    const projected: Record<string, FormulaScalar> = {};
    for (const col of columns) {
      projected[col] = row.values[col] ?? null;
    }
    return {
      file: row.file,
      formulas: row.formulas,
      id: row.id,
      values: projected,
    };
  });

  // Build board groups if groupBy is set or view.type === 'board'.
  const groups: BasesBoardGroup[] = [];
  if (view.groupBy || view.type === 'board') {
    const groupProp =
      view.groupBy?.property ??
      columns.find((c) => c === 'status' || c === 'stage') ??
      columns[1] ??
      'file.folder';
    const groupMap = new Map<string, BasesEvaluatedRow[]>();
    for (let i = 0; i < limited.length; i += 1) {
      const rawVal = limited[i].values[groupProp] ?? null;
      const label = formatFormulaScalar(rawVal) || 'Uncategorized';
      const bucket = groupMap.get(label) ?? [];
      bucket.push(finalRows[i]);
      groupMap.set(label, bucket);
    }
    const keys = [...groupMap.keys()].sort((a, b) =>
      view.groupBy?.direction === 'desc'
        ? b < a
          ? -1
          : b > a
            ? 1
            : 0
        : a < b
          ? -1
          : a > b
            ? 1
            : 0
    );
    for (const key of keys) {
      groups.push({ key, label: key, rows: groupMap.get(key) ?? [] });
    }
  }

  // Evaluate column summaries against pre-projection limited rows so non-ordered columns work.
  const summaries: Record<string, FormulaScalar> = {};
  if (view.summaries) {
    for (const [col, summaryRef] of Object.entries(view.summaries)) {
      const colValues = limited.map((r) => r.values[col] ?? null);
      const upper = summaryRef.trim().toUpperCase();
      let summaryExpr = summaryRef;
      if (
        upper === 'SUM' ||
        upper === 'AVG' ||
        upper === 'AVERAGE' ||
        upper === 'MEAN' ||
        upper === 'MIN' ||
        upper === 'MAX' ||
        upper === 'COUNT'
      ) {
        const fn = upper === 'AVERAGE' ? 'AVG' : upper;
        summaryExpr = `${fn}(values)`;
      } else if (Object.hasOwn(specSummaries, summaryRef)) {
        summaryExpr = specSummaries[summaryRef] ?? summaryRef;
      }
      const res = evaluateFormula(
        summaryExpr,
        { resolveField: (name) => (name === 'values' ? colValues : null) },
        options?.limits
      );
      summaries[col] = res.value;
    }
  }

  return {
    columnLabels,
    columns,
    diagnostics,
    groups,
    projectionRows: limited,
    rows: finalRows,
    summaries,
    totalMatched,
    view,
  };
}

export const MAX_TIMELINE_ROWS = 500;

export const MAX_CALENDAR_ROWS = 500;

export const MAX_TIMELINE_EDGES = 2000;

export const MAX_TIMELINE_SPAN_DAYS = 3660;

export const MAX_PIVOT_ROW_FIELDS = 4;

export const MAX_PIVOT_COL_FIELDS = 2;

export const HARD_MAX_PIVOT_CELLS = 2500;

export const HARD_MAX_CHART_BUCKETS = 50;

export const DEFAULT_MAX_CHIPS_PER_DAY = 3;

export const HARD_MAX_CHIPS_PER_DAY = 12;

/** Structured payload carrying `columnLabels`, `columns`, `records` for the records formula and workbook engine. */
export type LedgerRecordsProjection = Readonly<{
  columnLabels: Readonly<Record<string, string>>;
  columns: readonly string[];
  records: readonly WorkspaceRecord[];
}>;

/** Structured payload carrying `lagDays`, `targetId`, `type` for the records formula and workbook engine. */
export type TimelineDependency = Readonly<{
  lagDays: number;
  targetId: string;
  type: TimelineDependencyType;
}>;

/** Structured payload carrying `colorKey`, `dependencies`, `durationDays`, `endDate`, `endDay`, and more for the records formula and workbook engine. */
export type TimelineItem = Readonly<{
  colorKey: string | null;
  dependencies: readonly TimelineDependency[];
  durationDays: number;
  endDate: string;
  endDay: number;
  id: string;
  isCritical: boolean;
  isMilestone: boolean;
  label: string;
  row: BasesEvaluatedRow;
  startDate: string;
  startDay: number;
}>;

/** Structured payload carrying `dependencyType`, `fromId`, `lagDays`, `requiredStartDay`, `toId` for the records formula and workbook engine. */
export type TimelineDependencyViolation = Readonly<{
  dependencyType: TimelineDependencyType;
  fromId: string;
  lagDays: number;
  requiredStartDay: number;
  toId: string;
}>;

/** Structured payload carrying `criticalRowIds`, `cycles`, `diagnostics`, `items`, `maxDay`, and more for the records formula and workbook engine. */
export type TimelineProjection = Readonly<{
  criticalRowIds: readonly string[];
  cycles: ReadonlyArray<readonly string[]>;
  diagnostics: readonly string[];
  items: readonly TimelineItem[];
  maxDay: number | null;
  minDay: number | null;
  todayDay: number | null;
  unscheduled: readonly BasesEvaluatedRow[];
  violations: readonly TimelineDependencyViolation[];
  zoom: TimelineZoomScale;
}>;

/** Structured payload carrying `endDate`, `startDate` for the records formula and workbook engine. */
export type TimelineCascadeShift = Readonly<{
  endDate: string;
  startDate: string;
}>;

/** Structured payload carrying `cycleDetected`, `cycles`, `ok`, `shifts` for the records formula and workbook engine. */
export type TimelineCascadeResult = Readonly<{
  cycleDetected: boolean;
  cycles: ReadonlyArray<readonly string[]>;
  ok: boolean;
  shifts: Readonly<Record<string, TimelineCascadeShift>>;
}>;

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

/** Structured payload carrying `coverUrl`, `fields`, `id`, `row`, `title` for the records formula and workbook engine. */
export type GalleryCardItem = Readonly<{
  coverUrl: string | null;
  fields: ReadonlyArray<Readonly<{ key: string; value: string }>>;
  id: string;
  row: BasesEvaluatedRow;
  title: string;
}>;

/** Structured payload carrying `aspectRatio`, `cards`, `fit` for the records formula and workbook engine. */
export type GalleryProjection = Readonly<{
  aspectRatio: '1:1' | '16:9' | '4:3';
  cards: readonly GalleryCardItem[];
  fit: 'contain' | 'cover';
}>;

/** Structured payload carrying `count`, `display`, `numericCount`, `value` for the records formula and workbook engine. */
export type PivotCell = Readonly<{
  count: number;
  display: string;
  numericCount: number;
  value: FormulaScalar;
}>;

/** Structured payload carrying `cells`, `key`, `labels`, `total` for the records formula and workbook engine. */
export type PivotRow = Readonly<{
  cells: ReadonlyArray<PivotCell | null>;
  key: string;
  labels: readonly string[];
  total: PivotCell | null;
}>;

/** Structured payload carrying `agg`, `budgetExceeded`, `colFields`, `colHeaders`, `colTotals`, and more for the records formula and workbook engine. */
export type PivotProjection = Readonly<{
  agg: LedgerSummaryKind;
  budgetExceeded: boolean;
  colFields: readonly string[];
  colHeaders: ReadonlyArray<
    Readonly<{ key: string; labels: readonly string[] }>
  >;
  colTotals: ReadonlyArray<PivotCell | null>;
  diagnostics: readonly string[];
  grandTotal: PivotCell | null;
  rowFields: readonly string[];
  rows: readonly PivotRow[];
  valueField: string | null;
}>;

/** Structured payload carrying `count`, `display`, `key`, `label`, `numericCount`, and more for the records formula and workbook engine. */
export type ChartBucket = Readonly<{
  count: number;
  display: string;
  key: string;
  label: string;
  numericCount: number;
  sharePercent: number | null;
  value: FormulaScalar;
}>;

/** Structured payload carrying `agg`, `buckets`, `budgetExceeded`, `chartType`, `cumulative`, and more for the records formula and workbook engine. */
export type ChartProjection = Readonly<{
  agg: LedgerSummaryKind;
  buckets: readonly ChartBucket[];
  budgetExceeded: boolean;
  chartType: BasesChartType;
  cumulative: boolean;
  diagnostics: readonly string[];
  horizontal: boolean;
  maxValue: DecimalValue | null;
  minValue: DecimalValue | null;
  totalValue: DecimalValue | null;
  xField: string;
  yField: string | null;
}>;

/** Structured payload carrying `description`, `height`, `palette`, `title`, `width` for the records formula and workbook engine. */
export type ChartSvgOptions = Readonly<{
  description?: string;
  height?: number;
  palette?: readonly string[];
  title?: string;
  width?: number;
}>;

/**
 * Strictly parses an ISO-8601 date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:mm...`) into
 * a UTC day integer (days since 1970-01-01). Rejects impossible calendar dates
 * and uses `setUTCFullYear` to avoid two-digit year coercion.
 */
export function parseIsoDate(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  const match = ISO_DATE_PREFIX_RE.exec(trimmed);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(d.getTime() / MS_PER_DAY);
}

/** Formats a UTC day integer back into `YYYY-MM-DD`. */
export function formatIsoDate(dayNumber: number): string {
  const d = new Date(Math.trunc(dayNumber) * MS_PER_DAY);
  const rawYear = d.getUTCFullYear();
  const year =
    rawYear < 0
      ? `-${String(Math.abs(rawYear)).padStart(4, '0')}`
      : String(rawYear).padStart(4, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Runs add calendar days from `isoDate`, `deltaDays` within the records formula and workbook engine. */
export function addCalendarDays(
  isoDate: string,
  deltaDays: number
): string | null {
  const base = parseIsoDate(isoDate);
  if (base === null || !Number.isFinite(deltaDays)) return null;
  return formatIsoDate(base + Math.trunc(deltaDays));
}

/** Runs diff calendar days from `startIso`, `endIso` within the records formula and workbook engine. */
export function diffCalendarDays(
  startIso: string,
  endIso: string
): number | null {
  const start = parseIsoDate(startIso);
  const end = parseIsoDate(endIso);
  if (start === null || end === null) return null;
  return end - start;
}

export function getUtcDayOfWeek(dayNumber: number): number {
  return new Date(Math.trunc(dayNumber) * MS_PER_DAY).getUTCDay();
}

/** Runs get month grid days from `year`, `monthIndex0`, `weekStart` within the records formula and workbook engine. */
export function getMonthGridDays(
  year: number,
  monthIndex0: number,
  weekStart: 'monday' | 'sunday' = 'monday'
): readonly string[] {
  const first = new Date(0);
  first.setUTCFullYear(Math.trunc(year), Math.trunc(monthIndex0), 1);
  first.setUTCHours(0, 0, 0, 0);
  const firstDay = Math.floor(first.getTime() / MS_PER_DAY);
  const dow = getUtcDayOfWeek(firstDay);
  const offset = weekStart === 'sunday' ? dow : (dow + 6) % 7;
  const gridStart = firstDay - offset;
  const out: string[] = [];
  for (let i = 0; i < 42; i += 1) {
    out.push(formatIsoDate(gridStart + i));
  }
  return out;
}
