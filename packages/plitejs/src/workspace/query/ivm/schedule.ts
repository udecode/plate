import { computeCriticalPath } from '../../../calc/schedule';
import type {
  CriticalPathResult,
  ScheduleDependency,
  ScheduleDependencyType,
  ScheduledTask,
  ScheduleTaskInput,
} from '../../../calc/types';
import { compareCodePoints } from '../../shape-filter';
import type { IntervalQueryMode } from '../types';
import { OrderedMultiset } from './btree';
import { intervalOverlapsRange } from './interval-tree';
import { type FieldLookupResult, jsonDeepEqual } from './values';
import type { ZSetDelta } from './zset';

const VALID_DEP_TYPES = new Set<ScheduleDependencyType>([
  'FF',
  'FS',
  'SF',
  'SS',
]);

export type ScheduleIntervalFilter = Readonly<{
  endField: 'earlyFinish' | 'earlyStart' | 'lateFinish' | 'lateStart';
  mode: IntervalQueryMode;
  rangeEnd: number;
  rangeStart: number;
  startField: 'earlyFinish' | 'earlyStart' | 'lateFinish' | 'lateStart';
}>;

export type IvmScheduleOptions<TRow> = Readonly<{
  epsilon?: number;
  extractTask: (row: TRow, rowKey: string) => ScheduleTaskInput | null;
  intervalFilter?: ScheduleIntervalFilter;
  projectDeadline?: number;
}>;

type IvmScheduleStepResult = Readonly<{
  changed: boolean;
  data: CriticalPathResult;
  totalCount: number;
}>;

export type IvmScheduleOperator<TRow> = Readonly<{
  reset: () => IvmScheduleStepResult;
  snapshot: () => IvmScheduleStepResult;
  step: (delta: ZSetDelta<TRow>) => IvmScheduleStepResult;
}>;

interface ComponentState {
  id: number;
  maxEF: number;
  result: CriticalPathResult;
  taskIds: Set<string>;
}

const EMPTY_SCHEDULE: CriticalPathResult = Object.freeze({
  cycles: Object.freeze([]),
  projectFinish: 0,
  tasks: Object.freeze([]),
});

/** Helper parsing a row's raw dependencies field (`string[]` or `ScheduleDependency[]`). */
export const parseScheduleDependenciesField = (
  lookup: FieldLookupResult
): readonly ScheduleDependency[] | undefined => {
  if (!lookup.present || !Array.isArray(lookup.value)) return undefined;
  const out: ScheduleDependency[] = [];

  for (const item of lookup.value) {
    if (typeof item === 'string') {
      if (item.length > 0) {
        out.push({ id: item, lag: 0, type: 'FS' });
      }
      continue;
    }
    if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;

      if (typeof rec.id !== 'string' || rec.id.length === 0) continue;
      let depType: ScheduleDependencyType = 'FS';

      if (rec.type !== undefined) {
        if (
          typeof rec.type !== 'string' ||
          !VALID_DEP_TYPES.has(rec.type as ScheduleDependencyType)
        ) {
          continue;
        }
        depType = rec.type as ScheduleDependencyType;
      }
      let lag = 0;

      if (rec.lag !== undefined) {
        const { lag: depLag } = rec;

        if (typeof depLag !== 'number' || !Number.isFinite(depLag)) continue;
        lag = depLag;
      }
      out.push({ id: rec.id, lag, type: depType });
    }
  }

  return out;
};

const extractTaskDepIds = (task: ScheduleTaskInput): readonly string[] => {
  if (task.dependencies === undefined || task.dependencies.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];

  for (const dep of task.dependencies) {
    const id = typeof dep === 'string' ? dep : dep.id;

    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }

  return ids;
};

const addDirectedRef = (
  map: Map<string, Set<string>>,
  from: string,
  to: string
): void => {
  let set = map.get(from);

  if (set === undefined) {
    set = new Set();
    map.set(from, set);
  }
  set.add(to);
};

const removeDirectedRef = (
  map: Map<string, Set<string>>,
  from: string,
  to: string
): void => {
  const set = map.get(from);

  if (set === undefined) return;
  set.delete(to);
  if (set.size === 0) {
    map.delete(from);
  }
};

const matchesScheduledInterval = (
  task: ScheduledTask,
  filter: ScheduleIntervalFilter
): boolean => {
  const start = task[filter.startField];
  const end = task[filter.endField];

  if (start === null || end === null || end < start) return false;

  return intervalOverlapsRange(
    { high: end, kind: 'number', low: start },
    filter.rangeStart,
    filter.rangeEnd,
    filter.mode
  );
};

/**
 * Stateful incremental Gantt CPM operator backed by `computeCriticalPath`:
 * - Maintains connected components and an `OrderedMultiset` of per-component `maxEF`.
 * - Recomputes ONLY dirty components in `O(V_dirty + E_dirty)` when global `targetFinish` is unchanged.
 * - Recomputes all components' backward passes when global `targetFinish` shifts so floats remain globally exact.
 * - Applies optional `intervalFilter` AFTER CPM so out-of-window predecessors are never dropped prematurely.
 */
export const createIvmSchedule = <TRow>(
  options: IvmScheduleOptions<TRow>
): IvmScheduleOperator<TRow> => {
  const { epsilon, extractTask, intervalFilter, projectDeadline } = options;

  // Handle possible duplicate task IDs across rows deterministically (first sorted rowKey wins).
  const rowKeyToTaskId = new Map<string, string>();
  const rowsByTaskId = new Map<string, Map<string, ScheduleTaskInput>>();

  const activeTasks = new Map<string, ScheduleTaskInput>();
  const predsByTask = new Map<string, Set<string>>();
  const succsByTask = new Map<string, Set<string>>();

  const compIdByTask = new Map<string, number>();
  const components = new Map<number, ComponentState>();
  const componentMaxEFs = new OrderedMultiset<number>(
    (a, b) => (a < b ? -1 : a > b ? 1 : 0),
    (n) => String(n === 0 ? 0 : n)
  );
  let nextCompId = 1;
  let lastTargetFinish = projectDeadline ?? 0;
  let published: CriticalPathResult = EMPTY_SCHEDULE;

  const unlinkTaskEdges = (taskId: string): void => {
    const oldPreds = predsByTask.get(taskId);

    if (oldPreds !== undefined) {
      for (const predId of oldPreds) {
        removeDirectedRef(succsByTask, predId, taskId);
      }
      predsByTask.delete(taskId);
    }
  };

  const linkTaskEdges = (taskId: string, task: ScheduleTaskInput): void => {
    const depIds = extractTaskDepIds(task);

    if (depIds.length === 0) return;
    const set = new Set<string>();

    for (const predId of depIds) {
      set.add(predId);
      addDirectedRef(succsByTask, predId, taskId);
    }
    predsByTask.set(taskId, set);
  };

  const collectNeighbors = (taskId: string, out: Set<string>): void => {
    const preds = predsByTask.get(taskId);

    if (preds !== undefined) {
      for (const p of preds) {
        if (activeTasks.has(p)) out.add(p);
      }
    }
    const succs = succsByTask.get(taskId);

    if (succs !== undefined) {
      for (const s of succs) {
        if (activeTasks.has(s)) out.add(s);
      }
    }
  };

  const resolveWinnerForTaskId = (
    taskId: string
  ): ScheduleTaskInput | undefined => {
    const map = rowsByTaskId.get(taskId);

    if (map === undefined || map.size === 0) return undefined;
    let bestRowKey: string | null = null;

    for (const rk of map.keys()) {
      if (bestRowKey === null || compareCodePoints(rk, bestRowKey) < 0) {
        bestRowKey = rk;
      }
    }

    return bestRowKey !== null ? map.get(bestRowKey) : undefined;
  };

  const recomputeComponentTasks = (
    taskIds: ReadonlySet<string>,
    deadline: number | undefined
  ): CriticalPathResult => {
    const orderedIds = [...taskIds].sort(compareCodePoints);
    const inputs: ScheduleTaskInput[] = [];

    for (const id of orderedIds) {
      const task = activeTasks.get(id);

      if (task !== undefined) inputs.push(task);
    }

    return computeCriticalPath(inputs, {
      ...(epsilon !== undefined ? { epsilon } : {}),
      ...(deadline !== undefined ? { projectDeadline: deadline } : {}),
    });
  };

  const materializeOutput = (
    globalProjectFinish: number
  ): CriticalPathResult => {
    const allTasks: ScheduledTask[] = [];
    const allCycles: Array<readonly string[]> = [];

    for (const comp of components.values()) {
      for (const task of comp.result.tasks) {
        if (
          intervalFilter === undefined ||
          matchesScheduledInterval(task, intervalFilter)
        ) {
          allTasks.push(task);
        }
      }
      for (const cycle of comp.result.cycles) {
        allCycles.push(cycle);
      }
    }

    allTasks.sort((a, b) => compareCodePoints(a.id, b.id));
    allCycles.sort((a, b) => compareCodePoints(a[0] ?? '', b[0] ?? ''));

    return Object.freeze({
      cycles: Object.freeze(allCycles),
      projectFinish: globalProjectFinish === 0 ? 0 : globalProjectFinish,
      tasks: Object.freeze(allTasks),
    });
  };

  return {
    reset: () => {
      const hadData = published !== EMPTY_SCHEDULE;

      rowKeyToTaskId.clear();
      rowsByTaskId.clear();
      activeTasks.clear();
      predsByTask.clear();
      succsByTask.clear();
      compIdByTask.clear();
      components.clear();
      componentMaxEFs.clear();
      lastTargetFinish = projectDeadline ?? 0;
      published = EMPTY_SCHEDULE;

      return {
        changed: hadData,
        data: published,
        totalCount: 0,
      };
    },

    snapshot: () => ({
      changed: false,
      data: published,
      totalCount: published.tasks.length,
    }),

    step: (delta) => {
      if (delta.length === 0) {
        return {
          changed: false,
          data: published,
          totalCount: published.tasks.length,
        };
      }

      const touchedTaskIds = new Set<string>();
      const affectedForComponents = new Set<string>();

      // Apply retractions first.
      for (const change of delta) {
        if (change.weight >= 0) continue;
        const oldTaskId = rowKeyToTaskId.get(change.key);

        if (oldTaskId === undefined) continue;
        rowKeyToTaskId.delete(change.key);
        const byRow = rowsByTaskId.get(oldTaskId);

        if (byRow !== undefined) {
          byRow.delete(change.key);
          if (byRow.size === 0) {
            rowsByTaskId.delete(oldTaskId);
          }
        }
        touchedTaskIds.add(oldTaskId);
      }

      // Apply insertions.
      for (const change of delta) {
        if (change.weight <= 0) continue;
        const oldTaskId = rowKeyToTaskId.get(change.key);

        if (oldTaskId !== undefined) {
          rowKeyToTaskId.delete(change.key);
          const oldMap = rowsByTaskId.get(oldTaskId);

          if (oldMap !== undefined) {
            oldMap.delete(change.key);
            if (oldMap.size === 0) rowsByTaskId.delete(oldTaskId);
          }
          touchedTaskIds.add(oldTaskId);
        }

        const extracted = extractTask(change.row, change.key);

        if (extracted === null) continue;
        rowKeyToTaskId.set(change.key, extracted.id);
        let byRow = rowsByTaskId.get(extracted.id);

        if (byRow === undefined) {
          byRow = new Map();
          rowsByTaskId.set(extracted.id, byRow);
        }
        byRow.set(change.key, extracted);
        touchedTaskIds.add(extracted.id);
      }

      if (touchedTaskIds.size === 0) {
        return {
          changed: false,
          data: published,
          totalCount: published.tasks.length,
        };
      }

      // Update active task map & graph edges, recording old & new incident neighbors.
      for (const taskId of touchedTaskIds) {
        affectedForComponents.add(taskId);
        collectNeighbors(taskId, affectedForComponents);

        const nextWinner = resolveWinnerForTaskId(taskId);
        const prevWinner = activeTasks.get(taskId);

        if (prevWinner !== undefined) {
          unlinkTaskEdges(taskId);
        }

        if (nextWinner === undefined) {
          activeTasks.delete(taskId);
        } else {
          activeTasks.set(taskId, nextWinner);
          linkTaskEdges(taskId, nextWinner);
          collectNeighbors(taskId, affectedForComponents);
        }
      }

      // Gather all existing components touched by any affected task.
      const dirtyCompIds = new Set<number>();

      for (const taskId of affectedForComponents) {
        const cid = compIdByTask.get(taskId);

        if (cid !== undefined) {
          dirtyCompIds.add(cid);
        }
      }

      const dirtyTaskPool = new Set<string>();

      for (const cid of dirtyCompIds) {
        const comp = components.get(cid);

        if (comp === undefined) continue;
        components.delete(cid);
        componentMaxEFs.add(comp.maxEF, -1);
        for (const tid of comp.taskIds) {
          compIdByTask.delete(tid);
          if (activeTasks.has(tid)) {
            dirtyTaskPool.add(tid);
          }
        }
      }
      for (const taskId of affectedForComponents) {
        if (activeTasks.has(taskId)) {
          const existingCid = compIdByTask.get(taskId);

          if (existingCid === undefined) {
            dirtyTaskPool.add(taskId);
          }
        } else {
          compIdByTask.delete(taskId);
        }
      }

      // Partition `dirtyTaskPool` into connected components via iterative BFS.
      const visited = new Set<string>();
      const newlyCreatedCompIds: number[] = [];

      for (const startId of dirtyTaskPool) {
        if (visited.has(startId)) continue;
        const compTasks = new Set<string>();
        const queue: string[] = [startId];

        visited.add(startId);
        while (queue.length > 0) {
          const cur = queue.pop();

          if (cur === undefined) break;

          compTasks.add(cur);
          const neighbors = new Set<string>();

          collectNeighbors(cur, neighbors);
          for (const nb of neighbors) {
            if (visited.has(nb)) continue;
            // If neighbor belonged to an untouched component (newly bridged), pull it in!
            const otherCid = compIdByTask.get(nb);

            if (otherCid !== undefined) {
              const otherComp = components.get(otherCid);

              if (otherComp !== undefined) {
                components.delete(otherCid);
                componentMaxEFs.add(otherComp.maxEF, -1);
                for (const otid of otherComp.taskIds) {
                  compIdByTask.delete(otid);
                  if (activeTasks.has(otid)) {
                    dirtyTaskPool.add(otid);
                  }
                }
              }
            }
            if (activeTasks.has(nb)) {
              visited.add(nb);
              queue.push(nb);
            }
          }
        }

        const cid = nextCompId;

        nextCompId += 1;
        const res = recomputeComponentTasks(compTasks, projectDeadline);
        const maxEF = res.projectFinish;

        componentMaxEFs.add(maxEF, 1);
        components.set(cid, {
          id: cid,
          maxEF,
          result: res,
          taskIds: compTasks,
        });
        for (const tid of compTasks) {
          compIdByTask.set(tid, cid);
        }
        newlyCreatedCompIds.push(cid);
      }

      const globalProjectFinish = Math.max(0, componentMaxEFs.max() ?? 0);
      const nextTargetFinish = projectDeadline ?? globalProjectFinish;

      if (nextTargetFinish !== lastTargetFinish) {
        // Global targetFinish shifted: refresh every component's backward pass.
        for (const comp of components.values()) {
          comp.result = recomputeComponentTasks(comp.taskIds, nextTargetFinish);
        }
        lastTargetFinish = nextTargetFinish;
      } else if (projectDeadline === undefined) {
        // Only recompute newly created dirty components whose local maxEF differed from global targetFinish.
        for (const cid of newlyCreatedCompIds) {
          const comp = components.get(cid);

          if (comp !== undefined && comp.maxEF !== nextTargetFinish) {
            comp.result = recomputeComponentTasks(
              comp.taskIds,
              nextTargetFinish
            );
          }
        }
      }

      const next = materializeOutput(globalProjectFinish);

      if (jsonDeepEqual(published, next)) {
        return {
          changed: false,
          data: published,
          totalCount: published.tasks.length,
        };
      }

      published = next;

      return {
        changed: true,
        data: published,
        totalCount: published.tasks.length,
      };
    },
  };
};
