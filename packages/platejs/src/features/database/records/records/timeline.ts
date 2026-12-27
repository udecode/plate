import { computeCriticalPath } from '../../../../calc';
import type {
  BasesEvaluatedRow,
  BasesTimelineConfig,
  TimelineDependencyType,
  TimelineZoomScale,
} from './bases-types';
import { formatIsoDate, parseIsoDate } from './dates';
import {
  TIMELINE_COLOR_CANDIDATES,
  TIMELINE_DEP_CANDIDATES,
  TIMELINE_END_CANDIDATES,
  TIMELINE_MILESTONE_CANDIDATES,
  TIMELINE_START_CANDIDATES,
  firstPresentField,
  readProjectedRowField,
  resolveRowLabel,
} from './projection';
import { formatFormulaScalar, toBoolean, type FormulaScalar } from './scalars';

const TIMELINE_DEP_TAIL_RE = /^(.+?):(FS|SS|FF|SF)([+-]\d+)?$/i;

const MAX_TIMELINE_ROWS = 500;

const MAX_TIMELINE_EDGES = 2000;

const MAX_TIMELINE_SPAN_DAYS = 3660;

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

function parseSingleDependencyToken(
  rawToken: string
): TimelineDependency | null {
  const token = rawToken.trim();
  if (!token) return null;
  const match = TIMELINE_DEP_TAIL_RE.exec(token);
  if (match) {
    const targetId = match[1].trim();
    if (!targetId) return null;
    const type = match[2].toUpperCase() as TimelineDependencyType;
    const lagDays = match[3] ? Number.parseInt(match[3], 10) : 0;
    return {
      lagDays: Number.isFinite(lagDays)
        ? Math.max(-3650, Math.min(3650, lagDays))
        : 0,
      targetId,
      type,
    };
  }
  return {
    lagDays: 0,
    targetId: token,
    type: 'FS',
  };
}

function parseDependenciesField(
  value: FormulaScalar
): readonly TimelineDependency[] {
  if (value === null || value === '' || typeof value === 'boolean') return [];
  const rawTokens: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = formatFormulaScalar(item).trim();
      if (text) rawTokens.push(text);
    }
  } else {
    const text = formatFormulaScalar(value);
    for (const part of text.split(',')) {
      const trimmed = part.trim();
      if (trimmed) rawTokens.push(trimmed);
    }
  }
  const deps: TimelineDependency[] = [];
  for (const tok of rawTokens) {
    const parsed = parseSingleDependencyToken(tok);
    if (parsed) deps.push(parsed);
  }
  return deps;
}

function computeRequiredStartDay(
  predStart: number,
  predEnd: number,
  succDur: number,
  depType: TimelineDependencyType,
  lagDays: number
): number {
  switch (depType) {
    case 'FS': {
      return predEnd + 1 + lagDays;
    }
    case 'SS': {
      return predStart + lagDays;
    }
    case 'FF': {
      return predEnd + lagDays - (succDur - 1);
    }
    default: {
      return predStart + lagDays - (succDur - 1);
    }
  }
}

function buildTimelineGraphAnalysis(
  items: ReadonlyArray<
    Readonly<{
      dependencies: readonly TimelineDependency[];
      durationDays: number;
      endDay: number;
      id: string;
      startDay: number;
    }>
  >
): Readonly<{
  criticalIds: ReadonlySet<string>;
  cycles: ReadonlyArray<readonly string[]>;
  cyclicIds: ReadonlySet<string>;
  topoOrder: readonly string[];
  violations: readonly TimelineDependencyViolation[];
}> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const item of items) {
    outgoing.set(item.id, []);
    incoming.set(item.id, []);
  }

  let edgeCount = 0;
  let baseDay = Number.POSITIVE_INFINITY;
  const violations: TimelineDependencyViolation[] = [];
  const taskDeps = new Map<
    string,
    Array<{ id: string; lag: number; type: TimelineDependencyType }>
  >();

  for (const item of items) {
    if (item.startDay < baseDay) baseDay = item.startDay;
    const deps: Array<{
      id: string;
      lag: number;
      type: TimelineDependencyType;
    }> = [];
    for (const dep of item.dependencies) {
      if (edgeCount >= MAX_TIMELINE_EDGES) break;
      const pred = byId.get(dep.targetId);
      if (!pred) continue;
      edgeCount += 1;
      outgoing.get(pred.id)?.push(item.id);
      incoming.get(item.id)?.push(pred.id);
      // Inclusive calendar-day SF requires succEnd >= predStart + lagDays,
      // which equals exclusive succFinish >= predStart + (lagDays + 1).
      deps.push({
        id: pred.id,
        lag: dep.type === 'SF' ? dep.lagDays + 1 : dep.lagDays,
        type: dep.type,
      });
      const requiredStartDay = computeRequiredStartDay(
        pred.startDay,
        pred.endDay,
        item.durationDays,
        dep.type,
        dep.lagDays
      );
      if (item.startDay < requiredStartDay) {
        violations.push({
          dependencyType: dep.type,
          fromId: pred.id,
          lagDays: dep.lagDays,
          requiredStartDay,
          toId: item.id,
        });
      }
    }
    taskDeps.set(item.id, deps);
  }

  if (!Number.isFinite(baseDay)) baseDay = 0;

  const cpm = computeCriticalPath(
    items.map((item) => ({
      dependencies: taskDeps.get(item.id) ?? [],
      duration: item.durationDays,
      id: item.id,
      minStart: item.startDay - baseDay,
    }))
  );

  const criticalIds = new Set<string>();
  const cyclicIds = new Set<string>();
  for (const task of cpm.tasks) {
    if (task.cycleBlocked) {
      cyclicIds.add(task.id);
    } else if (task.isCritical) {
      criticalIds.add(task.id);
    }
  }

  const cycles = cpm.cycles.map((cycle) =>
    cycle.length > 0 ? [...cycle, cycle[0]] : []
  );

  // Kahn topological order over unblocked acyclic tasks for forward cascade relaxation.
  const inDegree = new Map<string, number>();
  const queue: string[] = [];
  for (const item of items) {
    if (cyclicIds.has(item.id)) continue;
    let deg = 0;
    for (const predId of incoming.get(item.id) ?? []) {
      if (!cyclicIds.has(predId)) deg += 1;
    }
    inDegree.set(item.id, deg);
    if (deg === 0) queue.push(item.id);
  }

  const topoOrder: string[] = [];
  for (const u of queue) {
    topoOrder.push(u);
    for (const v of outgoing.get(u) ?? []) {
      if (cyclicIds.has(v)) continue;
      const nextDeg = (inDegree.get(v) ?? 1) - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }

  return {
    criticalIds,
    cycles,
    cyclicIds,
    topoOrder,
    violations,
  };
}

/**
 * Projects rows onto a dependency-aware Timeline/Gantt model using inclusive
 * calendar days (`durationDays = endDay - startDay + 1`), explicit milestones,
 * DFS cycle detection, 4-type CPM critical path, and outlier span protection.
 */
function projectTimelineViewWithAnalysis(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesTimelineConfig
): Readonly<{
  analysis: ReturnType<typeof buildTimelineGraphAnalysis>;
  projection: TimelineProjection;
}> {
  const diagnostics: string[] = [];
  const zoom: TimelineZoomScale = config?.zoom ?? 'week';
  const startField =
    config?.startField ?? firstPresentField(rows, TIMELINE_START_CANDIDATES);
  const endField =
    config?.endField ?? firstPresentField(rows, TIMELINE_END_CANDIDATES);
  const dependencyField =
    config?.dependencyField ?? firstPresentField(rows, TIMELINE_DEP_CANDIDATES);
  const colorField =
    config?.colorField ?? firstPresentField(rows, TIMELINE_COLOR_CANDIDATES);
  const milestoneField =
    config?.milestoneField ??
    firstPresentField(rows, TIMELINE_MILESTONE_CANDIDATES);

  const boundedRows =
    rows.length > MAX_TIMELINE_ROWS ? rows.slice(0, MAX_TIMELINE_ROWS) : rows;
  if (rows.length > MAX_TIMELINE_ROWS) {
    diagnostics.push(`Timeline capped at ${MAX_TIMELINE_ROWS} rows`);
  }

  const rawItems: Array<{
    colorKey: string | null;
    dependencies: readonly TimelineDependency[];
    durationDays: number;
    endDate: string;
    endDay: number;
    id: string;
    isMilestone: boolean;
    label: string;
    row: BasesEvaluatedRow;
    startDate: string;
    startDay: number;
  }> = [];
  const unscheduled: BasesEvaluatedRow[] = [];

  for (const row of boundedRows) {
    const rawStart = readProjectedRowField(row, startField);
    const rawEnd = readProjectedRowField(row, endField);
    const parsedStart = parseIsoDate(formatFormulaScalar(rawStart));
    const parsedEnd = parseIsoDate(formatFormulaScalar(rawEnd));

    const startDay = parsedStart ?? parsedEnd;
    if (startDay === null) {
      unscheduled.push(row);
      continue;
    }
    let endDay = parsedEnd ?? startDay;
    const explicitMilestone =
      milestoneField !== undefined &&
      toBoolean(readProjectedRowField(row, milestoneField));
    const isMilestone = explicitMilestone || parsedEnd === null;

    if (endDay < startDay) {
      diagnostics.push(
        `Row "${row.id}" has end date before start date; clamped to start date`
      );
      endDay = startDay;
    }

    const colorRaw = readProjectedRowField(row, colorField);
    const colorText = formatFormulaScalar(colorRaw);
    const deps = parseDependenciesField(
      readProjectedRowField(row, dependencyField)
    );

    rawItems.push({
      colorKey: colorText || null,
      dependencies: deps,
      durationDays: endDay - startDay + 1,
      endDate: formatIsoDate(endDay),
      endDay,
      id: row.id,
      isMilestone,
      label: resolveRowLabel(row),
      row,
      startDate: formatIsoDate(startDay),
      startDay,
    });
  }

  // Isolate extreme outlier dates rather than blanking the entire view.
  const scheduled: typeof rawItems = [];
  if (rawItems.length > 0) {
    const sortedStarts = rawItems.map((i) => i.startDay).sort((a, b) => a - b);
    const medianStart = sortedStarts[Math.floor(sortedStarts.length / 2)];
    const halfSpan = Math.floor(MAX_TIMELINE_SPAN_DAYS / 2);
    for (const item of rawItems) {
      if (
        item.endDay - item.startDay > MAX_TIMELINE_SPAN_DAYS ||
        Math.abs(item.startDay - medianStart) > halfSpan
      ) {
        diagnostics.push(
          `Row "${item.id}" falls outside the ${MAX_TIMELINE_SPAN_DAYS}-day timeline window and was moved to unscheduled`
        );
        unscheduled.push(item.row);
      } else {
        scheduled.push(item);
      }
    }
  }

  const analysis = buildTimelineGraphAnalysis(scheduled);
  let minDay: number | null = null;
  let maxDay: number | null = null;
  const items: TimelineItem[] = scheduled.map((item) => {
    if (minDay === null || item.startDay < minDay) minDay = item.startDay;
    if (maxDay === null || item.endDay > maxDay) maxDay = item.endDay;
    return {
      ...item,
      isCritical: analysis.criticalIds.has(item.id),
    };
  });

  const todayDay = config?.today ? parseIsoDate(config.today) : null;

  return {
    analysis,
    projection: {
      criticalRowIds: [...analysis.criticalIds],
      cycles: analysis.cycles,
      diagnostics,
      items,
      maxDay,
      minDay,
      todayDay,
      unscheduled,
      violations: analysis.violations,
      zoom,
    },
  };
}

/**
 * Project evaluated Bases rows into a scheduled timeline view with date bounds,
 * dependency edges, violations, and unscheduled items.
 */
export function projectTimelineView(
  rows: readonly BasesEvaluatedRow[],
  config?: BasesTimelineConfig
): TimelineProjection {
  return projectTimelineViewWithAnalysis(rows, config).projection;
}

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
  const { analysis, projection } = projectTimelineViewWithAnalysis(
    rows,
    config
  );
  const byId = new Map(projection.items.map((item) => [item.id, item]));
  const target = byId.get(movedRowId);
  if (
    !target ||
    !Number.isFinite(deltaDays) ||
    Math.trunc(deltaDays) === 0 ||
    analysis.cyclicIds.has(movedRowId)
  ) {
    return {
      cycleDetected: analysis.cycles.length > 0,
      cycles: analysis.cycles,
      ok: !!target && !analysis.cyclicIds.has(movedRowId),
      shifts: {},
    };
  }

  const delta = Math.max(
    -MAX_TIMELINE_SPAN_DAYS,
    Math.min(MAX_TIMELINE_SPAN_DAYS, Math.trunc(deltaDays))
  );
  const newStart = new Map<string, number>();
  const newEnd = new Map<string, number>();
  for (const item of projection.items) {
    newStart.set(item.id, item.startDay);
    newEnd.set(item.id, item.endDay);
  }

  const movedStart = target.startDay + delta;
  const movedEnd = target.endDay + delta;
  newStart.set(movedRowId, movedStart);
  newEnd.set(movedRowId, movedEnd);

  const shifts: Record<string, TimelineCascadeShift> = {
    [movedRowId]: {
      endDate: formatIsoDate(movedEnd),
      startDate: formatIsoDate(movedStart),
    },
  };

  if (delta > 0) {
    // Share the same MAX_TIMELINE_EDGES cap and relax only successors reachable from shifted tasks.
    const incomingMap = new Map<string, TimelineDependency[]>();
    let edgeCount = 0;
    for (const item of projection.items) {
      const list: TimelineDependency[] = [];
      for (const dep of item.dependencies) {
        if (edgeCount >= MAX_TIMELINE_EDGES) break;
        if (!byId.has(dep.targetId)) continue;
        edgeCount += 1;
        list.push(dep);
      }
      incomingMap.set(item.id, list);
    }
    const shiftedIds = new Set<string>([movedRowId]);
    const movedIdx = analysis.topoOrder.indexOf(movedRowId);
    if (movedIdx !== -1) {
      for (let i = movedIdx + 1; i < analysis.topoOrder.length; i += 1) {
        const id = analysis.topoOrder[i];
        const item = byId.get(id);
        if (!item) continue;
        let requiredStart = item.startDay;
        let touchesShifted = false;
        for (const dep of incomingMap.get(id) ?? []) {
          if (analysis.cyclicIds.has(dep.targetId)) continue;
          if (!shiftedIds.has(dep.targetId)) continue;
          touchesShifted = true;
          const pStart = newStart.get(dep.targetId);
          const pEnd = newEnd.get(dep.targetId);
          if (pStart === undefined || pEnd === undefined) continue;
          const req = computeRequiredStartDay(
            pStart,
            pEnd,
            item.durationDays,
            dep.type,
            dep.lagDays
          );
          if (req > requiredStart) requiredStart = req;
        }
        if (touchesShifted && requiredStart > item.startDay) {
          const shiftedEnd = requiredStart + item.durationDays - 1;
          newStart.set(id, requiredStart);
          newEnd.set(id, shiftedEnd);
          shiftedIds.add(id);
          shifts[id] = {
            endDate: formatIsoDate(shiftedEnd),
            startDate: formatIsoDate(requiredStart),
          };
        }
      }
    }
  }

  return {
    cycleDetected: analysis.cycles.length > 0,
    cycles: analysis.cycles,
    ok: true,
    shifts,
  };
}
