import { analyzeCalcDependencies } from './tarjan';
import type {
  CriticalPathOptions,
  CriticalPathResult,
  ScheduleDependencyType,
  ScheduledTask,
  ScheduleTaskInput,
} from './types';

const DEFAULT_EPSILON = 1e-9;

const VALID_DEPENDENCY_TYPES = new Set<ScheduleDependencyType>([
  'FF',
  'FS',
  'SF',
  'SS',
]);

const normalizeZero = (value: number): number => (value === 0 ? 0 : value);

interface NormalizedEdge {
  from: string;
  to: string;
  weight: number;
}

/**
 * Computes a Critical Path Method (CPM) schedule over tasks with `FS`/`SS`/`FF`/`SF`
 * dependencies, signed lags/leads, `minStart`/`maxFinish` constraints, and optional
 * `projectDeadline`. Reuses iterative Tarjan SCC (`analyzeCalcDependencies`) so
 * 50,000+ deep chains never overflow the JS call stack.
 */
export const computeCriticalPath = (
  tasks: readonly ScheduleTaskInput[],
  options: CriticalPathOptions = {}
): CriticalPathResult => {
  if (!Array.isArray(tasks)) {
    throw new RangeError('computeCriticalPath requires a tasks array.');
  }

  const epsilon = options.epsilon ?? DEFAULT_EPSILON;

  if (typeof epsilon !== 'number' || !Number.isFinite(epsilon) || epsilon < 0) {
    throw new RangeError(
      `Invalid CriticalPathOptions.epsilon "${String(options.epsilon)}".`
    );
  }
  if (
    options.projectDeadline !== undefined &&
    (typeof options.projectDeadline !== 'number' ||
      !Number.isFinite(options.projectDeadline))
  ) {
    throw new RangeError(
      `Invalid CriticalPathOptions.projectDeadline "${String(options.projectDeadline)}".`
    );
  }

  const taskById = new Map<string, ScheduleTaskInput>();
  const taskIds: string[] = [];

  for (const task of tasks) {
    if (typeof task !== 'object' || task === null) {
      throw new RangeError('ScheduleTaskInput must be an object.');
    }
    if (typeof task.id !== 'string' || task.id.length === 0) {
      throw new RangeError(
        `ScheduleTaskInput.id must be a non-empty string, got "${String(task.id)}".`
      );
    }
    if (taskById.has(task.id)) {
      throw new RangeError(`Duplicate schedule task id "${task.id}".`);
    }
    if (
      typeof task.duration !== 'number' ||
      !Number.isFinite(task.duration) ||
      task.duration < 0
    ) {
      throw new RangeError(
        `Task "${task.id}" duration must be a finite non-negative number.`
      );
    }
    if (
      task.minStart !== undefined &&
      (typeof task.minStart !== 'number' || !Number.isFinite(task.minStart))
    ) {
      throw new RangeError(
        `Task "${task.id}" minStart must be a finite number.`
      );
    }
    if (
      task.maxFinish !== undefined &&
      (typeof task.maxFinish !== 'number' || !Number.isFinite(task.maxFinish))
    ) {
      throw new RangeError(
        `Task "${task.id}" maxFinish must be a finite number.`
      );
    }
    if (task.dependencies !== undefined && !Array.isArray(task.dependencies)) {
      throw new RangeError(
        `Task "${task.id}" dependencies must be an array when provided.`
      );
    }

    taskById.set(task.id, task);
    taskIds.push(task.id);
  }

  const depsByNode = new Map<string, Set<string>>();
  const inEdges = new Map<string, NormalizedEdge[]>();
  const outEdges = new Map<string, NormalizedEdge[]>();

  for (const id of taskIds) {
    depsByNode.set(id, new Set());
    inEdges.set(id, []);
    outEdges.set(id, []);
  }

  for (const task of tasks) {
    const rawDeps = task.dependencies;

    if (rawDeps === undefined || rawDeps.length === 0) continue;

    const depSet = depsByNode.get(task.id);
    const taskIn = inEdges.get(task.id);

    if (depSet === undefined || taskIn === undefined) continue;

    for (const rawDep of rawDeps) {
      let predId: string;
      let depType: ScheduleDependencyType = 'FS';
      let lag = 0;

      if (typeof rawDep === 'string') {
        if (rawDep.length === 0) {
          throw new RangeError(
            `Task "${task.id}" dependency id must be a non-empty string.`
          );
        }
        predId = rawDep;
      } else if (typeof rawDep === 'object' && rawDep !== null) {
        if (typeof rawDep.id !== 'string' || rawDep.id.length === 0) {
          throw new RangeError(
            `Task "${task.id}" dependency id must be a non-empty string.`
          );
        }
        predId = rawDep.id;
        if (rawDep.type !== undefined) {
          if (!VALID_DEPENDENCY_TYPES.has(rawDep.type)) {
            throw new RangeError(
              `Task "${task.id}" invalid dependency type "${String(rawDep.type)}".`
            );
          }
          depType = rawDep.type;
        }
        if (rawDep.lag !== undefined) {
          const { lag: depLag } = rawDep;

          if (typeof depLag !== 'number' || !Number.isFinite(depLag)) {
            throw new RangeError(
              `Task "${task.id}" dependency lag must be a finite number.`
            );
          }
          lag = depLag;
        }
      } else {
        throw new RangeError(
          `Task "${task.id}" dependency must be a string or ScheduleDependency object.`
        );
      }

      // Filter unknown predecessors before Tarjan SCC so phantom nodes never appear.
      const predTask = taskById.get(predId);

      if (predTask === undefined) continue;

      depSet.add(predId);

      const srcFinish = depType === 'FS' || depType === 'FF';
      const dstFinish = depType === 'FF' || depType === 'SF';
      const weight =
        lag +
        (srcFinish ? predTask.duration : 0) -
        (dstFinish ? task.duration : 0);

      const edge: NormalizedEdge = {
        from: predId,
        to: task.id,
        weight,
      };

      taskIn.push(edge);
      outEdges.get(predId)?.push(edge);
    }
  }

  const analysis = analyzeCalcDependencies(taskIds, depsByNode);
  const esMap = new Map<string, number>();
  const efMap = new Map<string, number>();
  let projectFinish = 0;

  // Forward pass in topological order.
  for (const id of analysis.topoOrder) {
    const task = taskById.get(id);

    if (task === undefined) continue;
    let es = task.minStart ?? 0;

    for (const edge of inEdges.get(id) ?? []) {
      const predEs = esMap.get(edge.from);

      if (predEs !== undefined) {
        const candidate = predEs + edge.weight;

        if (candidate > es) {
          es = candidate;
        }
      }
    }

    const ef = es + task.duration;

    esMap.set(id, es);
    efMap.set(id, ef);
    if (ef > projectFinish) {
      projectFinish = ef;
    }
  }

  const targetFinish = options.projectDeadline ?? projectFinish;
  const lsMap = new Map<string, number>();
  const lfMap = new Map<string, number>();

  // Backward pass in reverse topological order, seeding LF <= min(targetFinish, maxFinish) on EVERY non-blocked task.
  for (let i = analysis.topoOrder.length - 1; i >= 0; i -= 1) {
    const id = analysis.topoOrder[i];
    const task = taskById.get(id);

    if (task === undefined) continue;
    const upperFinish = Math.min(
      targetFinish,
      task.maxFinish ?? Number.POSITIVE_INFINITY
    );
    let ls = upperFinish - task.duration;

    for (const edge of outEdges.get(id) ?? []) {
      if (analysis.cycleBlocked.has(edge.to)) continue;
      const succLs = lsMap.get(edge.to);

      if (succLs !== undefined) {
        const candidate = succLs - edge.weight;

        if (candidate < ls) {
          ls = candidate;
        }
      }
    }

    lsMap.set(id, ls);
    lfMap.set(id, ls + task.duration);
  }

  const scheduled: ScheduledTask[] = [];

  for (const task of tasks) {
    const { duration, id } = task;
    const inCycle = analysis.cycleNodes.has(id);
    const cycleBlocked = analysis.cycleBlocked.has(id);

    if (cycleBlocked) {
      scheduled.push(
        Object.freeze({
          cycleBlocked: true,
          duration: normalizeZero(duration),
          earlyFinish: null,
          earlyStart: null,
          freeFloat: null,
          id,
          inCycle,
          isCritical: false,
          lateFinish: null,
          lateStart: null,
          totalFloat: null,
        })
      );
      continue;
    }

    const es = esMap.get(id) ?? 0;
    const ef = efMap.get(id) ?? duration;
    const ls = lsMap.get(id) ?? es;
    const lf = lfMap.get(id) ?? ef;
    const totalFloat = ls - es;
    const upperFinish = Math.min(
      targetFinish,
      task.maxFinish ?? Number.POSITIVE_INFINITY
    );
    let freeFloat = upperFinish - ef;

    for (const edge of outEdges.get(id) ?? []) {
      if (analysis.cycleBlocked.has(edge.to)) continue;
      const succEs = esMap.get(edge.to);

      if (succEs !== undefined) {
        const edgeSlack = succEs - es - edge.weight;

        if (edgeSlack < freeFloat) {
          freeFloat = edgeSlack;
        }
      }
    }

    scheduled.push(
      Object.freeze({
        cycleBlocked: false,
        duration: normalizeZero(duration),
        earlyFinish: normalizeZero(ef),
        earlyStart: normalizeZero(es),
        freeFloat: normalizeZero(freeFloat),
        id,
        inCycle: false,
        isCritical: totalFloat <= epsilon,
        lateFinish: normalizeZero(lf),
        lateStart: normalizeZero(ls),
        totalFloat: normalizeZero(totalFloat),
      })
    );
  }

  return Object.freeze({
    cycles: analysis.cycles,
    projectFinish: normalizeZero(projectFinish),
    tasks: Object.freeze(scheduled),
  });
};
