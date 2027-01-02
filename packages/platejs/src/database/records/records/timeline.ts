import { computeCriticalPath } from '../../../calc';
import { arrange } from '../../formula-vm';
import { clampCount, pushTo } from './aggregation';
import type {
  BasesEvaluatedRow,
  BasesTimelineConfig,
  TimelineDependencyType,
  TimelineZoomScale,
} from './bases-types';
import { formatIsoDate, parseIsoDate } from './dates';
import {
  fieldOf,
  type GuessedKey,
  readProjectedRowField,
  resolveRowLabel,
} from './projection';
import { formatFormulaScalar, isTruthy, type FormulaScalar } from './scalars';

const MAX_ROWS = 500;
const MAX_EDGES = 2000;
const MAX_SPAN_DAYS = 3660;
const MAX_LAG_DAYS = 3650;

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

interface Span {
  readonly endDay: number;
  readonly startDay: number;
}
type Task = Omit<TimelineItem, 'isCritical'>;
interface Edge {
  readonly dependency: TimelineDependency;
  readonly from: Task;
  readonly to: Task;
}

const DEPENDENCY = /^(.+?):(FS|SS|FF|SF)([+-]\d+)?$/i;
function parseDependencies(value: FormulaScalar): TimelineDependency[] {
  if (typeof value === 'boolean') return [];
  const texts = Array.isArray(value)
    ? value.map(formatFormulaScalar)
    : formatFormulaScalar(value).split(',');
  return texts.flatMap((raw) => {
    const text = raw.trim();
    const [, id = text, type = 'FS', lag = '0'] = DEPENDENCY.exec(text) ?? [];
    const targetId = id.trim();
    return targetId
      ? {
          lagDays: clampCount(Number(lag), -MAX_LAG_DAYS, MAX_LAG_DAYS, 0),
          targetId,
          type: type.toUpperCase() as TimelineDependencyType,
        }
      : [];
  });
}
/** The first day on which a task of `durationDays` may start, when the one before it runs on `before`. */
function requiredStart(
  before: Span,
  durationDays: number,
  { lagDays, type }: TimelineDependency
): number {
  const from = type.startsWith('F') ? before.endDay : before.startDay;
  const inside = type.endsWith('F') ? durationDays - 1 : 0;
  return from + lagDays - inside + (type === 'FS' ? 1 : 0);
}

/**
 * Projects rows onto a dependency-aware Timeline/Gantt model using inclusive
 * calendar days (`durationDays = endDay - startDay + 1`), explicit milestones,
 * cycle detection, 4-type CPM critical path, and outlier span protection.
 */
function projectTasks(
  rows: readonly BasesEvaluatedRow[],
  config: BasesTimelineConfig = {}
) {
  const diagnostics: string[] = [];
  const nameOf = (key: GuessedKey<'timeline'>) =>
    fieldOf(rows, 'timeline', key, config[key]);
  const startField = nameOf('startField');
  const endField = nameOf('endField');
  const dependencyField = nameOf('dependencyField');
  const colorField = nameOf('colorField');
  const milestoneField = nameOf('milestoneField');
  if (rows.length > MAX_ROWS) {
    diagnostics.push(`Timeline capped at ${MAX_ROWS} rows`);
  }

  const unscheduled: BasesEvaluatedRow[] = [];
  const dated: Task[] = [];
  for (const row of rows.slice(0, MAX_ROWS)) {
    const textIn = (field: string | undefined) =>
      formatFormulaScalar(readProjectedRowField(row, field));
    const end = parseIsoDate(textIn(endField));
    const startDay = parseIsoDate(textIn(startField)) ?? end;
    if (startDay === null) {
      unscheduled.push(row);
      continue;
    }
    if (end !== null && end < startDay) {
      diagnostics.push(
        `Row "${row.id}" has end date before start date; clamped to start date`
      );
    }
    const endDay = Math.max(startDay, end ?? startDay);
    dated.push({
      colorKey: textIn(colorField) || null,
      dependencies: parseDependencies(
        readProjectedRowField(row, dependencyField)
      ),
      durationDays: endDay - startDay + 1,
      endDate: formatIsoDate(endDay),
      endDay,
      id: row.id,
      isMilestone:
        end === null || isTruthy(readProjectedRowField(row, milestoneField)),
      label: resolveRowLabel(row),
      row,
      startDate: formatIsoDate(startDay),
      startDay,
    });
  }

  // One wrong date would otherwise stretch the whole view.
  const starts = dated.map(({ startDay }) => startDay).sort((a, b) => a - b);
  const middle = starts[Math.floor(starts.length / 2)];
  const tasks = dated.filter(({ endDay, id, row, startDay }) => {
    const isNear =
      endDay - startDay <= MAX_SPAN_DAYS &&
      Math.abs(startDay - middle) <= MAX_SPAN_DAYS / 2;
    if (!isNear) {
      diagnostics.push(
        `Row "${id}" falls outside the ${MAX_SPAN_DAYS}-day timeline window and was moved to unscheduled`
      );
      unscheduled.push(row);
    }
    return isNear;
  });

  const byId = new Map(tasks.map((task) => [task.id, task]));
  const edges = tasks
    .flatMap((to) =>
      to.dependencies.flatMap((dependency): Edge[] => {
        const from = byId.get(dependency.targetId);
        return from ? [{ dependency, from, to }] : [];
      })
    )
    .slice(0, MAX_EDGES);
  const into = new Map<string, Edge[]>();
  for (const edge of edges) pushTo(into, edge.to.id, edge);
  const minDay = tasks.length
    ? Math.min(...tasks.map(({ startDay }) => startDay))
    : null;
  const path = computeCriticalPath(
    tasks.map(({ durationDays, id, startDay }) => ({
      dependencies: (into.get(id) ?? []).map(({ dependency, from }) => ({
        id: from.id,
        // The days here are inclusive, and a finish there is the day after.
        lag: dependency.lagDays + (dependency.type === 'SF' ? 1 : 0),
        type: dependency.type,
      })),
      duration: durationDays,
      id,
      minStart: startDay - (minDay ?? 0),
    }))
  );
  const blocked = new Set(
    path.tasks.flatMap(({ cycleBlocked, id }) => (cycleBlocked ? id : []))
  );
  const criticalRowIds = path.tasks.flatMap(
    ({ cycleBlocked, id, isCritical }) =>
      isCritical && !cycleBlocked ? id : []
  );
  const critical = new Set(criticalRowIds);
  const violations = edges.flatMap(({ dependency, from, to }) => {
    const requiredStartDay = requiredStart(from, to.durationDays, dependency);
    return to.startDay < requiredStartDay
      ? {
          dependencyType: dependency.type,
          fromId: from.id,
          lagDays: dependency.lagDays,
          requiredStartDay,
          toId: to.id,
        }
      : [];
  });
  const projection: TimelineProjection = {
    criticalRowIds,
    cycles: path.cycles.map((cycle) => [...cycle, ...cycle.slice(0, 1)]),
    diagnostics,
    items: tasks.map((task) => ({
      ...task,
      isCritical: critical.has(task.id),
    })),
    maxDay: tasks.length
      ? Math.max(...tasks.map(({ endDay }) => endDay))
      : null,
    minDay,
    todayDay: parseIsoDate(config.today),
    unscheduled,
    violations,
    zoom: config.zoom ?? 'week',
  };
  return { blocked, into, projection, tasks };
}

/**
 * Project evaluated Bases rows into a scheduled timeline view with date bounds,
 * dependency edges, violations, and unscheduled items.
 */
export const projectTimelineView = (
  rows: readonly BasesEvaluatedRow[],
  config?: BasesTimelineConfig
): TimelineProjection => projectTasks(rows, config).projection;

/**
 * Pure topological relaxation for cascading a timeline task shift along
 * `FS`/`SS`/`FF`/`SF` dependency edges. Respects existing slack, avoids diamond
 * double-shifting, never pulls successors earlier on negative shifts, and leaves
 * cyclic nodes untouched while reporting `cycleDetected`.
 */
export function cascadeTimelineShift(
  rows: readonly BasesEvaluatedRow[],
  movedRowId: string,
  deltaDays: number,
  config?: BasesTimelineConfig
): TimelineCascadeResult {
  const { blocked, into, projection, tasks } = projectTasks(rows, config);
  const { cycles } = projection;
  const moved = new Map<string, Span>();
  const target = tasks.find(({ id }) => id === movedRowId);
  const ok = target !== undefined && !blocked.has(movedRowId);
  const delta = clampCount(deltaDays, -MAX_SPAN_DAYS, MAX_SPAN_DAYS, 0);
  if (ok && delta !== 0) {
    const { endDay, startDay } = target;
    moved.set(movedRowId, {
      endDay: endDay + delta,
      startDay: startDay + delta,
    });
  }
  if (ok && delta > 0) {
    const places = new Map(tasks.map(({ id }, at) => [id, at]));
    const needs = tasks.map(({ id }) =>
      (into.get(id) ?? []).flatMap(({ from }) => places.get(from.id) ?? [])
    );
    for (const at of arrange(needs).order) {
      const { durationDays, id, startDay } = tasks[at];
      if (id === movedRowId || blocked.has(id)) continue;
      const required = (into.get(id) ?? []).flatMap(({ dependency, from }) => {
        const before = moved.get(from.id);
        return before ? requiredStart(before, durationDays, dependency) : [];
      });
      const start = Math.max(startDay, ...required);
      if (start > startDay) {
        moved.set(id, { endDay: start + durationDays - 1, startDay: start });
      }
    }
  }
  const shifts = [...moved].map(([id, { endDay, startDay }]) => [
    id,
    { endDate: formatIsoDate(endDay), startDate: formatIsoDate(startDay) },
  ]);
  return {
    cycleDetected: cycles.length > 0,
    cycles,
    ok,
    shifts: Object.fromEntries(shifts),
  };
}
