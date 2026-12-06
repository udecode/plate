import type { EditorJsonValue } from '../../../interfaces/json';
import {
  assertValidShapeFilter,
  canonicalShapeKey,
  compareCodePoints,
  evaluateShapeFilter,
} from '../../shape-filter';
import type { DocSummary } from '../../types';
import { isValidDocId } from '../../url';
import { WorkspaceQueryError } from '../errors';
import type {
  JoinedQueryRow,
  LiveQueryAggregateSpec,
  LiveQueryJoinSpec,
  LiveQuerySourceSpec,
  LiveQuerySpec,
  ProjectedQueryRow,
  QueryRecordRow,
  QuerySortSpec,
  RecordAggregateGroup,
  RecordFilter,
} from '../types';
import type { IvmWorkCounter } from './btree';
import {
  createIvmAggregate,
  createIvmFilter,
  createIvmHashJoin,
  createIvmSortTopK,
  type IvmAggregateOperator,
  type IvmHashJoinOperator,
  type IvmOperator,
  type IvmSortTopKOperator,
} from './operators';
import {
  assertValidPathFilter,
  canonicalJsonSerialize,
  compareGroupKeyValues,
  compareOrderByValues,
  createSortComparator,
  encodeCompoundKey,
  evaluatePathFilter,
  evaluateRecordFilter,
  type FieldLookupResult,
  type FieldReader,
  isValidDocFieldPath,
  isValidRecordFieldPath,
  jsonDeepEqual,
  readDocSummaryField,
  readRecordRowField,
} from './values';
import type { ZSetDelta } from './zset';

const SAFE_IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const SAFE_METRIC_AS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const RESERVED_JOIN_ALIASES = new Set([
  'base',
  '__proto__',
  'constructor',
  'prototype',
]);
const MAX_JOINS = 4;
const DEFAULT_LIVE_LIMIT = 200;
const MAX_LIVE_LIMIT = 10_000;
const VALID_AGGREGATE_FNS = new Set([
  'avg',
  'count',
  'countDistinct',
  'max',
  'min',
  'sum',
]);

export type LiveSourceKey = string;

export type NormalizedSourceRef =
  | Readonly<{ kind: 'docs' }>
  | Readonly<{ kind: 'records'; recordSet: string }>;

export const encodeSourceKey = (ref: NormalizedSourceRef): LiveSourceKey =>
  ref.kind === 'docs' ? 'docs' : `records:${ref.recordSet}`;

const validateRecordSetName = (recordSet: unknown): string => {
  if (
    typeof recordSet !== 'string' ||
    recordSet.length === 0 ||
    recordSet.length > 128
  ) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Invalid recordSet "${String(recordSet)}".`
    );
  }

  return recordSet;
};

const validateSourceField = (
  sourceKind: 'docs' | 'records',
  field: unknown
): void => {
  const valid =
    typeof field === 'string' &&
    (sourceKind === 'docs'
      ? isValidDocFieldPath(field)
      : isValidRecordFieldPath(field));

  if (!valid) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Invalid ${sourceKind} field path "${String(field)}".`
    );
  }
};

const validateJoinedPath = (
  field: unknown,
  aliasKinds: ReadonlyMap<string, 'docs' | 'records'>
): Readonly<{ alias: string; subField: string }> => {
  if (typeof field !== 'string') {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Joined query field "${String(field)}" must be a string.`
    );
  }
  const dot = field.indexOf('.');

  if (dot <= 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Joined query field "${field}" must start with "base." or "<alias>.".`
    );
  }
  const alias = field.slice(0, dot);
  const subField = field.slice(dot + 1);
  const targetKind = aliasKinds.get(alias);

  if (targetKind === undefined) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Unknown join alias "${alias}" in field "${field}".`
    );
  }
  validateSourceField(targetKind, subField);

  return { alias, subField };
};

const validateSourceSpec = (source: LiveQuerySourceSpec): void => {
  if (typeof source !== 'object' || source === null) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'Live query source must be an object.'
    );
  }
  if (source.kind === 'docs') {
    if (source.where !== undefined) {
      assertValidShapeFilter(source.where);
    }

    return;
  }
  if (source.kind === 'records') {
    validateRecordSetName(source.recordSet);
    if (source.docId !== undefined && !isValidDocId(source.docId)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid docId "${String(source.docId)}".`
      );
    }
    if (source.where !== undefined) {
      assertValidPathFilter(source.where, (field) =>
        validateSourceField('records', field)
      );
    }

    return;
  }
  throw new WorkspaceQueryError(
    'invalid-query',
    `Unsupported live query source kind "${String((source as { kind?: unknown }).kind)}".`
  );
};

export interface NormalizedLiveQueryPlan {
  readonly aggregate: LiveQueryAggregateSpec | undefined;
  readonly canonicalKey: string;
  readonly from: LiveQuerySourceSpec;
  readonly joins: readonly LiveQueryJoinSpec[];
  readonly limit: number;
  readonly offset: number;
  readonly orderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly project: Readonly<Record<string, string>> | undefined;
  readonly requiredSources: readonly NormalizedSourceRef[];
  readonly where: RecordFilter | undefined;
}

const normalizeSourceKeyRef = (
  source: LiveQuerySourceSpec
): NormalizedSourceRef =>
  source.kind === 'docs'
    ? { kind: 'docs' }
    : { kind: 'records', recordSet: source.recordSet };

/** Validates and canonicalizes a `LiveQuerySpec`, throwing `WorkspaceQueryError('invalid-query')` on invalid input. */
export const normalizeLiveQuerySpec = (
  spec: LiveQuerySpec
): NormalizedLiveQueryPlan => {
  if (typeof spec !== 'object' || spec === null) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'LiveQuerySpec must be an object.'
    );
  }

  validateSourceSpec(spec.from);

  const joins = spec.joins ?? [];

  if (!Array.isArray(joins) || joins.length > MAX_JOINS) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `LiveQuerySpec supports at most ${MAX_JOINS} joins.`
    );
  }

  const hasJoins = joins.length > 0;
  const aliasKinds = new Map<string, 'docs' | 'records'>();

  aliasKinds.set('base', spec.from.kind);

  for (const join of joins) {
    if (typeof join !== 'object' || join === null) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'LiveQuerySpec join entry must be an object.'
      );
    }
    if (
      typeof join.as !== 'string' ||
      !SAFE_IDENT_PATTERN.test(join.as) ||
      RESERVED_JOIN_ALIASES.has(join.as) ||
      aliasKinds.has(join.as)
    ) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid or duplicate join alias "${String(join.as)}".`
      );
    }
    if (
      join.kind !== undefined &&
      join.kind !== 'inner' &&
      join.kind !== 'left'
    ) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid join kind "${String(join.kind)}".`
      );
    }
    validateSourceSpec(join.right);

    validateJoinedPath(join.leftField, aliasKinds);
    validateSourceField(join.right.kind, join.rightField);

    aliasKinds.set(join.as, join.right.kind);
  }

  const validateRowField = (field: unknown): void => {
    if (hasJoins) {
      validateJoinedPath(field, aliasKinds);
    } else {
      validateSourceField(spec.from.kind, field);
    }
  };

  if (spec.where !== undefined) {
    assertValidPathFilter(spec.where, validateRowField);
  }

  if (spec.aggregate !== undefined && spec.project !== undefined) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'LiveQuerySpec cannot specify both "aggregate" and "project".'
    );
  }

  const metricNames = new Set<string>();

  if (spec.aggregate !== undefined) {
    if (
      typeof spec.aggregate !== 'object' ||
      spec.aggregate === null ||
      !Array.isArray(spec.aggregate.aggregates) ||
      spec.aggregate.aggregates.length === 0
    ) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'LiveQuerySpec aggregate requires at least one metric.'
      );
    }
    if (spec.aggregate.groupBy !== undefined) {
      validateRowField(spec.aggregate.groupBy);
    }
    for (const metric of spec.aggregate.aggregates) {
      if (typeof metric !== 'object' || metric === null) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'LiveQuerySpec aggregate metric must be an object.'
        );
      }
      if (!VALID_AGGREGATE_FNS.has(metric.fn)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Unknown aggregate fn "${String(metric.fn)}".`
        );
      }
      if (
        typeof metric.as !== 'string' ||
        !SAFE_METRIC_AS_PATTERN.test(metric.as) ||
        metric.as === 'count' ||
        metric.as === 'groupKey' ||
        metricNames.has(metric.as)
      ) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Invalid or duplicate aggregate output key "${String(metric.as)}".`
        );
      }
      metricNames.add(metric.as);
      if (metric.fn !== 'count' && metric.field === undefined) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Aggregate "${metric.fn}" requires a field.`
        );
      }
      if (metric.field !== undefined) {
        validateRowField(metric.field);
      }
    }
  }

  let normalizedProject: Readonly<Record<string, string>> | undefined;

  if (spec.project !== undefined) {
    if (
      typeof spec.project !== 'object' ||
      spec.project === null ||
      Array.isArray(spec.project)
    ) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'LiveQuerySpec project must be a record mapping output keys to field paths.'
      );
    }
    const keys = Object.keys(spec.project).sort(compareCodePoints);

    if (keys.length === 0) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'LiveQuerySpec project requires at least one output field.'
      );
    }
    const clean: Record<string, string> = {};

    for (const key of keys) {
      if (!SAFE_METRIC_AS_PATTERN.test(key) || RESERVED_JOIN_ALIASES.has(key)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Invalid project output key "${key}".`
        );
      }
      const sourcePath = spec.project[key];

      validateRowField(sourcePath);
      clean[key] = sourcePath;
    }
    normalizedProject = Object.freeze(clean);
  }

  const orderBy: Array<Required<QuerySortSpec>> = [];

  if (spec.orderBy !== undefined && !Array.isArray(spec.orderBy)) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'LiveQuerySpec orderBy must be an array.'
    );
  }

  for (const item of spec.orderBy ?? []) {
    if (typeof item !== 'object' || item === null) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'LiveQuerySpec orderBy item must be an object.'
      );
    }
    const direction = item.direction ?? 'asc';
    const nulls = item.nulls ?? 'last';

    if (direction !== 'asc' && direction !== 'desc') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy direction "${String(direction)}".`
      );
    }
    if (nulls !== 'first' && nulls !== 'last') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy nulls "${String(nulls)}".`
      );
    }
    if (typeof item.field !== 'string') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy field "${String(item.field)}".`
      );
    }
    if (spec.aggregate !== undefined) {
      if (
        item.field !== 'count' &&
        item.field !== 'groupKey' &&
        !metricNames.has(item.field)
      ) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Unknown aggregate orderBy field "${item.field}".`
        );
      }
    } else {
      validateRowField(item.field);
    }
    orderBy.push({ direction, field: item.field, nulls });
  }

  const limit = spec.limit ?? DEFAULT_LIVE_LIMIT;
  const offset = spec.offset ?? 0;

  if (!Number.isInteger(limit) || limit < 0 || limit > MAX_LIVE_LIMIT) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `LiveQuerySpec limit must be an integer between 0 and ${MAX_LIVE_LIMIT}.`
    );
  }
  if (!Number.isInteger(offset) || offset < 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'LiveQuerySpec offset must be a non-negative integer.'
    );
  }

  const sourceMap = new Map<LiveSourceKey, NormalizedSourceRef>();
  const baseRef = normalizeSourceKeyRef(spec.from);

  sourceMap.set(encodeSourceKey(baseRef), baseRef);
  for (const join of joins) {
    const ref = normalizeSourceKeyRef(join.right);

    sourceMap.set(encodeSourceKey(ref), ref);
  }

  const canonicalKey = canonicalJsonSerialize({
    aggregate: spec.aggregate ?? null,
    from:
      spec.from.kind === 'docs'
        ? { kind: 'docs', where: canonicalShapeKey(spec.from.where) }
        : {
            docId: spec.from.docId ?? null,
            kind: 'records',
            recordSet: spec.from.recordSet,
            where: spec.from.where ?? null,
          },
    joins: joins.map((j) => ({
      as: j.as,
      kind: j.kind ?? 'inner',
      leftField: j.leftField,
      leftMulti: j.leftMulti ?? false,
      right:
        j.right.kind === 'docs'
          ? { kind: 'docs', where: canonicalShapeKey(j.right.where) }
          : {
              docId: j.right.docId ?? null,
              kind: 'records',
              recordSet: j.right.recordSet,
              where: j.right.where ?? null,
            },
      rightField: j.rightField,
    })),
    limit,
    offset,
    orderBy,
    project: normalizedProject ?? null,
    where: spec.where ?? null,
  });

  return {
    aggregate: spec.aggregate,
    canonicalKey,
    from: spec.from,
    joins,
    limit,
    offset,
    orderBy,
    project: normalizedProject,
    requiredSources: [...sourceMap.values()],
    where: spec.where,
  };
};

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

const createSourceFilter = (
  source: LiveQuerySourceSpec
): IvmOperator<SourceRow, SourceRow> => {
  if (source.kind === 'docs') {
    const { where } = source;

    return createIvmFilter((row) =>
      where === undefined ? true : evaluateShapeFilter(row as DocSummary, where)
    );
  }

  const { docId, recordSet, where } = source;

  return createIvmFilter((row) => {
    const rec = row as QueryRecordRow;

    if (rec.recordSet !== recordSet) return false;
    if (docId !== undefined && rec.docId !== docId) return false;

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

const createAggregateGroupComparator =
  (
    orderBy: ReadonlyArray<Required<QuerySortSpec>>
  ): ((left: RecordAggregateGroup, right: RecordAggregateGroup) => number) =>
  (left, right) => {
    for (const term of orderBy) {
      let cmp = 0;

      if (term.field === 'count') {
        cmp = left.count < right.count ? -1 : left.count > right.count ? 1 : 0;
        if (term.direction === 'desc') cmp = -cmp;
      } else if (term.field === 'groupKey') {
        cmp = compareGroupKeyValues(left.groupKey, right.groupKey);
        if (term.direction === 'desc') cmp = -cmp;
      } else {
        const lv = left.metrics[term.field];
        const rv = right.metrics[term.field];

        cmp = compareOrderByValues(
          lv === undefined ? { present: false } : { present: true, value: lv },
          rv === undefined ? { present: false } : { present: true, value: rv },
          term.direction,
          term.nulls
        );
      }

      if (cmp !== 0) return cmp;
    }

    // Deterministic typed group-key tie-breaker matching store-aggregate.ts.
    return compareGroupKeyValues(left.groupKey, right.groupKey);
  };

export type LiveQueryPipelineStepResult = Readonly<{
  changed: boolean;
  items: readonly unknown[];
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

/** Compiles a `NormalizedLiveQueryPlan` into an incremental Z-set operator pipeline. */
export const compileLiveQueryPipeline = (
  plan: NormalizedLiveQueryPlan,
  counter?: IvmWorkCounter
): CompiledLiveQueryPipeline => {
  const hasJoins = plan.joins.length > 0;
  const baseSourceKey = encodeSourceKey(normalizeSourceKeyRef(plan.from));
  const baseFilter = createSourceFilter(plan.from);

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
    const rightFilter = createSourceFilter(join.right);
    const joinOp = createIvmHashJoin<JoinedQueryRow, SourceRow, JoinedQueryRow>(
      {
        combine: (left, right, outputKey) =>
          Object.freeze({
            base: left.base,
            joined: Object.freeze({
              ...left.joined,
              [join.as]: right,
            }),
            key: outputKey,
          }),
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

  let aggOp: IvmAggregateOperator<unknown> | null = null;
  let sortOp: IvmSortTopKOperator<unknown>;

  if (plan.aggregate !== undefined) {
    const aggSpec = plan.aggregate;
    const groupByField = aggSpec.groupBy;

    aggOp = createIvmAggregate<unknown>({
      aggregates: aggSpec.aggregates.map((metric) => {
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
      }),
      counter,
      groupBy:
        groupByField !== undefined
          ? (row) => {
              const found = readRowField(row, groupByField);

              return found.present ? found.value : undefined;
            }
          : undefined,
    });

    sortOp = createIvmSortTopK<RecordAggregateGroup>({
      compare: createAggregateGroupComparator(plan.orderBy),
      counter,
      limit: plan.limit,
      offset: plan.offset,
    }) as IvmSortTopKOperator<unknown>;
  } else {
    const tieDirection = plan.orderBy[0]?.direction ?? 'asc';
    const tieSign = tieDirection === 'desc' ? -1 : 1;
    const baseComparator = createSortComparator(plan.orderBy, readRowField);

    sortOp = createIvmSortTopK<unknown>({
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
      counter,
      limit: plan.limit,
      offset: plan.offset,
      tieDirection,
    });
  }

  const projectVisibleItems = (
    rawItems: readonly unknown[]
  ): readonly unknown[] => {
    if (plan.project === undefined) return rawItems;
    const entries = Object.entries(plan.project);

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

        const projected: ProjectedQueryRow = Object.freeze({
          key,
          values: Object.freeze(values),
        });

        return projected;
      })
    );
  };

  let publishedItems: readonly unknown[] = Object.freeze([]);
  let publishedTotal = 0;

  // Seed initial empty ungrouped row if applicable.
  if (aggOp !== null) {
    const initDelta = aggOp.initialSnapshot();

    if (initDelta.length > 0) {
      const snap = sortOp.step(initDelta);

      publishedItems = snap.items;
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
      publishedItems = sortSnap.items;
      publishedTotal = sortSnap.totalCount;

      return {
        changed: sortSnap.changed,
        items: publishedItems,
        totalCount: publishedTotal,
      };
    }

    const totalChanged = sortSnap.totalCount !== publishedTotal;
    let itemsChanged = false;

    if (sortSnap.itemsChanged) {
      const nextProjected = projectVisibleItems(sortSnap.items);
      const identical =
        nextProjected.length === publishedItems.length &&
        nextProjected.every((item, idx) =>
          jsonDeepEqual(item, publishedItems[idx])
        );

      if (!identical) {
        publishedItems = nextProjected;
        itemsChanged = true;
      }
    }
    publishedTotal = sortSnap.totalCount;

    return {
      changed: itemsChanged || totalChanged,
      items: publishedItems,
      totalCount: publishedTotal,
    };
  };

  return {
    plan,

    reset: () => {
      baseFilter.reset();
      for (const stage of joinStages) {
        stage.rightFilter.reset();
        stage.joinOp.reset();
      }
      postWhereFilter?.reset();
      sortOp.reset();

      let snap = sortOp.snapshot();

      if (aggOp !== null) {
        const initDelta = aggOp.reset();

        if (initDelta.length > 0) {
          snap = sortOp.step(initDelta);
        }
      }

      const nextItems =
        plan.project === undefined
          ? snap.items
          : projectVisibleItems(snap.items);
      const changed =
        snap.totalCount !== publishedTotal ||
        nextItems.length !== publishedItems.length ||
        !nextItems.every((item, idx) =>
          jsonDeepEqual(item, publishedItems[idx])
        );

      publishedItems = nextItems;
      publishedTotal = snap.totalCount;

      return {
        changed,
        items: publishedItems,
        totalCount: publishedTotal,
      };
    },

    snapshot: () => ({
      changed: false,
      items: publishedItems,
      totalCount: publishedTotal,
    }),

    step: (deltasBySource) => {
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

      if (aggOp !== null) {
        stream = aggOp.step(stream);
      }

      const sortSnap = sortOp.step(stream);

      return finalizeStep(sortSnap);
    },
  };
};
