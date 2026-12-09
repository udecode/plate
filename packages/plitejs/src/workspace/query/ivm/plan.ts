import type { ScheduleTaskInput } from '../../../calc/types';
import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../../core/sensitivity';
import type { EditorJsonValue } from '../../../interfaces/json';
import { compareCodePoints, evaluateShapeFilter } from '../../shape-filter';
import type { DocSummary } from '../../types';
import type {
  JoinedQueryRow,
  LiveQuerySourceSpec,
  ProjectedQueryRow,
  QueryRecordRow,
  QuerySortSpec,
  RecordAggregateGroup,
  RecordAggregateMetricSpec,
} from '../types';
import {
  createAggregateGroupComparator,
  createIvmAggregate,
  type IvmAggregateMetricSpec,
  type IvmAggregateOperator,
} from './aggregate';
import type { IvmWorkCounter } from './btree';
import {
  createIvmGroupedTopK,
  type IvmGroupedTopKOperator,
} from './grouped-topk';
import { matchesIntervalRange } from './interval-tree';
import {
  createIvmFilter,
  createIvmHashJoin,
  createIvmSortTopK,
  type IvmHashJoinOperator,
  type IvmOperator,
  type IvmSortTopKOperator,
} from './operators';
import { createIvmPivot, type IvmPivotOperator } from './pivot';
import {
  encodeSourceKey,
  type LiveSourceKey,
  type NormalizedLiveQueryPlan,
  normalizeSourceKeyRef,
  SCHEDULE_INTERVAL_FIELDS,
} from './plan-normalize';
import {
  createIvmSchedule,
  type IvmScheduleOperator,
  parseScheduleDependenciesField,
  type ScheduleIntervalFilter,
} from './schedule';
import {
  createSortComparator,
  encodeCompoundKey,
  evaluatePathFilter,
  evaluateRecordFilter,
  type FieldLookupResult,
  type FieldReader,
  jsonDeepEqual,
  readDocSummaryField,
  readRecordRowField,
} from './values';
import type { ZSetDelta } from './zset';

// --- Compiled Live Query Execution Pipeline ---

type SourceRow = DocSummary | QueryRecordRow;

const readSourceRowField = (
  sourceKind: 'docs' | 'records',
  row: SourceRow,
  field: string
): FieldLookupResult =>
  sourceKind === 'docs'
    ? readDocSummaryField(row as DocSummary, field)
    : readRecordRowField(row as QueryRecordRow, field);

const rowMatchesClearances = (
  row: SourceRow,
  clearances: readonly SensitivityLabel[],
  lattice: SensitivityLattice
): boolean => {
  if (clearances.length === 0) return true;
  const label = row.sensitivity;

  if (!label) return true;
  try {
    const norm = lattice.normalize(label);

    return clearances.every((c) => lattice.dominates(c, norm));
  } catch {
    return false;
  }
};

const createSourceFilter = (
  source: LiveQuerySourceSpec,
  clearances: readonly SensitivityLabel[],
  lattice: SensitivityLattice
): IvmOperator<SourceRow, SourceRow> => {
  if (source.kind === 'docs') {
    const { where } = source;

    return createIvmFilter((row) => {
      if (!rowMatchesClearances(row, clearances, lattice)) return false;

      return where === undefined
        ? true
        : evaluateShapeFilter(row as DocSummary, where);
    });
  }

  const { docId, recordSet, where } = source;

  return createIvmFilter((row) => {
    const rec = row as QueryRecordRow;

    if (rec.recordSet !== recordSet) return false;
    if (docId !== undefined && rec.docId !== docId) return false;
    if (!rowMatchesClearances(rec, clearances, lattice)) return false;

    return where === undefined ? true : evaluateRecordFilter(rec, where);
  });
};

const createJoinedFieldReader =
  (
    baseKind: 'docs' | 'records',
    aliasKinds: ReadonlyMap<string, 'docs' | 'records'>
  ): FieldReader<JoinedQueryRow> =>
  (row, field): FieldLookupResult => {
    const dot = field.indexOf('.');

    if (dot <= 0) return { present: false };
    const alias = field.slice(0, dot);
    const subField = field.slice(dot + 1);

    if (alias === 'base') {
      return readSourceRowField(baseKind, row.base, subField);
    }
    const targetKind = aliasKinds.get(alias);

    if (targetKind === undefined) return { present: false };
    const joinedRow = row.joined[alias];

    if (joinedRow === undefined || joinedRow === null) {
      return { present: false };
    }

    return readSourceRowField(targetKind, joinedRow, subField);
  };

type LiveQueryPipelineStepResult = Readonly<{
  changed: boolean;
  data: unknown;
  totalCount: number;
}>;

export type CompiledLiveQueryPipeline = Readonly<{
  plan: NormalizedLiveQueryPlan;
  reset: () => LiveQueryPipelineStepResult;
  snapshot: () => LiveQueryPipelineStepResult;
  step: (
    deltasBySource: ReadonlyMap<LiveSourceKey, ZSetDelta<SourceRow>>
  ) => LiveQueryPipelineStepResult;
}>;

const buildMetricReaders = (
  aggregates: readonly RecordAggregateMetricSpec[],
  readRowField: (row: unknown, field: string) => FieldLookupResult
): ReadonlyArray<IvmAggregateMetricSpec<unknown>> =>
  aggregates.map((metric) => {
    const metricField = metric.field;

    return {
      as: metric.as,
      fn: metric.fn,
      read:
        metricField !== undefined
          ? (row) => {
              const found = readRowField(row, metricField);

              return found.present
                ? { present: true, value: found.value }
                : { present: false };
            }
          : undefined,
    };
  });

/** Compiles a `NormalizedLiveQueryPlan` into an incremental Z-set operator pipeline. */
export const compileLiveQueryPipeline = (
  plan: NormalizedLiveQueryPlan,
  counter?: IvmWorkCounter
): CompiledLiveQueryPipeline => {
  const hasJoins = plan.joins.length > 0;
  const baseSourceKey = encodeSourceKey(normalizeSourceKeyRef(plan.from));
  const { clearances, sensitivityLattice } = plan;
  const baseFilter = createSourceFilter(
    plan.from,
    clearances,
    sensitivityLattice
  );

  const joinOptionalLabels = (
    a: SensitivityLabel | undefined,
    b: SensitivityLabel | undefined
  ): SensitivityLabel | undefined => {
    if (!a && !b) return undefined;
    if (!a) return b;
    if (!b) return a;

    return sensitivityLattice.join(a, b);
  };

  const aliasKinds = new Map<string, 'docs' | 'records'>();

  aliasKinds.set('base', plan.from.kind);
  for (const join of plan.joins) {
    aliasKinds.set(join.as, join.right.kind);
  }

  const joinedReader = createJoinedFieldReader(plan.from.kind, aliasKinds);

  const readRowField = (row: unknown, field: string): FieldLookupResult =>
    hasJoins
      ? joinedReader(row as JoinedQueryRow, field)
      : readSourceRowField(plan.from.kind, row as SourceRow, field);

  const joinStages: Array<{
    joinOp: IvmHashJoinOperator<JoinedQueryRow, SourceRow, JoinedQueryRow>;
    rightFilter: IvmOperator<SourceRow, SourceRow>;
    rightSourceKey: LiveSourceKey;
  }> = [];

  for (const join of plan.joins) {
    const rightSourceKey = encodeSourceKey(normalizeSourceKeyRef(join.right));
    const rightFilter = createSourceFilter(
      join.right,
      clearances,
      sensitivityLattice
    );
    const joinOp = createIvmHashJoin<JoinedQueryRow, SourceRow, JoinedQueryRow>(
      {
        combine: (left, right, outputKey) => {
          const combinedSensitivity = joinOptionalLabels(
            left.sensitivity,
            right?.sensitivity
          );

          return Object.freeze({
            base: left.base,
            joined: Object.freeze({
              ...left.joined,
              [join.as]: right,
            }),
            key: outputKey,
            ...(combinedSensitivity
              ? { sensitivity: combinedSensitivity }
              : {}),
          });
        },
        counter,
        kind: join.kind ?? 'inner',
        leftKey: (leftRow) => {
          const found = joinedReader(leftRow, join.leftField);

          return found.present ? found.value : undefined;
        },
        leftMulti: join.leftMulti ?? false,
        rightKey: (rightRow) => {
          const found = readSourceRowField(
            join.right.kind,
            rightRow,
            join.rightField
          );

          return found.present ? found.value : undefined;
        },
      }
    );

    joinStages.push({ joinOp, rightFilter, rightSourceKey });
  }

  const { where: postWhere } = plan;
  const postWhereFilter =
    postWhere !== undefined
      ? createIvmFilter<unknown>((row) =>
          evaluatePathFilter(row, postWhere, readRowField)
        )
      : null;

  // Interval stage runs BEFORE aggregate/pivot/groupedTopK/sortTopK, and AFTER schedule.
  const preTerminalInterval =
    plan.interval !== undefined && plan.schedule === undefined
      ? plan.interval
      : null;
  const intervalFilter =
    preTerminalInterval !== null
      ? createIvmFilter<unknown>((row) => {
          const startLookup = readRowField(row, preTerminalInterval.startField);
          const endLookup =
            preTerminalInterval.endField !== undefined
              ? readRowField(row, preTerminalInterval.endField)
              : undefined;

          return matchesIntervalRange(
            startLookup,
            endLookup,
            preTerminalInterval.range.start,
            preTerminalInterval.range.end,
            preTerminalInterval.mode
          );
        })
      : null;

  const projectVisibleItems = (
    rawItems: readonly unknown[]
  ): readonly ProjectedQueryRow[] => {
    const projectSpec = plan.project;

    if (projectSpec === undefined) return Object.freeze([]);
    const entries = Object.entries(projectSpec);

    return Object.freeze(
      rawItems.map((row) => {
        const key = hasJoins
          ? (row as JoinedQueryRow).key
          : plan.from.kind === 'docs'
            ? (row as DocSummary).id
            : encodeCompoundKey([
                (row as QueryRecordRow).docId,
                (row as QueryRecordRow).recordSet,
                (row as QueryRecordRow).recordId,
              ]);
        const values: Record<string, EditorJsonValue | null> = {};

        for (const [outKey, fieldPath] of entries) {
          const found = readRowField(row, fieldPath);

          values[outKey] = found.present ? found.value : null;
        }

        const rowSens = (row as Readonly<{ sensitivity?: SensitivityLabel }>)
          .sensitivity;

        return Object.freeze({
          key,
          ...(rowSens ? { sensitivity: rowSens } : {}),
          values: Object.freeze(values),
        });
      })
    );
  };

  const makeRowComparator = (
    orderTerms: ReadonlyArray<Required<QuerySortSpec>>
  ): Readonly<{
    compare: (left: unknown, right: unknown) => number;
    tieDirection: 'asc' | 'desc';
  }> => {
    const tieDirection = orderTerms[0]?.direction ?? 'asc';
    const tieSign = tieDirection === 'desc' ? -1 : 1;
    const baseComparator = createSortComparator(orderTerms, readRowField);

    return {
      compare:
        !hasJoins && plan.from.kind === 'records'
          ? (left, right) => {
              const primary = baseComparator(left, right);

              if (primary !== 0) return primary;
              const lr = left as QueryRecordRow;
              const rr = right as QueryRecordRow;
              const d = compareCodePoints(lr.docId, rr.docId);

              if (d !== 0) return d * tieSign;
              const s = compareCodePoints(lr.recordSet, rr.recordSet);

              if (s !== 0) return s * tieSign;

              return compareCodePoints(lr.recordId, rr.recordId) * tieSign;
            }
          : baseComparator,
      tieDirection,
    };
  };

  const runUpstream = (
    deltasBySource: ReadonlyMap<LiveSourceKey, ZSetDelta<SourceRow>>
  ): ZSetDelta<unknown> => {
    const rawBase = deltasBySource.get(baseSourceKey) ?? [];
    const filteredBase = baseFilter.step(rawBase);

    let stream: ZSetDelta<unknown>;

    if (hasJoins) {
      let joinedStream: ZSetDelta<JoinedQueryRow> = filteredBase.map(
        (change) => ({
          key: change.key,
          row: Object.freeze({
            base: change.row,
            joined: Object.freeze({}),
            key: change.key,
            ...(change.row.sensitivity
              ? { sensitivity: change.row.sensitivity }
              : {}),
          }),
          weight: change.weight,
        })
      );

      for (const stage of joinStages) {
        const rawRight = deltasBySource.get(stage.rightSourceKey) ?? [];
        const filteredRight = stage.rightFilter.step(rawRight);

        joinedStream = stage.joinOp.step(joinedStream, filteredRight);
      }
      stream = joinedStream;
    } else {
      stream = filteredBase;
    }

    if (postWhereFilter !== null) {
      stream = postWhereFilter.step(stream);
    }
    if (intervalFilter !== null) {
      stream = intervalFilter.step(stream);
    }

    return stream;
  };

  const resetUpstream = (): void => {
    baseFilter.reset();
    for (const stage of joinStages) {
      stage.rightFilter.reset();
      stage.joinOp.reset();
    }
    postWhereFilter?.reset();
    intervalFilter?.reset();
  };

  // --- Terminal 1: 2D Pivot ---
  if (plan.pivot !== undefined) {
    const pv = plan.pivot;
    const pivotOp: IvmPivotOperator<unknown> = createIvmPivot<unknown>({
      aggregates: buildMetricReaders(pv.aggregates, readRowField),
      columnLimit: pv.columnLimit,
      columnOffset: pv.columnOffset,
      columnOrderBy: pv.columnOrderBy,
      columns: pv.columns.map((field) => (row) => {
        const found = readRowField(row, field);

        return found.present ? found.value : undefined;
      }),
      columnSubtotals: pv.columnSubtotals,
      counter,
      maxCells: pv.maxCells,
      rowLimit: pv.rowLimit,
      rowOffset: pv.rowOffset,
      rowOrderBy: pv.rowOrderBy,
      rows: pv.rows.map((field) => (row) => {
        const found = readRowField(row, field);

        return found.present ? found.value : undefined;
      }),
      rowSubtotals: pv.rowSubtotals,
    });

    return {
      plan,
      reset: () => {
        resetUpstream();

        return pivotOp.reset();
      },
      snapshot: () => pivotOp.snapshot(),
      step: (deltasBySource) => pivotOp.step(runUpstream(deltasBySource)),
    };
  }

  // --- Terminal 2: Gantt CPM Schedule ---
  if (plan.schedule !== undefined) {
    const sc = plan.schedule;
    let postScheduleInterval: ScheduleIntervalFilter | undefined;

    if (plan.interval !== undefined) {
      const iv = plan.interval;
      const startField = SCHEDULE_INTERVAL_FIELDS.has(
        iv.startField as
          | 'earlyFinish'
          | 'earlyStart'
          | 'lateFinish'
          | 'lateStart'
      )
        ? (iv.startField as
            | 'earlyFinish'
            | 'earlyStart'
            | 'lateFinish'
            | 'lateStart')
        : 'earlyStart';
      const endField =
        iv.endField !== undefined &&
        SCHEDULE_INTERVAL_FIELDS.has(
          iv.endField as
            | 'earlyFinish'
            | 'earlyStart'
            | 'lateFinish'
            | 'lateStart'
        )
          ? (iv.endField as
              | 'earlyFinish'
              | 'earlyStart'
              | 'lateFinish'
              | 'lateStart')
          : startField === 'lateStart'
            ? 'lateFinish'
            : 'earlyFinish';

      postScheduleInterval = {
        endField,
        mode: iv.mode,
        rangeEnd: iv.range.end as number,
        rangeStart: iv.range.start as number,
        startField,
      };
    }

    const scheduleOp: IvmScheduleOperator<unknown> = createIvmSchedule<unknown>(
      {
        epsilon: sc.epsilon,
        extractTask: (row, rowKey): ScheduleTaskInput | null => {
          let id: string;

          if (sc.idField !== undefined) {
            const idLookup = readRowField(row, sc.idField);

            if (
              !idLookup.present ||
              typeof idLookup.value !== 'string' ||
              idLookup.value.length === 0
            ) {
              return null;
            }
            id = idLookup.value;
          } else if (!hasJoins && plan.from.kind === 'docs') {
            ({ id } = row as DocSummary);
          } else if (!hasJoins && plan.from.kind === 'records') {
            const rec = row as QueryRecordRow;

            id =
              plan.from.docId !== undefined
                ? rec.recordId
                : `${rec.docId}:${rec.recordId}`;
          } else {
            id = rowKey;
          }

          let duration: number;
          let fallbackMinStart: number | undefined;

          if (sc.durationField !== undefined) {
            const durLookup = readRowField(row, sc.durationField);

            if (
              !durLookup.present ||
              typeof durLookup.value !== 'number' ||
              !Number.isFinite(durLookup.value) ||
              durLookup.value < 0
            ) {
              return null;
            }
            duration = durLookup.value;
          } else {
            if (sc.startField === undefined || sc.endField === undefined) {
              return null;
            }
            const startLookup = readRowField(row, sc.startField);
            const endLookup = readRowField(row, sc.endField);

            if (
              !startLookup.present ||
              !endLookup.present ||
              typeof startLookup.value !== 'number' ||
              typeof endLookup.value !== 'number' ||
              !Number.isFinite(startLookup.value) ||
              !Number.isFinite(endLookup.value) ||
              endLookup.value < startLookup.value
            ) {
              return null;
            }
            duration = endLookup.value - startLookup.value;
            fallbackMinStart = startLookup.value;
          }

          let minStart = fallbackMinStart;

          if (sc.minStartField !== undefined) {
            const msLookup = readRowField(row, sc.minStartField);

            if (
              msLookup.present &&
              typeof msLookup.value === 'number' &&
              Number.isFinite(msLookup.value)
            ) {
              minStart = msLookup.value;
            }
          }

          let maxFinish: number | undefined;

          if (sc.maxFinishField !== undefined) {
            const mfLookup = readRowField(row, sc.maxFinishField);

            if (
              mfLookup.present &&
              typeof mfLookup.value === 'number' &&
              Number.isFinite(mfLookup.value)
            ) {
              maxFinish = mfLookup.value;
            }
          }

          const dependencies =
            sc.dependenciesField !== undefined
              ? parseScheduleDependenciesField(
                  readRowField(row, sc.dependenciesField)
                )
              : undefined;

          return {
            ...(dependencies !== undefined ? { dependencies } : {}),
            duration,
            id,
            ...(maxFinish !== undefined ? { maxFinish } : {}),
            ...(minStart !== undefined ? { minStart } : {}),
          };
        },
        intervalFilter: postScheduleInterval,
        projectDeadline: sc.projectDeadline,
      }
    );

    return {
      plan,
      reset: () => {
        resetUpstream();

        return scheduleOp.reset();
      },
      snapshot: () => scheduleOp.snapshot(),
      step: (deltasBySource) => scheduleOp.step(runUpstream(deltasBySource)),
    };
  }

  // --- Terminal 3: Kanban GroupedTopK ---
  if (plan.groupedTopK !== undefined) {
    const gk = plan.groupedTopK;
    const { compare, tieDirection } = makeRowComparator(gk.orderBy);
    const groupedOp: IvmGroupedTopKOperator<unknown, unknown> =
      createIvmGroupedTopK<unknown, unknown>({
        compareRows: compare,
        counter,
        groupOrderBy: gk.groupOrderBy,
        maxGroups: gk.maxGroups,
        perGroupLimit: gk.perGroupLimit,
        perGroupOffset: gk.perGroupOffset,
        projectItems:
          plan.project !== undefined ? projectVisibleItems : undefined,
        readGroupKey: (row) => {
          const found = readRowField(row, gk.groupBy);

          return found.present ? found.value : undefined;
        },
        tieDirection,
      });

    return {
      plan,
      reset: () => {
        resetUpstream();

        return groupedOp.reset();
      },
      snapshot: () => groupedOp.snapshot(),
      step: (deltasBySource) => groupedOp.step(runUpstream(deltasBySource)),
    };
  }

  // --- Terminal 4: Multi-key Aggregate or Flat SortTopK ---
  let aggOp: IvmAggregateOperator<unknown> | null = null;
  let sortOp: IvmSortTopKOperator<unknown>;

  if (plan.aggregate !== undefined) {
    const aggSpec = plan.aggregate;

    aggOp = createIvmAggregate<unknown>({
      aggregates: buildMetricReaders(aggSpec.aggregates, readRowField),
      counter,
      groupBy: aggSpec.groupBy.map((field) => (row) => {
        const found = readRowField(row, field);

        return found.present ? found.value : undefined;
      }),
      groupingMasks: aggSpec.groupingMasks,
      sensitivity: {
        lattice: sensitivityLattice,
        readLabel: (row) =>
          (row as Readonly<{ sensitivity?: SensitivityLabel }>).sensitivity,
      },
    });

    sortOp = createIvmSortTopK<RecordAggregateGroup>({
      compare: createAggregateGroupComparator(aggSpec.groupBy, plan.orderBy),
      counter,
      limit: plan.limit,
      offset: plan.offset,
    }) as IvmSortTopKOperator<unknown>;
  } else {
    const { compare, tieDirection } = makeRowComparator(plan.orderBy);

    sortOp = createIvmSortTopK<unknown>({
      compare,
      counter,
      limit: plan.limit,
      offset: plan.offset,
      tieDirection,
    });
  }

  let publishedData: unknown = Object.freeze([]);
  let publishedTotal = 0;

  if (aggOp !== null) {
    const initDelta = aggOp.initialSnapshot();

    if (initDelta.length > 0) {
      const snap = sortOp.step(initDelta);

      publishedData = snap.items;
      publishedTotal = snap.totalCount;
    }
  }

  const finalizeStep = (
    sortSnap: Readonly<{
      changed: boolean;
      items: readonly unknown[];
      itemsChanged: boolean;
      totalCount: number;
    }>
  ): LiveQueryPipelineStepResult => {
    if (plan.project === undefined) {
      publishedData = sortSnap.items;
      publishedTotal = sortSnap.totalCount;

      return {
        changed: sortSnap.changed,
        data: publishedData,
        totalCount: publishedTotal,
      };
    }

    const totalChanged = sortSnap.totalCount !== publishedTotal;
    let itemsChanged = false;

    if (sortSnap.itemsChanged) {
      const nextProjected = projectVisibleItems(sortSnap.items);

      if (!jsonDeepEqual(nextProjected, publishedData)) {
        publishedData = nextProjected;
        itemsChanged = true;
      }
    }
    publishedTotal = sortSnap.totalCount;

    return {
      changed: itemsChanged || totalChanged,
      data: publishedData,
      totalCount: publishedTotal,
    };
  };

  return {
    plan,

    reset: () => {
      resetUpstream();
      sortOp.reset();

      let snap = sortOp.snapshot();

      if (aggOp !== null) {
        const initDelta = aggOp.reset();

        if (initDelta.length > 0) {
          snap = sortOp.step(initDelta);
        }
      }

      const nextData =
        plan.project === undefined
          ? snap.items
          : projectVisibleItems(snap.items);
      const changed =
        snap.totalCount !== publishedTotal ||
        !jsonDeepEqual(nextData, publishedData);

      publishedData = nextData;
      publishedTotal = snap.totalCount;

      return {
        changed,
        data: publishedData,
        totalCount: publishedTotal,
      };
    },

    snapshot: () => ({
      changed: false,
      data: publishedData,
      totalCount: publishedTotal,
    }),

    step: (deltasBySource) => {
      let stream = runUpstream(deltasBySource);

      if (aggOp !== null) {
        stream = aggOp.step(stream);
      }

      const sortSnap = sortOp.step(stream);

      return finalizeStep(sortSnap);
    },
  };
};
