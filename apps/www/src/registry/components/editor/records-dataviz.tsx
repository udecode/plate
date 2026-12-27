'use client';

import { cn } from 'cn';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsUpDown,
  Columns3Icon,
  EyeOffIcon,
  Flag,
  PlusIcon,
  Radical,
  Rows3Icon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import {
  addCalendarDays,
  type BasesCalendarConfig,
  type BasesChartConfig,
  type BasesChartType,
  type BasesEvaluatedRow,
  type BasesGalleryConfig,
  type BasesPivotConfig,
  type BasesTimelineConfig,
  type CalendarWeekRow,
  cascadeTimelineShift,
  formatFormulaScalar,
  formatIsoDate,
  type LedgerSummaryKind,
  parseIsoDate,
  projectCalendarView,
  projectChartView,
  projectGalleryView,
  projectPivotView,
  projectTimelineView,
  type TimelineZoomScale,
} from 'platejs/database/records';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { observeResize } from '@/registry/lib/resize-observer';

import { isInertRemoteMedia } from './inert-remote-media';
import {
  chartProjectionToTable,
  formatRecordsAggLabel,
  listRecordsFields,
  pivotProjectionToTable,
  readRecordsFieldLabel,
  resolveRecordsChartConfig,
  resolveRecordsPivotConfig,
} from './records-plugin';
import { RecordsChartSvg, RecordsDataTable } from './records-shell';
import {
  formatLedgerDisplayValue,
  isCurrencyLedgerColumn,
} from './records-workbook';

type ColumnLabels = Readonly<Record<string, string>>;

const NO_LABELS: ColumnLabels = {};
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;
const SERIES_CLASSES = [
  'bg-violet-600 dark:bg-violet-500',
  'bg-cyan-600 dark:bg-cyan-500',
  'bg-indigo-600 dark:bg-indigo-500',
  'bg-teal-600 dark:bg-teal-500',
  'bg-blue-600 dark:bg-blue-500',
  'bg-slate-600 dark:bg-slate-500',
] as const;

type SemanticStatusTone =
  | 'done'
  | 'in-progress'
  | 'planned'
  | 'review'
  | 'risk';

function classifyRecordsStatusTone(value: string): SemanticStatusTone | null {
  const lower = value.trim().toLowerCase();
  if (/^(?:done|won|approved|offer|completed|closed won)$/u.test(lower)) {
    return 'done';
  }
  if (/^(?:in progress|proposal|onsite|active)$/u.test(lower)) {
    return 'in-progress';
  }
  if (/^(?:review|screen|pending|pending review)$/u.test(lower)) {
    return 'review';
  }
  if (/^(?:planned|backlog|draft|todo|discovery|intake)$/u.test(lower)) {
    return 'planned';
  }
  if (/^(?:blocked|at risk|overdue|failed|rejected)$/u.test(lower)) {
    return 'risk';
  }
  return null;
}

const STATUS_BADGE_CLASSES: Readonly<Record<SemanticStatusTone, string>> = {
  done: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  'in-progress': 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
  planned: 'bg-muted text-muted-foreground',
  review: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  risk: 'bg-rose-500/12 text-rose-700 dark:text-rose-300',
};

const STATUS_SOLID_CLASSES: Readonly<Record<SemanticStatusTone, string>> = {
  done: 'bg-emerald-600 dark:bg-emerald-500',
  'in-progress': 'bg-sky-600 dark:bg-sky-500',
  planned: 'bg-slate-500 dark:bg-slate-400',
  review: 'bg-amber-600 dark:bg-amber-500',
  risk: 'bg-rose-600 dark:bg-rose-500',
};

const STATUS_CALENDAR_CLASSES: Readonly<Record<SemanticStatusTone, string>> = {
  done: 'border-emerald-600 bg-emerald-100 dark:border-emerald-400 dark:bg-emerald-950',
  'in-progress':
    'border-sky-600 bg-sky-100 dark:border-sky-400 dark:bg-sky-950',
  planned:
    'border-slate-500 bg-slate-100 dark:border-slate-400 dark:bg-slate-800',
  review:
    'border-amber-600 bg-amber-100 dark:border-amber-400 dark:bg-amber-950',
  risk: 'border-rose-600 bg-rose-100 dark:border-rose-400 dark:bg-rose-950',
};

export const RECORDS_STATUS_COLUMN_RE = /\b(?:status|stage)\b/iu;

export function getRecordsStatusTone(value: string): string {
  const tone = classifyRecordsStatusTone(value);
  return tone ? STATUS_BADGE_CLASSES[tone] : 'bg-muted text-muted-foreground';
}

function getTimelineSeriesClass(
  colorKey: string | null | undefined,
  fallbackIdx: number
): string {
  const tone = colorKey ? classifyRecordsStatusTone(colorKey) : null;
  if (tone) return STATUS_SOLID_CLASSES[tone];
  return SERIES_CLASSES[Math.max(0, fallbackIdx) % SERIES_CLASSES.length];
}
const AGG_OPTIONS: ReadonlyArray<readonly [LedgerSummaryKind, string]> = [
  ['sum', 'Sum'],
  ['avg', 'Avg'],
  ['count', 'Count'],
  ['min', 'Min'],
  ['max', 'Max'],
];

const pad2 = (n: number) => String(n).padStart(2, '0');

// The reader's calendar day, not UTC: "today" must match the wall clock they see.
const readLocalToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
};
const subscribeNever = () => () => {};

function useLocalToday(): string | null {
  return React.useSyncExternalStore(subscribeNever, readLocalToday, () => null);
}

const subscribeNarrowViewport = (onChange: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const media = window.matchMedia('(max-width: 639px)');
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
};

const readNarrowViewport = () =>
  typeof window !== 'undefined' &&
  Boolean(window.matchMedia?.('(max-width: 639px)').matches);

function useNarrowViewport(): boolean {
  return React.useSyncExternalStore(
    subscribeNarrowViewport,
    readNarrowViewport,
    () => false
  );
}

const shortDate = (iso: string) => {
  const [, m, d] = iso.split('-');
  return `${MONTHS[Number(m) - 1] ?? m} ${Number(d)}`;
};

function Segmented<T extends string>({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  options: ReadonlyArray<readonly [NoInfer<T>, string]>;
  value: T;
  onChange: (value: NoInfer<T>) => void;
}) {
  return (
    <div
      aria-label={label}
      className="inline-flex w-fit items-center rounded-md border border-border bg-muted/40 p-0.5"
      role="group"
    >
      {options.map(([option, text]) => (
        <button
          key={option}
          aria-pressed={option === value}
          className={cn(
            'h-6 rounded px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground',
            option === value && 'bg-background text-foreground shadow-xs'
          )}
          data-state={option === value ? 'on' : 'off'}
          type="button"
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function ViewToolbar({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
      {children}
    </div>
  );
}

function DatavizEmpty({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="flex items-center justify-center px-3 py-8 text-center text-xs text-muted-foreground"
      data-records-empty="true"
    >
      {children}
    </div>
  );
}

function UnscheduledTray({
  onSelectRow,
  rows,
}: {
  rows: readonly BasesEvaluatedRow[];
  onSelectRow?: (rowId: string) => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-t border-border bg-muted/30 px-3 py-2 text-xs"
      data-records-unscheduled="true"
    >
      <span className="font-medium text-muted-foreground">
        Unscheduled ({rows.length})
      </span>
      {rows.map((row) => {
        const displayLabel =
          formatFormulaScalar(
            row.values.title ??
              row.values.name ??
              row.values.task ??
              row.values.item ??
              null
          ) || row.file.name;
        return onSelectRow ? (
          <button
            key={row.id}
            className="max-w-48 truncate rounded border border-dashed border-border bg-background px-1.5 py-0.5 text-foreground transition-colors hover:border-foreground/40 hover:bg-accent"
            data-calendar-unscheduled-item={row.id}
            type="button"
            onClick={() => onSelectRow(row.id)}
          >
            {displayLabel}
          </button>
        ) : (
          <span
            key={row.id}
            className="max-w-48 truncate rounded border border-dashed border-border bg-background px-1.5 py-0.5 text-foreground"
          >
            {displayLabel}
          </span>
        );
      })}
    </div>
  );
}

function FieldSelect({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  options: ReadonlyArray<readonly [string, string]>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden>{label}</span>
      <Select
        value={value}
        onValueChange={(next) => {
          if (next != null) onChange(next);
        }}
      >
        <SelectTrigger
          aria-label={label}
          className="h-7 gap-1 bg-background px-2 text-xs text-foreground data-[size=sm]:h-7 [&_svg]:size-3.5"
          size="sm"
        >
          <SelectValue>
            {options.find(([option]) => option === value)?.[1]}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map(([option, text]) => (
            <SelectItem key={option} className="text-xs" value={option}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const ZOOM_OPTIONS: ReadonlyArray<readonly [TimelineZoomScale, string]> = [
  ['day', 'Day'],
  ['week', 'Week'],
  ['month', 'Month'],
  ['quarter', 'Quarter'],
];
const ZOOM_PX: Record<TimelineZoomScale, number> = {
  day: 32,
  month: 5,
  quarter: 2,
  week: 16,
};
const ZOOM_PAD_DAYS: Record<TimelineZoomScale, number> = {
  day: 2,
  month: 10,
  quarter: 24,
  week: 4,
};
const TIMELINE_ROW_H = 36;
const TIMELINE_HEAD_H = 28;

function timelineTick(day: number, zoom: TimelineZoomScale): string | null {
  const [y, m, d] = formatIsoDate(day).split('-');
  const month = Number(m);
  const isFirst = d === '01';
  if (zoom === 'day') {
    return isFirst ? `${MONTHS[month - 1]} 1` : String(Number(d));
  }
  // Day 0 (1970-01-01) was a Thursday, so (day + 4) % 7 is the weekday.
  if (zoom === 'week') {
    return (((day + 4) % 7) + 7) % 7 === 1 ? shortDate(`${y}-${m}-${d}`) : null;
  }
  if (zoom === 'month') return isFirst ? `${MONTHS[month - 1]} ${y}` : null;
  return isFirst && (month - 1) % 3 === 0
    ? `Q${(month - 1) / 3 + 1} ${y}`
    : null;
}

/**
 * Gantt-style timeline with dependency arrows, milestones, the critical path,
 * a Today marker, and a local what-if cascade preview that never edits data.
 */
export function RecordsTimelineView({
  config,
  readOnly = false,
  rows,
}: {
  rows: readonly BasesEvaluatedRow[];
  config?: BasesTimelineConfig;
  readOnly?: boolean;
}) {
  const today = useLocalToday();
  const isNarrowViewport = useNarrowViewport();
  const [zoomOverride, setZoomOverride] =
    React.useState<TimelineZoomScale | null>(null);
  const defaultZoom: TimelineZoomScale =
    isNarrowViewport &&
    (!config?.zoom || config.zoom === 'day' || config.zoom === 'week')
      ? 'month'
      : (config?.zoom ?? 'week');
  const zoom: TimelineZoomScale = zoomOverride ?? defaultZoom;
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [shiftDays, setShiftDays] = React.useState(0);
  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null);
  const effectiveConfig = React.useMemo(
    () => ({ ...config, today: config?.today ?? today ?? undefined, zoom }),
    [config, today, zoom]
  );
  const projection = React.useMemo(
    () => projectTimelineView(rows, effectiveConfig),
    [effectiveConfig, rows]
  );
  const activeId =
    selectedId && projection.items.some((item) => item.id === selectedId)
      ? selectedId
      : null;
  const previewShift = readOnly ? 0 : shiftDays;
  const cascade = React.useMemo(
    () =>
      activeId && previewShift !== 0
        ? cascadeTimelineShift(rows, activeId, previewShift, effectiveConfig)
        : null,
    [activeId, effectiveConfig, previewShift, rows]
  );

  const hasItems = projection.items.length > 0;
  const placed = React.useMemo(
    () =>
      projection.items.map((item, index) => {
        const shift = cascade?.shifts[item.id];
        return {
          end: (shift && parseIsoDate(shift.endDate)) ?? item.endDay,
          index,
          item,
          shifted: shift !== undefined,
          start: (shift && parseIsoDate(shift.startDate)) ?? item.startDay,
        };
      }),
    [cascade, projection.items]
  );
  const pxPerDay = ZOOM_PX[zoom];
  const padDays = ZOOM_PAD_DAYS[zoom];
  const rangeStart = hasItems
    ? Math.min(
        ...placed.map((entry) => Math.min(entry.start, entry.item.startDay))
      ) - padDays
    : 0;
  const dataEnd = hasItems
    ? Math.max(
        ...placed.map((entry) => Math.max(entry.end, entry.item.endDay))
      ) + padDays
    : 0;
  const minSpanDays = Math.ceil(880 / pxPerDay);
  const rangeEnd = Math.max(dataEnd, rangeStart + minSpanDays - 1);
  const width = (rangeEnd - rangeStart + 1) * pxPerDay;
  const xOf = (day: number) => (day - rangeStart) * pxPerDay;
  const { todayDay } = projection;
  const showToday =
    hasItems &&
    todayDay !== null &&
    todayDay >= rangeStart &&
    todayDay <= rangeEnd;
  const todayX = showToday ? xOf(todayDay) + pxPerDay / 2 : null;
  const firstBarX = hasItems
    ? xOf(Math.min(...placed.map((entry) => entry.start)))
    : 0;
  const lastBarRight = hasItems
    ? xOf(Math.max(...placed.map((entry) => entry.end)) + 1)
    : 0;

  React.useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !hasItems || el.clientWidth <= 0) return;
    if (el.scrollWidth <= el.clientWidth) return;
    const taskColWidth = el.clientWidth < 640 ? 116 : 176;
    const trackViewport = Math.max(80, el.clientWidth - taskColWidth);
    const contentRight = Math.max(lastBarRight, todayX ?? lastBarRight);
    if (contentRight - firstBarX + 24 <= trackViewport) {
      el.scrollLeft = Math.max(0, firstBarX - 12);
    } else if (
      todayX !== null &&
      todayX >= firstBarX &&
      todayX <= lastBarRight
    ) {
      el.scrollLeft = Math.max(0, todayX - trackViewport * 0.5);
    } else {
      el.scrollLeft = Math.max(0, firstBarX - 12);
    }
  }, [firstBarX, hasItems, lastBarRight, todayX, zoom]);

  if (!hasItems) {
    return (
      <div data-records-timeline="true">
        <DatavizEmpty>
          {rows.length === 0
            ? 'No records to schedule yet'
            : 'No dated records to place on the timeline'}
        </DatavizEmpty>
        <UnscheduledTray rows={projection.unscheduled} />
      </div>
    );
  }

  const byId = new Map(placed.map((entry) => [entry.item.id, entry]));
  const height = placed.length * TIMELINE_ROW_H;
  const ticks: Array<{ day: number; text: string }> = [];
  for (let day = rangeStart; day <= rangeEnd; day += 1) {
    const text = timelineTick(day, zoom);
    if (text) ticks.push({ day, text });
  }
  const colorKeys = [
    ...new Set(projection.items.map((item) => item.colorKey ?? '')),
  ].filter(Boolean);
  const violated = new Set(
    projection.violations.map((v) => `${v.fromId}>${v.toId}`)
  );
  const critical = new Set(projection.criticalRowIds);
  const activeEntry = activeId ? byId.get(activeId) : undefined;
  const movedCount = cascade ? Object.keys(cascade.shifts).length : 0;

  const arrows: Array<{
    bad: boolean;
    critical: boolean;
    d: string;
    head: string;
    key: string;
    type: string;
  }> = [];
  for (const succ of placed) {
    for (let depIdx = 0; depIdx < succ.item.dependencies.length; depIdx += 1) {
      if (arrows.length >= 2000) break;
      const dep = succ.item.dependencies[depIdx];
      const pred = byId.get(dep.targetId);
      if (!pred) continue;
      const fromX = dep.type.startsWith('F')
        ? xOf(pred.end + 1)
        : xOf(pred.start);
      const toX = dep.type.endsWith('S') ? xOf(succ.start) : xOf(succ.end + 1);
      const y1 = pred.index * TIMELINE_ROW_H + TIMELINE_ROW_H / 2;
      const y2 = succ.index * TIMELINE_ROW_H + TIMELINE_ROW_H / 2;
      const elbowX = fromX + (dep.type.startsWith('F') ? 8 : -8);
      const dir = toX >= elbowX ? 1 : -1;
      arrows.push({
        bad: violated.has(`${dep.targetId}>${succ.item.id}`),
        critical: critical.has(pred.item.id) && critical.has(succ.item.id),
        d: `M ${fromX} ${y1} H ${elbowX} V ${y2} H ${toX}`,
        head: `${toX - 6 * dir},${y2 - 4} ${toX},${y2} ${toX - 6 * dir},${y2 + 4}`,
        key: `${dep.targetId}>${succ.item.id}:${dep.type}:${depIdx}`,
        type: dep.type,
      });
    }
    if (arrows.length >= 2000) break;
  }

  return (
    <div data-records-timeline="true">
      <ViewToolbar>
        <Segmented
          label="Timeline zoom"
          options={ZOOM_OPTIONS}
          value={zoom}
          onChange={setZoomOverride}
        />
        {critical.size > 0 && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300"
            data-timeline-critical-badge="true"
          >
            <Flag className="size-3" />
            Critical path · {critical.size}{' '}
            {critical.size === 1 ? 'task' : 'tasks'}
          </span>
        )}
        {(projection.violations.length > 0 || projection.cycles.length > 0) && (
          <span
            className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive"
            data-timeline-warning-badge="true"
            role="status"
          >
            <TriangleAlertIcon className="size-3" />
            {projection.cycles.length > 0
              ? `Dependency cycle: ${projection.cycles[0]?.map((id) => byId.get(id)?.item.label ?? id).join(' → ')}`
              : `${projection.violations.length} dependency ${projection.violations.length === 1 ? 'conflict' : 'conflicts'}`}
          </span>
        )}
        {!readOnly && activeEntry && (
          <div
            className="flex flex-wrap items-center gap-1.5 border-l border-border pl-2 text-xs"
            data-timeline-what-if="true"
          >
            <span className="max-w-32 truncate font-medium text-foreground">
              {activeEntry.item.label}
            </span>
            <Button
              aria-label="Preview shifting the selected task one day earlier"
              className="h-6 px-2 text-xs tabular-nums"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setShiftDays((d) => d - 1)}
            >
              -1d
            </Button>
            <Button
              aria-label="Preview shifting the selected task one day later"
              className="h-6 px-2 text-xs tabular-nums"
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setShiftDays((d) => d + 1)}
            >
              +1d
            </Button>
            {shiftDays !== 0 && (
              <>
                <Button
                  className="h-6 px-2 text-xs"
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setShiftDays(0)}
                >
                  Reset
                </Button>
                <span
                  className="text-muted-foreground tabular-nums"
                  role="status"
                >
                  {shiftDays > 0 ? '+' : ''}
                  {shiftDays}d ({movedCount})
                </span>
              </>
            )}
          </div>
        )}
        {(colorKeys.length > 0 || showToday) && (
          <div className="ml-auto flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {showToday && (
              <span className="inline-flex items-center gap-1.5 font-medium text-rose-600 dark:text-rose-400">
                <span
                  aria-hidden
                  className="h-3 w-0.5 rounded-full bg-rose-600"
                />
                Today · {shortDate(formatIsoDate(todayDay))}
              </span>
            )}
            {showToday && colorKeys.length > 0 && (
              <span aria-hidden className="h-3 w-px bg-border" />
            )}
            {colorKeys.map((key, idx) => (
              <span key={key} className="inline-flex items-center gap-1">
                <span
                  className={cn(
                    'size-2 rounded-full',
                    getTimelineSeriesClass(key, idx)
                  )}
                />
                {key}
              </span>
            ))}
          </div>
        )}
      </ViewToolbar>

      <div ref={scrollContainerRef} className="overflow-x-auto">
        <div
          className="grid w-max min-w-full grid-cols-[7.25rem_minmax(var(--timeline-w),1fr)] sm:grid-cols-[11rem_minmax(var(--timeline-w),1fr)]"
          style={
            {
              '--timeline-w': `${width}px`,
            } as React.CSSProperties
          }
        >
          <div className="sticky left-0 z-20 border-r border-border bg-card">
            <div
              className="border-b border-border px-3 text-xs leading-7 font-medium text-muted-foreground"
              style={{ height: TIMELINE_HEAD_H }}
            >
              Task
            </div>
            {placed.map(({ item }) => (
              <div
                key={item.id}
                className="flex items-center gap-1.5 truncate px-3 text-xs text-foreground"
                style={{ height: TIMELINE_ROW_H }}
                title={item.label}
              >
                {critical.has(item.id) && (
                  <Flag
                    aria-hidden
                    className="size-3 shrink-0 text-amber-600 dark:text-amber-400"
                  />
                )}
                <span className="truncate">{item.label}</span>
              </div>
            ))}
          </div>

          <div className="relative">
            <div
              className="relative border-b border-border text-xs text-muted-foreground"
              style={{ height: TIMELINE_HEAD_H }}
            >
              {ticks.map((tick) => {
                const left = xOf(tick.day);
                const hideLabel = left > width - 64;
                return (
                  <span
                    key={tick.day}
                    className="absolute inset-y-0 border-l border-border pl-1 leading-7 whitespace-nowrap tabular-nums"
                    style={{ left }}
                  >
                    {hideLabel ? '' : tick.text}
                  </span>
                );
              })}
            </div>
            <div className="relative" style={{ height }}>
              {ticks.map((tick) => (
                <span
                  key={tick.day}
                  aria-hidden
                  className="absolute inset-y-0 border-l border-border/50"
                  style={{ left: xOf(tick.day) }}
                />
              ))}
              {showToday && todayX !== null && (
                <>
                  <span
                    aria-label={`Today (${shortDate(formatIsoDate(todayDay))})`}
                    className="absolute top-0 z-10 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-600"
                    data-timeline-today={formatIsoDate(todayDay)}
                    style={{ left: todayX }}
                    title={`Today · ${shortDate(formatIsoDate(todayDay))}`}
                  />
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 z-10 w-px bg-rose-600"
                    style={{ left: todayX }}
                  />
                </>
              )}
              <svg
                aria-hidden
                className="pointer-events-none absolute inset-0 z-[5] overflow-visible"
                height={height}
                width={width}
              >
                {arrows.map((arrow) => (
                  <g
                    key={arrow.key}
                    className={
                      arrow.bad
                        ? 'text-destructive'
                        : arrow.critical
                          ? 'text-amber-500'
                          : 'text-muted-foreground'
                    }
                    data-timeline-dependency={arrow.type}
                  >
                    <path
                      d={arrow.d}
                      fill="none"
                      stroke="currentColor"
                      strokeDasharray={arrow.bad ? '4 3' : undefined}
                      strokeOpacity={arrow.bad || arrow.critical ? 1 : 0.6}
                      strokeWidth={1.5}
                    />
                    <polygon fill="currentColor" points={arrow.head} />
                  </g>
                ))}
              </svg>
              {placed.map(({ end, index, item, shifted, start }) => {
                const top = index * TIMELINE_ROW_H;
                const colorIdx = colorKeys.indexOf(item.colorKey ?? '');
                const color = getTimelineSeriesClass(item.colorKey, colorIdx);
                const selected = !readOnly && item.id === activeId;
                const description = `${item.label}, ${item.isMilestone ? `milestone on ${formatIsoDate(start)}` : `${formatIsoDate(start)} to ${formatIsoDate(end)}`}${critical.has(item.id) ? ', critical path' : ''}`;
                return (
                  <React.Fragment key={item.id}>
                    {shifted && (
                      <div
                        aria-hidden
                        className="absolute rounded-md border border-dashed border-muted-foreground/50"
                        style={{
                          height: 20,
                          left: xOf(item.startDay),
                          top: top + 8,
                          width: Math.max(
                            pxPerDay,
                            item.durationDays * pxPerDay
                          ),
                        }}
                      />
                    )}
                    {item.isMilestone ? (
                      <button
                        aria-label={description}
                        aria-pressed={readOnly ? undefined : selected}
                        className={cn(
                          'absolute z-10 size-3.5 rotate-45 rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          color,
                          critical.has(item.id) &&
                            'outline-2 outline-offset-1 outline-amber-500',
                          selected &&
                            'ring-2 ring-foreground ring-offset-1 ring-offset-background'
                        )}
                        data-critical={critical.has(item.id) || undefined}
                        data-milestone="true"
                        data-timeline-item={item.id}
                        data-timeline-shifted={shifted || undefined}
                        style={{
                          left: xOf(start) + pxPerDay / 2 - 7,
                          top: top + TIMELINE_ROW_H / 2 - 7,
                        }}
                        title={description}
                        type="button"
                        onClick={() => {
                          setSelectedId((prev) =>
                            prev === item.id ? null : item.id
                          );
                          setShiftDays(0);
                        }}
                      />
                    ) : (
                      <button
                        aria-label={description}
                        aria-pressed={readOnly ? undefined : selected}
                        className={cn(
                          'absolute z-10 flex items-center overflow-hidden rounded-md px-1.5 text-xs font-medium text-white tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          color,
                          critical.has(item.id) &&
                            'outline-2 outline-offset-1 outline-amber-500',
                          selected &&
                            'ring-2 ring-foreground ring-offset-1 ring-offset-background'
                        )}
                        data-critical={critical.has(item.id) || undefined}
                        data-timeline-item={item.id}
                        data-timeline-shifted={shifted || undefined}
                        style={{
                          height: 20,
                          left: xOf(start),
                          top: top + 8,
                          width: Math.max(
                            pxPerDay,
                            (end - start + 1) * pxPerDay
                          ),
                        }}
                        title={description}
                        type="button"
                        onClick={() => {
                          setSelectedId((prev) =>
                            prev === item.id ? null : item.id
                          );
                          setShiftDays(0);
                        }}
                      >
                        {(end - start + 1) * pxPerDay > 32 &&
                          `${end - start + 1}d`}
                      </button>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      <UnscheduledTray rows={projection.unscheduled} />
    </div>
  );
}

function shiftMonth(iso: string, delta: number): string {
  const [y, m] = iso.split('-').map(Number);
  const index = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${pad2((index % 12) + 1)}-01`;
}

function layoutWeekLanes(week: CalendarWeekRow, maxLanes: number) {
  const sorted = [...week.spans].sort(
    (a, b) => a.startCol - b.startCol || b.spanDays - a.spanDays
  );

  const assign = (limit: number) => {
    const laneEnds: number[] = [];
    const hiddenByCol = Array.from({ length: week.days.length }, () => 0);
    const placed: Array<{
      lane: number;
      span: CalendarWeekRow['spans'][number];
    }> = [];

    for (const span of sorted) {
      let lane = laneEnds.findIndex((end) => end < span.startCol);
      if (lane === -1 && laneEnds.length < limit) lane = laneEnds.length;
      if (lane === -1) {
        for (let c = span.startCol; c < span.startCol + span.spanDays; c += 1) {
          hiddenByCol[c] = (hiddenByCol[c] ?? 0) + 1;
        }
        continue;
      }
      laneEnds[lane] = span.startCol + span.spanDays - 1;
      placed.push({ lane, span });
    }

    return { hiddenByCol, laneCount: laneEnds.length, placed };
  };

  const capped = assign(maxLanes);
  // A "+1 more" indicator consumes nearly a full lane; render the single
  // overflowing event directly instead of hiding it behind a link.
  if (Math.max(0, ...capped.hiddenByCol) === 1) {
    const promoted = assign(maxLanes + 1);
    if (promoted.hiddenByCol.every((count) => count === 0)) {
      return promoted;
    }
  }
  return capped;
}

/**
 * Month or week calendar with multi-day bars, `+N more` day lists, and an
 * unscheduled tray for records without a date.
 */
const SERIES_CALENDAR_CLASSES = [
  'border-violet-600 bg-violet-100 dark:border-violet-400 dark:bg-violet-950',
  'border-cyan-600 bg-cyan-100 dark:border-cyan-400 dark:bg-cyan-950',
  'border-indigo-600 bg-indigo-100 dark:border-indigo-400 dark:bg-indigo-950',
  'border-teal-600 bg-teal-100 dark:border-teal-400 dark:bg-teal-950',
  'border-blue-600 bg-blue-100 dark:border-blue-400 dark:bg-blue-950',
  'border-slate-600 bg-slate-100 dark:border-slate-400 dark:bg-slate-800',
] as const;

const NEUTRAL_CALENDAR_CLASS =
  'border-slate-500 bg-slate-100 dark:border-slate-400 dark:bg-slate-800';

const CALENDAR_COLOR_FIELDS = ['status', 'stage', 'category', 'owner'] as const;

function calendarSpanTone(
  colorKey: string | null | undefined,
  colorIdx: number
): string {
  const semantic = colorKey ? classifyRecordsStatusTone(colorKey) : null;
  if (semantic) return STATUS_CALENDAR_CLASSES[semantic];
  if (colorKey && colorIdx >= 0) {
    return SERIES_CALENDAR_CLASSES[colorIdx % SERIES_CALENDAR_CLASSES.length];
  }
  return NEUTRAL_CALENDAR_CLASS;
}

const CALENDAR_EVENT_MIME = 'application/x-records-calendar-event';
const CALENDAR_DATE_FIELDS = [
  'date',
  'start',
  'start_date',
  'startDate',
  'due',
  'due_date',
] as const;
const CALENDAR_END_FIELDS = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;
const CALENDAR_STATUS_FIELDS = ['status', 'stage'] as const;
const CALENDAR_TITLE_FIELDS = ['title', 'name'] as const;

function firstPresentCalendarField(
  rows: readonly BasesEvaluatedRow[],
  candidates: readonly string[],
  exclude?: string
): string | null {
  for (const field of candidates) {
    if (field === exclude) continue;
    if (
      rows.some(
        (row) =>
          Object.hasOwn(row.values, field) &&
          formatFormulaScalar(row.values[field] ?? null).length > 0
      )
    ) {
      return field;
    }
  }
  return null;
}

export type CalendarRecordCreateDraft = Readonly<{
  date: string;
  dateField: string;
  status?: string;
  statusField?: string;
  title: string;
}>;

export function RecordsCalendarView({
  columnLabels = NO_LABELS,
  config,
  onCreateRecord,
  onUpdateRecord,
  readOnly = false,
  rows,
  statusOptions,
}: {
  rows: readonly BasesEvaluatedRow[];
  columnLabels?: ColumnLabels;
  config?: BasesCalendarConfig;
  onCreateRecord?: (draft: CalendarRecordCreateDraft) => string | void;
  onUpdateRecord?: (
    rowId: string,
    patch: Readonly<Record<string, string | null>>
  ) => void;
  readOnly?: boolean;
  statusOptions?: readonly string[];
}) {
  const today = useLocalToday();
  const [mode, setMode] = React.useState<'month' | 'week'>(
    config?.mode ?? 'month'
  );
  const [anchor, setAnchor] = React.useState<string | null>(null);
  const [expandedDay, setExpandedDay] = React.useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = React.useState<string | null>(
    null
  );
  const [focusedDay, setFocusedDay] = React.useState<string | null>(null);
  const [draftTitle, setDraftTitle] = React.useState('');
  const [draggedEventId, setDraggedEventId] = React.useState<string | null>(
    null
  );
  const [dropDay, setDropDay] = React.useState<string | null>(null);
  const draggedEventRef = React.useRef<string | null>(null);
  const newEventInputRef = React.useRef<HTMLInputElement | null>(null);

  const projection = React.useMemo(
    () =>
      projectCalendarView(rows, {
        ...config,
        mode,
        ...(anchor ? { anchorDate: anchor } : {}),
      }),
    [anchor, config, mode, rows]
  );

  const dateField =
    config?.dateField ??
    firstPresentCalendarField(rows, CALENDAR_DATE_FIELDS) ??
    'date';
  const inferredEndField =
    config?.endDateField ??
    firstPresentCalendarField(rows, CALENDAR_END_FIELDS, dateField);
  const endDateField =
    inferredEndField && inferredEndField !== dateField
      ? inferredEndField
      : null;
  const statusField = firstPresentCalendarField(rows, CALENDAR_STATUS_FIELDS);
  const colorField = firstPresentCalendarField(rows, CALENDAR_COLOR_FIELDS);
  const titleField =
    firstPresentCalendarField(rows, CALENDAR_TITLE_FIELDS) ?? 'title';

  const colorKeys = React.useMemo(() => {
    if (!colorField) return [];
    const unscheduledIds = new Set(projection.unscheduled.map((row) => row.id));
    const seen = new Set<string>();
    for (const row of rows) {
      if (unscheduledIds.has(row.id)) continue;
      const value = formatFormulaScalar(row.values[colorField] ?? null);
      if (value) seen.add(value);
    }
    return [...seen];
  }, [colorField, projection.unscheduled, rows]);

  const availableStatuses = React.useMemo(() => {
    const seen = new Set<string>();
    for (const option of statusOptions ?? []) {
      const trimmed = option.trim();
      if (trimmed) seen.add(trimmed);
    }
    if (statusField) {
      for (const row of rows) {
        const value = formatFormulaScalar(row.values[statusField] ?? null);
        if (value) seen.add(value);
      }
    }
    return [...seen];
  }, [rows, statusField, statusOptions]);

  const rowById = React.useMemo(
    () => new Map(rows.map((row) => [row.id, row])),
    [rows]
  );
  const dayByIso = React.useMemo(() => {
    const map = new Map<string, CalendarWeekRow['days'][number]>();
    for (const week of projection.weeks) {
      for (const day of week.days) {
        map.set(day.date, day);
      }
    }
    return map;
  }, [projection.weeks]);

  const canEdit = !readOnly && Boolean(onUpdateRecord);
  const canCreate = !readOnly && Boolean(onCreateRecord);
  const selectedRow = selectedEventId
    ? (rowById.get(selectedEventId) ?? null)
    : null;
  const focusedDayCell = focusedDay ? (dayByIso.get(focusedDay) ?? null) : null;

  const labelOf = (row: BasesEvaluatedRow) =>
    formatFormulaScalar(row.values[titleField] ?? null) ||
    formatFormulaScalar(row.values['file.name'] ?? null) ||
    row.file.name;

  const openEvent = (rowId: string) => {
    setFocusedDay(null);
    setSelectedEventId((current) => (current === rowId ? null : rowId));
  };

  const focusCalendarDay = (iso: string, focusInput = false) => {
    setSelectedEventId(null);
    setFocusedDay(iso);
    setDraftTitle('');
    if (focusInput) {
      queueMicrotask(() => newEventInputRef.current?.focus());
    }
  };

  const rescheduleEvent = (rowId: string, nextStartIso: string) => {
    if (!canEdit || !onUpdateRecord) return;
    const row = rowById.get(rowId);
    if (!row) return;
    const prevStartIso = formatFormulaScalar(row.values[dateField] ?? null);
    if (prevStartIso === nextStartIso) return;
    const patch: Record<string, string | null> = { [dateField]: nextStartIso };
    if (endDateField) {
      const prevEndIso = formatFormulaScalar(row.values[endDateField] ?? null);
      const prevStartDay = parseIsoDate(prevStartIso);
      const prevEndDay = parseIsoDate(prevEndIso);
      const nextStartDay = parseIsoDate(nextStartIso);
      if (
        prevStartDay !== null &&
        prevEndDay !== null &&
        nextStartDay !== null
      ) {
        const shiftedEnd = addCalendarDays(
          prevEndIso,
          nextStartDay - prevStartDay
        );
        if (shiftedEnd) patch[endDateField] = shiftedEnd;
      } else if (
        prevEndDay !== null &&
        nextStartDay !== null &&
        prevEndDay < nextStartDay
      ) {
        patch[endDateField] = nextStartIso;
      }
    }
    onUpdateRecord(rowId, patch);
  };

  const handleCreateEvent = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canCreate || !onCreateRecord || !focusedDay) return;
    const title = draftTitle.trim();
    if (!title) return;
    const createdId = onCreateRecord({
      date: focusedDay,
      dateField,
      ...(statusField && availableStatuses[0]
        ? { status: availableStatuses[0], statusField }
        : {}),
      title,
    });
    setDraftTitle('');
    setFocusedDay(null);
    if (typeof createdId === 'string' && createdId) {
      setSelectedEventId(createdId);
    }
  };

  if (rows.length === 0) {
    return (
      <div data-records-calendar="true">
        <DatavizEmpty>No records to place on the calendar yet</DatavizEmpty>
      </div>
    );
  }

  const weekdays =
    projection.weekStart === 'sunday'
      ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const navigate = (delta: number) => {
    setExpandedDay(null);
    setFocusedDay(null);
    setAnchor(
      mode === 'week'
        ? (addCalendarDays(projection.anchorDate, delta * 7) ??
            projection.anchorDate)
        : shiftMonth(projection.anchorDate, delta)
    );
  };
  const title =
    mode === 'week'
      ? `${shortDate(projection.gridStartDate)} – ${shortDate(projection.gridEndDate)}, ${projection.gridEndDate.slice(0, 4)}`
      : projection.monthLabel;

  const selectedDateValue = selectedRow
    ? formatFormulaScalar(selectedRow.values[dateField] ?? null)
    : '';
  const selectedEndValue =
    selectedRow && endDateField
      ? formatFormulaScalar(selectedRow.values[endDateField] ?? null)
      : '';
  const selectedStatusValue =
    selectedRow && statusField
      ? formatFormulaScalar(selectedRow.values[statusField] ?? null)
      : '';
  const selectedMetaFields = selectedRow
    ? Object.entries(selectedRow.values).filter(([key, value]) => {
        if (
          key === titleField ||
          key === dateField ||
          key === endDateField ||
          key === statusField ||
          key === 'file.name' ||
          key === 'file.path' ||
          key === 'file.folder'
        ) {
          return false;
        }
        return formatFormulaScalar(value).length > 0;
      })
    : [];

  return (
    <div data-calendar-mode={mode} data-records-calendar="true">
      <ViewToolbar>
        <Segmented
          label="Calendar range"
          options={[
            ['month', 'Month'],
            ['week', 'Week'],
          ]}
          value={mode}
          onChange={(next) => {
            setMode(next);
            setExpandedDay(null);
            setFocusedDay(null);
          }}
        />
        <div className="flex items-center gap-1">
          <Button
            aria-label={mode === 'week' ? 'Previous week' : 'Previous month'}
            className="size-7 p-0"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => navigate(-1)}
          >
            <ChevronLeftIcon className="size-4" />
          </Button>
          <Button
            className="h-7 px-2 text-xs"
            disabled={today === null}
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              if (today) setAnchor(today);
              setExpandedDay(null);
              setFocusedDay(null);
            }}
          >
            Today
          </Button>
          <Button
            aria-label={mode === 'week' ? 'Next week' : 'Next month'}
            className="size-7 p-0"
            size="sm"
            type="button"
            variant="ghost"
            onClick={() => navigate(1)}
          >
            <ChevronRightIcon className="size-4" />
          </Button>
        </div>
        <h4
          aria-live="polite"
          className="text-sm font-semibold text-foreground"
          data-calendar-title="true"
        >
          {title}
        </h4>
        {canCreate && (
          <Button
            aria-label="Add event"
            className="ml-auto h-7 gap-1 px-2 text-xs sm:hidden"
            data-calendar-add-toolbar="true"
            size="sm"
            type="button"
            variant="outline"
            onClick={() => {
              const targetIso =
                focusedDay ??
                (today && dayByIso.has(today) ? today : null) ??
                projection.weeks
                  .flatMap((week) => week.days)
                  .find((day) => day.inCurrentMonth)?.date ??
                projection.anchorDate;
              focusCalendarDay(targetIso, true);
            }}
          >
            <PlusIcon className="size-3.5" />
            Add
          </Button>
        )}
        {colorKeys.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground sm:ml-auto">
            {colorKeys.map((key, idx) => (
              <span key={key} className="inline-flex items-center gap-1">
                <span
                  className={cn(
                    'size-2 rounded-full',
                    getTimelineSeriesClass(key, idx)
                  )}
                />
                {key}
              </span>
            ))}
          </div>
        )}
      </ViewToolbar>

      {selectedRow && (
        <div
          aria-label={`Record details for ${labelOf(selectedRow)}`}
          className="flex flex-col gap-2 border-b border-border bg-muted/25 px-3 py-2.5 text-xs"
          data-calendar-detail={selectedRow.id}
          role="region"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            {canEdit && onUpdateRecord ? (
              <Input
                aria-label="Event title"
                className="h-7 max-w-xs bg-background text-xs font-semibold"
                data-calendar-edit-title="true"
                value={labelOf(selectedRow)}
                onChange={(e) =>
                  onUpdateRecord(selectedRow.id, {
                    [titleField]: e.target.value,
                  })
                }
              />
            ) : (
              <span className="font-semibold text-foreground">
                {labelOf(selectedRow)}
              </span>
            )}
            <button
              aria-label="Close event details"
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              type="button"
              onClick={() => setSelectedEventId(null)}
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span>{readRecordsFieldLabel(columnLabels, dateField)}</span>
              {canEdit && onUpdateRecord ? (
                <input
                  aria-label="Event date"
                  className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground tabular-nums focus:ring-1 focus:ring-ring focus:outline-none"
                  data-calendar-edit-date="true"
                  type="date"
                  value={selectedDateValue}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    if (!nextDate) {
                      onUpdateRecord(selectedRow.id, { [dateField]: null });
                      return;
                    }
                    const patch: Record<string, string | null> = {
                      [dateField]: nextDate,
                    };
                    if (
                      endDateField &&
                      selectedEndValue &&
                      selectedEndValue < nextDate
                    ) {
                      patch[endDateField] = nextDate;
                    }
                    onUpdateRecord(selectedRow.id, patch);
                  }}
                />
              ) : (
                <span className="font-mono text-foreground tabular-nums">
                  {selectedDateValue || 'Unscheduled'}
                </span>
              )}
            </label>
            {endDateField && (config?.endDateField || selectedEndValue) && (
              <label className="inline-flex items-center gap-1.5 text-muted-foreground">
                <span>{readRecordsFieldLabel(columnLabels, endDateField)}</span>
                {canEdit && onUpdateRecord ? (
                  <input
                    aria-label="End date"
                    className="h-7 rounded-md border border-border bg-background px-2 text-xs text-foreground tabular-nums focus:ring-1 focus:ring-ring focus:outline-none"
                    data-calendar-edit-end-date="true"
                    min={selectedDateValue || undefined}
                    type="date"
                    value={selectedEndValue}
                    onChange={(e) =>
                      onUpdateRecord(selectedRow.id, {
                        [endDateField]: e.target.value || null,
                      })
                    }
                  />
                ) : (
                  <span className="font-mono text-foreground tabular-nums">
                    {selectedEndValue || '—'}
                  </span>
                )}
              </label>
            )}
            {statusField && availableStatuses.length > 0 && (
              <div
                aria-label="Event status"
                className="inline-flex flex-wrap items-center gap-1"
                role="group"
              >
                <span className="mr-0.5 text-muted-foreground">
                  {readRecordsFieldLabel(columnLabels, statusField)}
                </span>
                {availableStatuses.map((option) => {
                  const active = selectedStatusValue === option;
                  return canEdit && onUpdateRecord ? (
                    <button
                      key={option}
                      aria-pressed={active}
                      className={cn(
                        'h-6 rounded-full border px-2 text-xs font-medium transition-colors',
                        active
                          ? 'border-foreground/20 bg-foreground text-background'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground'
                      )}
                      data-calendar-status-option={option}
                      type="button"
                      onClick={() =>
                        onUpdateRecord(selectedRow.id, {
                          [statusField]: option,
                        })
                      }
                    >
                      {option}
                    </button>
                  ) : active ? (
                    <span
                      key={option}
                      className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
                    >
                      {option}
                    </span>
                  ) : null;
                })}
              </div>
            )}
          </div>
          {selectedMetaFields.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              {selectedMetaFields.map(([key, value]) => (
                <span
                  key={key}
                  className="rounded bg-background px-1.5 py-0.5 ring-1 ring-border"
                >
                  {readRecordsFieldLabel(columnLabels, key)}:{' '}
                  <span className="text-foreground">
                    {formatFormulaScalar(value)}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {focusedDay && focusedDayCell && (
        <div
          aria-label={`Day details for ${focusedDay}`}
          className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/25 px-3 py-2 text-xs"
          data-calendar-day-panel={focusedDay}
          role="region"
        >
          <span className="font-semibold text-foreground">
            {shortDate(focusedDay)}
          </span>
          {focusedDayCell.events.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {focusedDayCell.events.map((row) => (
                <button
                  key={row.id}
                  className="rounded border border-border bg-background px-1.5 py-0.5 text-foreground transition-colors hover:border-foreground/40 hover:bg-accent"
                  data-calendar-day-event={row.id}
                  type="button"
                  onClick={() => openEvent(row.id)}
                >
                  {labelOf(row)}
                </button>
              ))}
            </div>
          )}
          {canCreate && (
            <form
              className="flex min-w-48 flex-1 items-center gap-1.5"
              onSubmit={handleCreateEvent}
            >
              <Input
                ref={newEventInputRef}
                aria-label="New event title"
                className="h-7 max-w-xs bg-background text-xs"
                data-calendar-add-input="true"
                placeholder={`Add event on ${shortDate(focusedDay)}...`}
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setFocusedDay(null);
                  }
                }}
              />
              <Button
                className="h-7 gap-1 px-2 text-xs"
                data-calendar-add-submit="true"
                disabled={draftTitle.trim().length === 0}
                size="sm"
                type="submit"
                variant="secondary"
              >
                <PlusIcon className="size-3" />
                Add
              </Button>
            </form>
          )}
          <button
            aria-label="Close day panel"
            className="ml-auto rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            type="button"
            onClick={() => setFocusedDay(null)}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      )}

      <div className="overflow-x-auto">
        <div className="w-full">
          <div className="grid grid-cols-7 border-b border-border bg-muted/30 text-xs font-medium text-muted-foreground">
            {weekdays.map((day) => (
              <div
                key={day}
                className="px-1 py-1 text-center sm:px-2 sm:text-left"
              >
                {day}
              </div>
            ))}
          </div>
          {projection.weeks.map((week) => {
            const lanes = layoutWeekLanes(week, projection.maxChipsPerDay);
            const hasMore = lanes.hiddenByCol.some((n) => n > 0);
            const expanded = week.days.find((day) => day.date === expandedDay);
            return (
              <React.Fragment key={week.days[0]?.date}>
                <div
                  className={cn(
                    'grid grid-cols-7 border-b border-border',
                    mode === 'week' ? 'min-h-40' : 'min-h-24'
                  )}
                  style={{
                    gridTemplateRows: `1.5rem repeat(${lanes.laneCount}, 1.375rem) ${hasMore ? '1.25rem' : ''} 1fr`,
                  }}
                >
                  {week.days.map((day, col) => {
                    const isFocused = focusedDay === day.date;
                    const isDropActive = dropDay === day.date;
                    return (
                      <div
                        key={day.date}
                        aria-label={day.date}
                        className={cn(
                          'group/day relative cursor-pointer border-r border-border transition-colors last:border-r-0 hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
                          !day.inCurrentMonth && 'bg-muted/40',
                          isFocused &&
                            'bg-primary/5 ring-1 ring-primary/40 ring-inset',
                          isDropActive &&
                            'bg-primary/10 ring-2 ring-primary ring-inset'
                        )}
                        data-calendar-day={day.date}
                        data-drop-active={isDropActive || undefined}
                        data-selected={isFocused || undefined}
                        role="gridcell"
                        style={{ gridColumn: col + 1, gridRow: '1 / -1' }}
                        tabIndex={0}
                        onClick={() => focusCalendarDay(day.date)}
                        onKeyDown={(e) => {
                          if (
                            e.target === e.currentTarget &&
                            (e.key === 'Enter' || e.key === ' ')
                          ) {
                            e.preventDefault();
                            focusCalendarDay(day.date);
                          }
                        }}
                        onDragLeave={(e) => {
                          e.stopPropagation();
                          if (
                            !e.currentTarget.contains(
                              e.relatedTarget as Node | null
                            )
                          ) {
                            setDropDay((cur) =>
                              cur === day.date ? null : cur
                            );
                          }
                        }}
                        onDragOver={(e) => {
                          if (!canEdit) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = 'move';
                          setDropDay(day.date);
                        }}
                        onDrop={(e) => {
                          if (!canEdit) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const droppedId =
                            e.dataTransfer.getData(CALENDAR_EVENT_MIME) ||
                            draggedEventRef.current ||
                            e.dataTransfer.getData('text/plain');
                          setDropDay(null);
                          setDraggedEventId(null);
                          draggedEventRef.current = null;
                          if (droppedId) rescheduleEvent(droppedId, day.date);
                        }}
                      >
                        <div className="flex items-center p-1">
                          <span
                            className={cn(
                              'inline-flex size-5 items-center justify-center rounded-full text-xs tabular-nums',
                              day.inCurrentMonth
                                ? 'text-foreground'
                                : 'text-muted-foreground',
                              day.date === today &&
                                'bg-primary font-semibold text-primary-foreground'
                            )}
                          >
                            {day.dayOfMonth}
                          </span>
                        </div>
                        {canCreate && (
                          <button
                            aria-label={`Add event on ${day.date}`}
                            className={cn(
                              'absolute top-1 right-1 z-20 hidden size-5 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 sm:inline-flex',
                              isFocused
                                ? 'opacity-100'
                                : 'opacity-0 group-hover/day:opacity-100'
                            )}
                            data-calendar-add={day.date}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              focusCalendarDay(day.date, true);
                            }}
                          >
                            <PlusIcon className="size-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {lanes.placed.map(({ lane, span }) => {
                    const selected = selectedEventId === span.id;
                    const spanColorKey = colorField
                      ? formatFormulaScalar(span.row.values[colorField] ?? null)
                      : null;
                    const spanColorIdx = spanColorKey
                      ? colorKeys.indexOf(spanColorKey)
                      : -1;
                    return (
                      <button
                        key={span.id}
                        aria-pressed={selected}
                        className={cn(
                          'relative z-10 mx-0.5 my-0.5 cursor-pointer truncate rounded-r rounded-l-none border-l-2 px-1 text-left text-[11px] leading-5 font-medium text-foreground transition-shadow hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:mx-1 sm:px-1.5 sm:text-xs',
                          calendarSpanTone(spanColorKey, spanColorIdx),
                          span.continuesBefore &&
                            'ml-0 rounded-l-none border-l-0',
                          span.continuesAfter && 'mr-0 rounded-r-none',
                          selected && 'ring-2 ring-foreground/80',
                          draggedEventId === span.id && 'opacity-50'
                        )}
                        data-calendar-event={span.id}
                        data-continues-after={span.continuesAfter || undefined}
                        data-continues-before={
                          span.continuesBefore || undefined
                        }
                        data-selected={selected || undefined}
                        draggable={canEdit}
                        style={{
                          gridColumn: `${span.startCol + 1} / span ${span.spanDays}`,
                          gridRow: lane + 2,
                        }}
                        title={`${span.label}: ${span.startDate}${span.endDate === span.startDate ? '' : ` → ${span.endDate}`}`}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openEvent(span.id);
                        }}
                        onDragEnd={(e) => {
                          e.stopPropagation();
                          draggedEventRef.current = null;
                          setDraggedEventId(null);
                          setDropDay(null);
                        }}
                        onDragStart={(e) => {
                          if (!canEdit) return;
                          e.stopPropagation();
                          draggedEventRef.current = span.id;
                          setDraggedEventId(span.id);
                          e.dataTransfer.setData(CALENDAR_EVENT_MIME, span.id);
                          e.dataTransfer.setData('text/plain', span.id);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                      >
                        {span.continuesBefore ? '… ' : ''}
                        {span.label}
                      </button>
                    );
                  })}
                  {lanes.hiddenByCol.map((hidden, col) => {
                    const day = week.days[col];
                    if (!day || hidden === 0) return null;
                    return (
                      <button
                        key={day.date}
                        aria-expanded={expandedDay === day.date}
                        aria-label={`Show ${hidden} more on ${day.date}`}
                        className="relative z-10 mx-1 rounded px-1 text-left text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                        data-calendar-more={day.date}
                        style={{
                          gridColumn: col + 1,
                          gridRow: lanes.laneCount + 2,
                        }}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedDay((open) =>
                            open === day.date ? null : day.date
                          );
                        }}
                      >
                        +{hidden} more
                      </button>
                    );
                  })}
                </div>
                {expanded && (
                  <div
                    aria-label={`All items on ${expanded.date}`}
                    className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/30 px-3 py-2 text-xs"
                    data-calendar-day-list={expanded.date}
                    role="group"
                  >
                    <span className="font-medium text-foreground">
                      {shortDate(expanded.date)}
                    </span>
                    {expanded.events.map((row) => (
                      <button
                        key={row.id}
                        className="rounded border border-border bg-background px-1.5 py-0.5 text-foreground transition-colors hover:border-foreground/40 hover:bg-accent"
                        type="button"
                        onClick={() => openEvent(row.id)}
                      >
                        {labelOf(row)}
                      </button>
                    ))}
                    <button
                      aria-label="Close day list"
                      className="ml-auto rounded p-0.5 text-muted-foreground hover:text-foreground"
                      type="button"
                      onClick={() => setExpandedDay(null)}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
      <UnscheduledTray rows={projection.unscheduled} onSelectRow={openEvent} />
    </div>
  );
}

const ASPECT_CLASS = {
  '1:1': 'aspect-square',
  '4:3': 'aspect-[4/3]',
  '16:9': 'aspect-video',
} as const;

function hueOf(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 31 + text.charCodeAt(i)) % 360;
  }
  return hash;
}

function GalleryCover({
  fit,
  title,
  url,
}: {
  fit: 'contain' | 'cover';
  title: string;
  url: string | null;
}) {
  const editor = useEditor();
  const [failedUrl, setFailedUrl] = React.useState<string | null>(null);

  if (url && isInertRemoteMedia(editor, url)) {
    return (
      <div
        className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-xs text-muted-foreground"
        data-records-gallery-cover="inert"
        role="img"
        aria-label={`Remote cover not loaded: ${url}`}
      >
        <EyeOffIcon aria-hidden className="size-4" />
        Remote cover not loaded
      </div>
    );
  }
  if (url && failedUrl !== url) {
    return (
      // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] Copied UI renders a sanitized record cover URL outside any Next image loader.
      <img
        alt=""
        className={cn(
          'absolute inset-0 size-full',
          fit === 'cover' ? 'object-cover' : 'object-contain p-2'
        )}
        data-records-gallery-cover="image"
        loading="lazy"
        src={url}
        onError={() => setFailedUrl(url)}
      />
    );
  }
  const hue = hueOf(title);
  const initials = title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');
  return (
    <div
      aria-hidden
      className="absolute inset-0 flex items-end p-3"
      data-records-gallery-cover="art"
      style={{
        backgroundImage: `radial-gradient(circle at 85% 15%, oklch(0.9 0.08 ${hue} / 0.55), transparent 45%), linear-gradient(135deg, oklch(0.68 0.13 ${hue}), oklch(0.5 0.14 ${(hue + 50) % 360}))`,
      }}
    >
      <span className="text-2xl font-semibold tracking-tight text-white/90 drop-shadow-sm">
        {initials}
      </span>
    </div>
  );
}

/** Card gallery with aspect-ratio and fit toggles and inert-safe covers. */
export function RecordsGalleryView({
  columnLabels = NO_LABELS,
  config,
  currencyFields,
  rows,
}: {
  rows: readonly BasesEvaluatedRow[];
  columnLabels?: ColumnLabels;
  config?: BasesGalleryConfig;
  currencyFields?: ReadonlySet<string>;
}) {
  const [aspectRatio, setAspectRatio] = React.useState(
    config?.aspectRatio ?? '16:9'
  );
  const [fit, setFit] = React.useState(config?.fit ?? 'cover');
  const projection = React.useMemo(
    () => projectGalleryView(rows, { ...config, aspectRatio, fit }),
    [aspectRatio, config, fit, rows]
  );

  return (
    <div data-records-gallery="true">
      <ViewToolbar>
        <Segmented
          label="Cover aspect ratio"
          options={[
            ['16:9', '16:9'],
            ['4:3', '4:3'],
            ['1:1', '1:1'],
          ]}
          value={aspectRatio}
          onChange={setAspectRatio}
        />
        <Segmented
          label="Cover fit"
          options={[
            ['cover', 'Cover'],
            ['contain', 'Contain'],
          ]}
          value={fit}
          onChange={setFit}
        />
      </ViewToolbar>
      {projection.cards.length === 0 ? (
        <DatavizEmpty>No records to show yet</DatavizEmpty>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-3 p-3">
          {projection.cards.map((card) => (
            <article
              key={card.id}
              className="min-w-0 overflow-hidden rounded-lg border border-border bg-background shadow-2xs"
              data-records-gallery-card={card.id}
            >
              <div
                className={cn(
                  'relative overflow-hidden bg-muted',
                  ASPECT_CLASS[projection.aspectRatio]
                )}
              >
                <GalleryCover
                  fit={projection.fit}
                  title={card.title}
                  url={card.coverUrl}
                />
              </div>
              <div className="p-3">
                <h4
                  className="truncate text-sm font-semibold text-foreground"
                  title={card.title}
                >
                  {card.title}
                </h4>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                  {card.fields
                    .filter((field) => field.value !== card.title)
                    .slice(0, 4)
                    .map((field) => {
                      const fieldLabel = readRecordsFieldLabel(
                        columnLabels,
                        field.key
                      );
                      const isCurrency = currencyFields
                        ? currencyFields.has(field.key)
                        : isCurrencyLedgerColumn(fieldLabel);
                      const isStatus =
                        RECORDS_STATUS_COLUMN_RE.test(fieldLabel);
                      return (
                        <React.Fragment key={field.key}>
                          <dt className="text-muted-foreground">
                            {fieldLabel}
                          </dt>
                          <dd className="truncate text-right text-foreground tabular-nums">
                            {isStatus ? (
                              <span
                                className={cn(
                                  'inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
                                  getRecordsStatusTone(field.value)
                                )}
                              >
                                {field.value}
                              </span>
                            ) : (
                              formatLedgerDisplayValue(field.value, isCurrency)
                            )}
                          </dd>
                        </React.Fragment>
                      );
                    })}
                </dl>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

type PivotZone = 'available' | 'cols' | 'rows' | 'value';
type PivotLayout = Readonly<{
  agg: LedgerSummaryKind;
  colFields: readonly string[];
  rowFields: readonly string[];
  valueField: string | null;
}>;

function movePivotField(
  layout: PivotLayout,
  field: string,
  zone: PivotZone,
  numeric: boolean
): PivotLayout {
  const rowFields = layout.rowFields.filter((f) => f !== field);
  const colFields = layout.colFields.filter((f) => f !== field);
  const valueField = layout.valueField === field ? null : layout.valueField;
  if (zone === 'rows') {
    return {
      ...layout,
      colFields,
      rowFields: [...rowFields, field].slice(-4),
      valueField,
    };
  }
  if (zone === 'cols') {
    return {
      ...layout,
      colFields: [...colFields, field].slice(-2),
      rowFields,
      valueField,
    };
  }
  if (zone === 'value') {
    return {
      agg: numeric && layout.agg === 'count' ? 'sum' : layout.agg,
      colFields,
      rowFields,
      valueField: field,
    };
  }
  return {
    agg: valueField ? layout.agg : 'count',
    colFields,
    rowFields,
    valueField,
  };
}

function PivotIconButton({
  icon,
  onClick,
  text,
}: {
  icon: React.ReactNode;
  text: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={text}
      className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      title={text}
      type="button"
      onClick={onClick}
    >
      {icon}
    </button>
  );
}

const PIVOT_ZONES: ReadonlyArray<
  readonly [Exclude<PivotZone, 'available'>, string]
> = [
  ['rows', 'Rows'],
  ['cols', 'Columns'],
  ['value', 'Value'],
];

/**
 * Pivot matrix with drag-to-group fields (buttons do the same moves from the
 * keyboard) and Sum, Avg, Count, Min and Max with row, column and grand totals.
 */
export function RecordsPivotView({
  columnLabels = NO_LABELS,
  config,
  currencyFields,
  rows,
}: {
  rows: readonly BasesEvaluatedRow[];
  columnLabels?: ColumnLabels;
  config?: BasesPivotConfig;
  currencyFields?: ReadonlySet<string>;
}) {
  const fields = React.useMemo(() => listRecordsFields(rows), [rows]);
  const [layoutOverride, setLayoutOverride] =
    React.useState<PivotLayout | null>(null);
  const [dropZone, setDropZone] = React.useState<PivotZone | null>(null);
  const pivotScrollRef = React.useRef<HTMLDivElement | null>(null);
  const [showPivotRightFade, setShowPivotRightFade] = React.useState(false);

  const syncPivotRightFade = React.useCallback(() => {
    const el = pivotScrollRef.current;
    if (!el) {
      setShowPivotRightFade(false);
      return;
    }
    setShowPivotRightFade(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);

  React.useEffect(() => {
    syncPivotRightFade();
    const el = pivotScrollRef.current;
    if (!el) return undefined;
    const stopContainer = observeResize(el, syncPivotRightFade);
    const tableEl =
      el.firstElementChild instanceof HTMLElement ? el.firstElementChild : null;
    const stopTable = tableEl
      ? observeResize(tableEl, syncPivotRightFade)
      : null;
    return () => {
      stopContainer();
      stopTable?.();
    };
  }, [layoutOverride, syncPivotRightFade]);
  const inferred = React.useMemo(
    () =>
      config ??
      resolveRecordsPivotConfig({ name: 'Pivot', type: 'pivot' }, rows),
    [config, rows]
  );
  const layout = React.useMemo<PivotLayout>(
    () =>
      layoutOverride ?? {
        agg: inferred?.agg ?? 'count',
        colFields: inferred?.colFields ?? [],
        rowFields: inferred?.rowFields ?? [],
        valueField: inferred?.valueField ?? null,
      },
    [inferred, layoutOverride]
  );
  const maxCells = config?.maxCells;
  const showColTotals = config?.showColTotals;
  const showGrandTotal = config?.showGrandTotal;
  const showRowTotals = config?.showRowTotals;
  const projection = React.useMemo(
    () =>
      layout.rowFields.length === 0
        ? null
        : projectPivotView(rows, {
            agg: layout.valueField ? layout.agg : 'count',
            colFields: layout.colFields,
            rowFields: layout.rowFields,
            ...(maxCells !== undefined ? { maxCells } : {}),
            ...(showColTotals !== undefined ? { showColTotals } : {}),
            ...(showGrandTotal !== undefined ? { showGrandTotal } : {}),
            ...(showRowTotals !== undefined ? { showRowTotals } : {}),
            ...(layout.valueField ? { valueField: layout.valueField } : {}),
          }),
    [layout, maxCells, rows, showColTotals, showGrandTotal, showRowTotals]
  );

  if (rows.length === 0) {
    return (
      <div data-records-pivot="true">
        <DatavizEmpty>No records to pivot yet</DatavizEmpty>
      </div>
    );
  }

  const label = (field: string) => readRecordsFieldLabel(columnLabels, field);
  const isNumeric = (field: string) => fields.numeric.includes(field);
  const move = (field: string, zone: PivotZone) => {
    if (!fields.all.includes(field)) return;
    setLayoutOverride(movePivotField(layout, field, zone, isNumeric(field)));
  };
  const zoneFields: Record<PivotZone, readonly string[]> = {
    available: fields.all.filter(
      (f) =>
        !layout.rowFields.includes(f) &&
        !layout.colFields.includes(f) &&
        layout.valueField !== f
    ),
    cols: layout.colFields,
    rows: layout.rowFields,
    value: layout.valueField ? [layout.valueField] : [],
  };
  const dropProps = (zone: PivotZone) => ({
    'data-drop-active': dropZone === zone || undefined,
    'data-pivot-zone': zone,
    onDragLeave: () => setDropZone((z) => (z === zone ? null : z)),
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropZone(zone);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDropZone(null);
      move(e.dataTransfer.getData('text/plain'), zone);
    },
  });
  const chip = (field: string, zone: PivotZone) => (
    <span
      key={field}
      className="inline-flex cursor-grab items-center gap-1 rounded-md border border-border bg-background py-0.5 pr-0.5 pl-2 text-xs text-foreground shadow-2xs active:cursor-grabbing"
      data-pivot-field={field}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', field);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      {label(field)}
      {zone === 'available' && (
        <>
          <PivotIconButton
            icon={<Rows3Icon className="size-3" />}
            text={`Add ${label(field)} to rows`}
            onClick={() => move(field, 'rows')}
          />
          <PivotIconButton
            icon={<Columns3Icon className="size-3" />}
            text={`Add ${label(field)} to columns`}
            onClick={() => move(field, 'cols')}
          />
          {isNumeric(field) && (
            <PivotIconButton
              icon={<Radical className="size-3" />}
              text={`Use ${label(field)} as value`}
              onClick={() => move(field, 'value')}
            />
          )}
        </>
      )}
      {(zone === 'rows' || zone === 'cols') && (
        <PivotIconButton
          icon={<ChevronsUpDown className="size-3" />}
          text={`Move ${label(field)} to ${zone === 'rows' ? 'columns' : 'rows'}`}
          onClick={() => move(field, zone === 'rows' ? 'cols' : 'rows')}
        />
      )}
      {zone !== 'available' && (
        <PivotIconButton
          icon={<XIcon className="size-3" />}
          text={`Remove ${label(field)}`}
          onClick={() => move(field, 'available')}
        />
      )}
    </span>
  );
  const rawTable = projection
    ? pivotProjectionToTable(projection, columnLabels, 'Pivot')
    : null;
  const valueIsCurrency = Boolean(
    layout.valueField &&
    layout.agg !== 'count' &&
    (currencyFields
      ? currencyFields.has(layout.valueField)
      : isCurrencyLedgerColumn(label(layout.valueField)))
  );
  const table = rawTable
    ? {
        ...rawTable,
        footer: rawTable.footer
          ? rawTable.footer.map((cell, idx) =>
              rawTable.numeric[idx]
                ? formatLedgerDisplayValue(cell, valueIsCurrency)
                : cell
            )
          : null,
        rows: rawTable.rows.map((row) =>
          row.map((cell, idx) =>
            rawTable.numeric[idx]
              ? formatLedgerDisplayValue(cell, valueIsCurrency)
              : cell
          )
        ),
      }
    : null;

  return (
    <div data-records-pivot="true">
      <div className="flex flex-col gap-2 border-b border-border px-3 py-2">
        <div
          className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1 data-drop-active:border-primary data-drop-active:bg-primary/5"
          {...dropProps('available')}
        >
          <span className="mr-1 text-xs font-medium text-muted-foreground">
            Fields
          </span>
          {zoneFields.available.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              All fields in use
            </span>
          ) : (
            zoneFields.available.map((field) => chip(field, 'available'))
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {PIVOT_ZONES.map(([zone, title]) => (
            <div
              key={zone}
              aria-label={`${title} fields`}
              className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 data-drop-active:border-primary data-drop-active:bg-primary/5"
              role="group"
              {...dropProps(zone)}
            >
              <span className="mr-1 text-xs font-medium text-muted-foreground">
                {title}
              </span>
              {zoneFields[zone].length === 0 ? (
                <span className="text-xs text-muted-foreground/70">
                  {zone === 'value' ? 'Count of rows' : 'Drop a field'}
                </span>
              ) : (
                zoneFields[zone].map((field) => chip(field, zone))
              )}
            </div>
          ))}
        </div>
        <Segmented
          label="Pivot aggregation"
          options={
            layout.valueField
              ? AGG_OPTIONS
              : AGG_OPTIONS.filter(([agg]) => agg === 'count')
          }
          value={layout.valueField ? layout.agg : 'count'}
          onChange={(agg) => setLayoutOverride({ ...layout, agg })}
        />
      </div>
      {projection?.budgetExceeded ? (
        <div
          className="m-3 flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
          data-pivot-budget-exceeded="true"
          role="status"
        >
          <TriangleAlertIcon className="size-3.5 shrink-0" />
          This pivot would need more cells than its budget allows. Remove a row
          or column field to narrow it.
        </div>
      ) : table ? (
        <div className="relative">
          <RecordsDataTable
            className="max-h-[28rem]"
            scrollRef={pivotScrollRef}
            table={table}
            onScroll={syncPivotRightFade}
          />
          {showPivotRightFade && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 right-0 w-7 bg-linear-to-l from-card via-card/85 to-transparent"
            />
          )}
        </div>
      ) : (
        <DatavizEmpty>Drag a field into Rows to build the matrix</DatavizEmpty>
      )}
    </div>
  );
}

const CHART_TYPES: ReadonlyArray<readonly [BasesChartType, string]> = [
  ['bar', 'Bar'],
  ['line', 'Line'],
  ['donut', 'Donut'],
];
const COUNT_OPTION = '__count__';

/**
 * Bar, Line or Donut chart over one grouping field, with focusable marks, a
 * live callout for the active bucket, and a data table fallback.
 */
export function RecordsChartView({
  columnLabels = NO_LABELS,
  config,
  currencyFields,
  rows,
}: {
  rows: readonly BasesEvaluatedRow[];
  columnLabels?: ColumnLabels;
  config?: BasesChartConfig;
  currencyFields?: ReadonlySet<string>;
}) {
  const fields = React.useMemo(() => listRecordsFields(rows), [rows]);
  const [overrides, setOverrides] = React.useState<Partial<BasesChartConfig>>(
    {}
  );
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);
  const [showDataTable, setShowDataTable] = React.useState(false);
  const chartWrapRef = React.useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = React.useState<number | undefined>(
    undefined
  );

  React.useEffect(() => {
    const el = chartWrapRef.current;
    if (!el) return undefined;
    const sync = () => {
      const next = Math.round(el.clientWidth);
      if (next > 0) {
        setChartWidth(Math.max(280, Math.min(960, next)));
      }
    };
    sync();
    return observeResize(el, sync);
  }, []);
  const base = React.useMemo(
    () =>
      config ??
      resolveRecordsChartConfig({ name: 'Chart', type: 'chart' }, rows),
    [config, rows]
  );
  const effective = React.useMemo(
    () => (base ? { ...base, ...overrides } : null),
    [base, overrides]
  );
  const projection = React.useMemo(
    () => (effective ? projectChartView(rows, effective) : null),
    [effective, rows]
  );

  if (rows.length === 0 || !effective || !projection) {
    return (
      <div data-records-chart="true">
        <DatavizEmpty>
          {rows.length === 0
            ? 'No records to chart yet'
            : 'No field to group the chart by'}
        </DatavizEmpty>
      </div>
    );
  }

  const update = (patch: Partial<BasesChartConfig>) => {
    setActiveIndex(null);
    setOverrides((prev) => ({ ...prev, ...patch }));
  };
  const active = activeIndex === null ? null : projection.buckets[activeIndex];
  const groupFields = fields.all.includes(effective.xField)
    ? fields.all
    : [effective.xField, ...fields.all];
  const numericFields =
    effective.yField && !fields.numeric.includes(effective.yField)
      ? [effective.yField, ...fields.numeric]
      : fields.numeric;
  const valueOptions: ReadonlyArray<readonly [string, string]> = [
    [COUNT_OPTION, 'Count of rows'],
    ...numericFields.map(
      (f) => [f, readRecordsFieldLabel(columnLabels, f)] as const
    ),
  ];
  const valueIsCurrency = Boolean(
    effective.yField &&
    effective.agg !== 'count' &&
    (currencyFields
      ? currencyFields.has(effective.yField)
      : isCurrencyLedgerColumn(
          readRecordsFieldLabel(columnLabels, effective.yField)
        ))
  );
  const rawChartTable = showDataTable
    ? chartProjectionToTable(projection, columnLabels, 'Chart data')
    : null;
  const chartTable = rawChartTable
    ? {
        ...rawChartTable,
        footer: rawChartTable.footer
          ? rawChartTable.footer.map((cell, idx) =>
              idx === 1 ? formatLedgerDisplayValue(cell, valueIsCurrency) : cell
            )
          : null,
        rows: rawChartTable.rows.map((row) =>
          row.map((cell, idx) =>
            idx === 1 ? formatLedgerDisplayValue(cell, valueIsCurrency) : cell
          )
        ),
      }
    : null;

  return (
    <div data-chart-type={projection.chartType} data-records-chart="true">
      <ViewToolbar>
        <Segmented
          label="Chart type"
          options={CHART_TYPES}
          value={effective.chartType}
          onChange={(chartType) => update({ chartType })}
        />
        {effective.chartType === 'line' && (
          <button
            aria-pressed={effective.cumulative === true}
            className={cn(
              'h-7 rounded-md border border-border px-2 text-xs font-medium text-muted-foreground hover:text-foreground',
              effective.cumulative && 'bg-secondary text-foreground'
            )}
            type="button"
            onClick={() => update({ cumulative: !effective.cumulative })}
          >
            Cumulative
          </button>
        )}
        <FieldSelect
          label="Group by"
          options={groupFields.map(
            (f) => [f, readRecordsFieldLabel(columnLabels, f)] as const
          )}
          value={effective.xField}
          onChange={(xField) => update({ xField })}
        />
        <FieldSelect
          label="Value"
          options={valueOptions}
          value={effective.yField ?? COUNT_OPTION}
          onChange={(value) =>
            update(
              value === COUNT_OPTION
                ? { agg: 'count', yField: undefined }
                : {
                    agg: effective.agg === 'count' ? 'sum' : effective.agg,
                    yField: value,
                  }
            )
          }
        />
        {effective.yField && (
          <FieldSelect
            label="Aggregate"
            options={AGG_OPTIONS.filter(([agg]) => agg !== 'count')}
            value={effective.agg}
            onChange={(agg) => {
              const next = AGG_OPTIONS.find(([option]) => option === agg)?.[0];
              if (next) update({ agg: next });
            }}
          />
        )}
      </ViewToolbar>
      <div className="relative px-3 pt-3 pb-3">
        <div className="mb-2 flex min-h-6 flex-wrap items-center justify-between gap-2 text-xs">
          <div
            aria-live="polite"
            className={cn(
              'flex flex-wrap items-baseline gap-x-2',
              !active && 'text-muted-foreground'
            )}
            data-records-chart-tooltip={active ? active.key : undefined}
            role="status"
          >
            {active ? (
              <>
                <span className="font-medium text-foreground">
                  {active.label}
                </span>
                <span className="font-medium text-foreground tabular-nums">
                  {formatLedgerDisplayValue(active.display, valueIsCurrency)}
                </span>
                {active.sharePercent !== null && (
                  <span className="text-muted-foreground tabular-nums">
                    {active.sharePercent}% of total
                  </span>
                )}
                <span className="text-muted-foreground">
                  {active.count} {active.count === 1 ? 'record' : 'records'}
                </span>
              </>
            ) : (
              <span>
                {effective.yField
                  ? `${formatRecordsAggLabel(effective.agg)} of ${readRecordsFieldLabel(columnLabels, effective.yField)}`
                  : 'Count of rows'}{' '}
                by {readRecordsFieldLabel(columnLabels, effective.xField)} ·
                hover or focus a mark
              </span>
            )}
          </div>
          <button
            aria-expanded={showDataTable}
            className={cn(
              'inline-flex h-6 shrink-0 items-center rounded border border-border bg-background px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              showDataTable && 'bg-secondary text-foreground'
            )}
            type="button"
            onClick={() => setShowDataTable((open) => !open)}
          >
            Chart data
          </button>
        </div>
        <div ref={chartWrapRef}>
          <RecordsChartSvg
            activeIndex={activeIndex}
            className="max-h-80"
            format={valueIsCurrency ? 'currency' : undefined}
            height={chartWidth !== undefined && chartWidth < 440 ? 220 : 260}
            projection={projection}
            width={chartWidth}
            onSelectIndex={setActiveIndex}
          />
        </div>
        {chartTable && (
          <div className="mt-3 overflow-hidden rounded-md border border-border">
            <RecordsDataTable table={chartTable} />
          </div>
        )}
      </div>
    </div>
  );
}
