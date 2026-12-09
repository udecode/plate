import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../../core/sensitivity';
import {
  assertValidShapeFilter,
  canonicalShapeKey,
  compareCodePoints,
} from '../../shape-filter';
import { isValidDocId } from '../../url';
import { WorkspaceQueryError } from '../errors';
import type {
  GroupingSpec,
  IntervalQueryMode,
  LiveQueryJoinSpec,
  LiveQuerySourceSpec,
  LiveQuerySpec,
  QuerySortSpec,
  RecordAggregateMetricSpec,
  RecordFilter,
} from '../types';
import { resolveGroupingMasks } from './aggregate';
import {
  assertValidPathFilter,
  canonicalJsonSerialize,
  isValidDocFieldPath,
  isValidRecordFieldPath,
} from './values';

const SAFE_IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const SAFE_METRIC_AS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const RESERVED_JOIN_ALIASES = new Set([
  'base',
  '__proto__',
  'constructor',
  'prototype',
]);
const RESERVED_METRIC_NAMES = new Set([
  'count',
  'groupkeys',
  'groupingmask',
  'key',
  'missingmask',
]);
const ALLOWED_SPEC_KEYS = new Set([
  'aggregate',
  'clearance',
  'from',
  'groupedTopK',
  'interval',
  'joins',
  'limit',
  'offset',
  'orderBy',
  'pivot',
  'project',
  'schedule',
  'sensitivityLattice',
  'where',
]);
export const SCHEDULE_INTERVAL_FIELDS = new Set<
  'earlyFinish' | 'earlyStart' | 'lateFinish' | 'lateStart'
>(['earlyFinish', 'earlyStart', 'lateFinish', 'lateStart']);
const MAX_JOINS = 4;
const DEFAULT_LIVE_LIMIT = 200;
const MAX_LIVE_LIMIT = 10_000;
const MAX_PIVOT_DIMS = 4;
const DEFAULT_PIVOT_ROW_LIMIT = 200;
const MAX_PIVOT_ROW_LIMIT = 5000;
const DEFAULT_PIVOT_COL_LIMIT = 50;
const MAX_PIVOT_COL_LIMIT = 500;
const DEFAULT_PIVOT_MAX_CELLS = 100_000;
const MAX_PIVOT_MAX_CELLS = 1_000_000;
const DEFAULT_MAX_GROUPS = 100;
const MAX_GROUPED_TOPK_GROUPS = 1000;
const MAX_PER_GROUP_LIMIT = 1000;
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

export const normalizeSourceKeyRef = (
  source: LiveQuerySourceSpec
): NormalizedSourceRef =>
  source.kind === 'docs'
    ? { kind: 'docs' }
    : { kind: 'records', recordSet: source.recordSet };

const invalidQuery = (message: string): never => {
  throw new WorkspaceQueryError('invalid-query', message);
};

const assertPlainObject = (value: unknown, message: string): void => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalidQuery(message);
  }
};

const assertIntRange = (
  value: number,
  min: number,
  max: number,
  message: string
): void => {
  if (!Number.isInteger(value) || value < min || value > max) {
    invalidQuery(message);
  }
};

const assertNonNegInt = (value: number, message: string): void => {
  if (!Number.isInteger(value) || value < 0) {
    invalidQuery(message);
  }
};

const validateRecordSetName = (recordSet: unknown): string => {
  if (
    typeof recordSet !== 'string' ||
    recordSet.length === 0 ||
    recordSet.length > 128
  ) {
    invalidQuery(`Invalid recordSet "${String(recordSet)}".`);
  }

  return recordSet as string;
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
    invalidQuery(`Invalid ${sourceKind} field path "${String(field)}".`);
  }
};

const validateJoinedPath = (
  field: unknown,
  aliasKinds: ReadonlyMap<string, 'docs' | 'records'>
): Readonly<{ alias: string; subField: string }> => {
  if (typeof field !== 'string') {
    invalidQuery(`Joined query field "${String(field)}" must be a string.`);
  }
  const str = field as string;
  const dot = str.indexOf('.');

  if (dot <= 0) {
    invalidQuery(
      `Joined query field "${str}" must start with "base." or "<alias>.".`
    );
  }
  const alias = str.slice(0, dot);
  const subField = str.slice(dot + 1);
  const targetKind = aliasKinds.get(alias);

  if (targetKind === undefined) {
    invalidQuery(`Unknown join alias "${alias}" in field "${str}".`);
  }
  validateSourceField(targetKind as 'docs' | 'records', subField);

  return { alias, subField };
};

const validateSourceSpec = (source: LiveQuerySourceSpec): void => {
  if (typeof source !== 'object' || source === null) {
    invalidQuery('Live query source must be an object.');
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
      invalidQuery(`Invalid docId "${String(source.docId)}".`);
    }
    if (source.where !== undefined) {
      assertValidPathFilter(source.where, (field) =>
        validateSourceField('records', field)
      );
    }

    return;
  }
  invalidQuery(
    `Unsupported live query source kind "${String((source as { kind?: unknown }).kind)}".`
  );
};

const normalizeSortList = (
  raw: readonly QuerySortSpec[] | undefined,
  label: string,
  validateField: (field: string) => void
): ReadonlyArray<Required<QuerySortSpec>> => {
  if (raw === undefined) return Object.freeze([]);
  if (!Array.isArray(raw)) {
    invalidQuery(`LiveQuerySpec ${label} must be an array.`);
  }
  const out: Array<Required<QuerySortSpec>> = [];

  for (const item of raw) {
    if (typeof item !== 'object' || item === null) {
      invalidQuery(`LiveQuerySpec ${label} item must be an object.`);
    }
    const direction = item.direction ?? 'asc';
    const nulls = item.nulls ?? 'last';

    if (direction !== 'asc' && direction !== 'desc') {
      invalidQuery(`Invalid ${label} direction "${String(direction)}".`);
    }
    if (nulls !== 'first' && nulls !== 'last') {
      invalidQuery(`Invalid ${label} nulls "${String(nulls)}".`);
    }
    if (typeof item.field !== 'string') {
      invalidQuery(`Invalid ${label} field "${String(item.field)}".`);
    }
    validateField(item.field);
    out.push({ direction, field: item.field, nulls });
  }

  return Object.freeze(out);
};

const validateMetricList = (
  aggregates: readonly RecordAggregateMetricSpec[],
  label: string,
  validateRowField: (field: unknown) => void
): Set<string> => {
  if (!Array.isArray(aggregates) || aggregates.length === 0) {
    invalidQuery(`LiveQuerySpec ${label} requires at least one metric.`);
  }
  const metricNames = new Set<string>();
  const metricNamesLower = new Set<string>();

  for (const metric of aggregates) {
    if (typeof metric !== 'object' || metric === null) {
      invalidQuery(`LiveQuerySpec ${label} metric must be an object.`);
    }
    if (!VALID_AGGREGATE_FNS.has(metric.fn)) {
      invalidQuery(`Unknown aggregate fn "${String(metric.fn)}".`);
    }
    if (
      typeof metric.as !== 'string' ||
      !SAFE_METRIC_AS_PATTERN.test(metric.as) ||
      RESERVED_METRIC_NAMES.has(metric.as.toLowerCase()) ||
      metricNamesLower.has(metric.as.toLowerCase())
    ) {
      invalidQuery(
        `Invalid, reserved, or duplicate aggregate output key "${String(metric.as)}".`
      );
    }
    metricNames.add(metric.as);
    metricNamesLower.add(metric.as.toLowerCase());
    if (metric.fn !== 'count' && metric.field === undefined) {
      invalidQuery(`Aggregate "${metric.fn}" requires a field.`);
    }
    if (metric.field !== undefined) {
      validateRowField(metric.field);
    }
  }

  return metricNames;
};

interface NormalizedAggregatePlan {
  readonly aggregates: readonly RecordAggregateMetricSpec[];
  readonly groupBy: readonly string[];
  readonly grouping: GroupingSpec | undefined;
  readonly groupingMasks: readonly number[];
}

interface NormalizedPivotPlan {
  readonly aggregates: readonly RecordAggregateMetricSpec[];
  readonly columnLimit: number;
  readonly columnOffset: number;
  readonly columnOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly columns: readonly string[];
  readonly columnSubtotals: boolean;
  readonly maxCells: number;
  readonly rowLimit: number;
  readonly rowOffset: number;
  readonly rowOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly rows: readonly string[];
  readonly rowSubtotals: boolean;
}

interface NormalizedGroupedTopKPlan {
  readonly groupBy: string;
  readonly groupOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly maxGroups: number;
  readonly orderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly perGroupLimit: number;
  readonly perGroupOffset: number;
}

interface NormalizedIntervalPlan {
  readonly endField: string | undefined;
  readonly mode: IntervalQueryMode;
  readonly range: Readonly<{ end: number | string; start: number | string }>;
  readonly startField: string;
}

interface NormalizedSchedulePlan {
  readonly dependenciesField: string | undefined;
  readonly durationField: string | undefined;
  readonly endField: string | undefined;
  readonly epsilon: number | undefined;
  readonly idField: string | undefined;
  readonly maxFinishField: string | undefined;
  readonly minStartField: string | undefined;
  readonly projectDeadline: number | undefined;
  readonly startField: string | undefined;
}

export interface NormalizedLiveQueryPlan {
  readonly aggregate: NormalizedAggregatePlan | undefined;
  readonly canonicalKey: string;
  readonly clearances: readonly SensitivityLabel[];
  readonly from: LiveQuerySourceSpec;
  readonly groupedTopK: NormalizedGroupedTopKPlan | undefined;
  readonly interval: NormalizedIntervalPlan | undefined;
  readonly joins: readonly LiveQueryJoinSpec[];
  readonly limit: number;
  readonly offset: number;
  readonly orderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly pivot: NormalizedPivotPlan | undefined;
  readonly project: Readonly<Record<string, string>> | undefined;
  readonly requiredSources: readonly NormalizedSourceRef[];
  readonly schedule: NormalizedSchedulePlan | undefined;
  readonly sensitivityLattice: SensitivityLattice;
  readonly where: RecordFilter | undefined;
}

/** Optional store-level default clearance and sensitivity lattice enforced on every live query. */
export type LiveQuerySensitivityDefaults = Readonly<{
  clearance?: SensitivityLabel;
  lattice?: SensitivityLattice;
}>;

/** Validates and canonicalizes a `LiveQuerySpec`, throwing `WorkspaceQueryError('invalid-query')` on invalid input. */
export const normalizeLiveQuerySpec = (
  spec: LiveQuerySpec,
  sensitivityDefaults?: LiveQuerySensitivityDefaults
): NormalizedLiveQueryPlan => {
  assertPlainObject(spec, 'LiveQuerySpec must be an object.');

  for (const key of Object.keys(spec)) {
    if (!ALLOWED_SPEC_KEYS.has(key)) {
      invalidQuery(`Unknown LiveQuerySpec key "${key}".`);
    }
  }

  validateSourceSpec(spec.from);

  const joins = spec.joins ?? [];

  if (!Array.isArray(joins) || joins.length > MAX_JOINS) {
    invalidQuery(`LiveQuerySpec supports at most ${MAX_JOINS} joins.`);
  }

  const hasJoins = joins.length > 0;
  const aliasKinds = new Map<string, 'docs' | 'records'>();

  aliasKinds.set('base', spec.from.kind);

  for (const join of joins) {
    if (typeof join !== 'object' || join === null) {
      invalidQuery('LiveQuerySpec join entry must be an object.');
    }
    if (
      typeof join.as !== 'string' ||
      !SAFE_IDENT_PATTERN.test(join.as) ||
      RESERVED_JOIN_ALIASES.has(join.as) ||
      aliasKinds.has(join.as)
    ) {
      invalidQuery(`Invalid or duplicate join alias "${String(join.as)}".`);
    }
    if (
      join.kind !== undefined &&
      join.kind !== 'inner' &&
      join.kind !== 'left'
    ) {
      invalidQuery(`Invalid join kind "${String(join.kind)}".`);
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

  // Enforce terminal stage mutual exclusivity.
  const terminalStages: string[] = [];

  if (spec.aggregate !== undefined) terminalStages.push('aggregate');
  if (spec.pivot !== undefined) terminalStages.push('pivot');
  if (spec.groupedTopK !== undefined) terminalStages.push('groupedTopK');
  if (spec.schedule !== undefined) terminalStages.push('schedule');

  if (terminalStages.length > 1) {
    invalidQuery(
      `LiveQuerySpec cannot combine mutually exclusive stages: ${terminalStages.join(', ')}.`
    );
  }

  if (
    spec.project !== undefined &&
    (spec.aggregate !== undefined ||
      spec.pivot !== undefined ||
      spec.schedule !== undefined)
  ) {
    invalidQuery(
      'LiveQuerySpec cannot combine "project" with "aggregate", "pivot", or "schedule".'
    );
  }

  if (
    (spec.pivot !== undefined ||
      spec.groupedTopK !== undefined ||
      spec.schedule !== undefined) &&
    (spec.orderBy !== undefined ||
      spec.limit !== undefined ||
      spec.offset !== undefined)
  ) {
    invalidQuery(
      'LiveQuerySpec cannot combine top-level "orderBy", "limit", or "offset" with "pivot", "groupedTopK", or "schedule".'
    );
  }

  // --- Interval stage ---
  let normalizedInterval: NormalizedIntervalPlan | undefined;

  if (spec.interval !== undefined) {
    const iv = spec.interval;

    assertPlainObject(iv, 'LiveQuerySpec interval must be an object.');
    const mode = iv.mode ?? 'half-open';

    if (mode !== 'half-open' && mode !== 'inclusive') {
      invalidQuery(`Invalid interval mode "${String(mode)}".`);
    }
    assertPlainObject(
      iv.range,
      'LiveQuerySpec interval requires a range object.'
    );
    const { end, start } = iv.range;

    if (typeof start === 'number' && typeof end === 'number') {
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        invalidQuery(
          'LiveQuerySpec interval numeric range bounds must be finite.'
        );
      }
      if (end < start) {
        invalidQuery(
          'LiveQuerySpec interval range.end cannot be less than range.start.'
        );
      }
    } else if (typeof start === 'string' && typeof end === 'string') {
      if (spec.schedule !== undefined) {
        invalidQuery(
          'LiveQuerySpec interval with schedule requires numeric range bounds.'
        );
      }
      if (compareCodePoints(end, start) < 0) {
        invalidQuery(
          'LiveQuerySpec interval range.end cannot be less than range.start.'
        );
      }
    } else {
      invalidQuery(
        'LiveQuerySpec interval range start and end must both be finite numbers or both strings.'
      );
    }

    const validateIntervalField = (field: unknown): void => {
      if (
        spec.schedule !== undefined &&
        typeof field === 'string' &&
        SCHEDULE_INTERVAL_FIELDS.has(
          field as 'earlyFinish' | 'earlyStart' | 'lateFinish' | 'lateStart'
        )
      ) {
        return;
      }
      validateRowField(field);
    };

    validateIntervalField(iv.startField);
    if (iv.endField !== undefined) {
      validateIntervalField(iv.endField);
    }

    normalizedInterval = Object.freeze({
      endField: iv.endField,
      mode,
      range: Object.freeze({
        end: typeof end === 'number' && end === 0 ? 0 : end,
        start: typeof start === 'number' && start === 0 ? 0 : start,
      }),
      startField: iv.startField,
    });
  }

  // --- Aggregate stage ---
  let normalizedAggregate: NormalizedAggregatePlan | undefined;
  let aggMetricNames = new Set<string>();
  let aggGroupBySet = new Set<string>();

  if (spec.aggregate !== undefined) {
    const agg = spec.aggregate;

    assertPlainObject(agg, 'LiveQuerySpec aggregate must be an object.');
    aggMetricNames = validateMetricList(
      agg.aggregates,
      'aggregate',
      validateRowField
    );

    let groupBy: readonly string[] = [];

    if (agg.groupBy !== undefined) {
      if (!Array.isArray(agg.groupBy)) {
        invalidQuery(
          'LiveQuerySpec aggregate.groupBy must be an array of field paths.'
        );
      }
      for (const field of agg.groupBy) {
        validateRowField(field);
      }
      groupBy = Object.freeze([...agg.groupBy]);
    }
    aggGroupBySet = new Set(groupBy);
    const groupingMasks = resolveGroupingMasks(groupBy, agg.grouping);

    normalizedAggregate = Object.freeze({
      aggregates: agg.aggregates,
      groupBy,
      grouping: agg.grouping,
      groupingMasks,
    });
  }

  // --- Pivot stage ---
  let normalizedPivot: NormalizedPivotPlan | undefined;

  if (spec.pivot !== undefined) {
    const pv = spec.pivot;

    assertPlainObject(pv, 'LiveQuerySpec pivot must be an object.');
    if (!Array.isArray(pv.rows) || pv.rows.length > MAX_PIVOT_DIMS) {
      invalidQuery(
        `LiveQuerySpec pivot.rows must be an array of 0..${MAX_PIVOT_DIMS} field paths.`
      );
    }
    if (!Array.isArray(pv.columns) || pv.columns.length > MAX_PIVOT_DIMS) {
      invalidQuery(
        `LiveQuerySpec pivot.columns must be an array of 0..${MAX_PIVOT_DIMS} field paths.`
      );
    }

    const rowSet = new Set<string>();

    for (const f of pv.rows) {
      validateRowField(f);
      if (rowSet.has(f)) {
        invalidQuery(`Duplicate pivot row field "${f}".`);
      }
      rowSet.add(f);
    }

    const colSet = new Set<string>();

    for (const f of pv.columns) {
      validateRowField(f);
      if (colSet.has(f)) {
        invalidQuery(`Duplicate pivot column field "${f}".`);
      }
      colSet.add(f);
    }

    const pivotMetricNames = validateMetricList(
      pv.aggregates,
      'pivot',
      validateRowField
    );

    const validateAxisOrderField = (field: string): void => {
      if (
        field !== 'key' &&
        field !== 'count' &&
        !pivotMetricNames.has(field)
      ) {
        invalidQuery(`Unknown pivot axis orderBy field "${field}".`);
      }
    };

    const rowOrderBy = normalizeSortList(
      pv.rowOrderBy,
      'pivot.rowOrderBy',
      validateAxisOrderField
    );
    const columnOrderBy = normalizeSortList(
      pv.columnOrderBy,
      'pivot.columnOrderBy',
      validateAxisOrderField
    );

    const rowLimit = pv.rowLimit ?? DEFAULT_PIVOT_ROW_LIMIT;
    const rowOffset = pv.rowOffset ?? 0;
    const columnLimit = pv.columnLimit ?? DEFAULT_PIVOT_COL_LIMIT;
    const columnOffset = pv.columnOffset ?? 0;
    const maxCells = pv.maxCells ?? DEFAULT_PIVOT_MAX_CELLS;

    assertIntRange(
      rowLimit,
      0,
      MAX_PIVOT_ROW_LIMIT,
      `LiveQuerySpec pivot.rowLimit must be an integer between 0 and ${MAX_PIVOT_ROW_LIMIT}.`
    );
    assertNonNegInt(
      rowOffset,
      'LiveQuerySpec pivot.rowOffset must be a non-negative integer.'
    );
    assertIntRange(
      columnLimit,
      0,
      MAX_PIVOT_COL_LIMIT,
      `LiveQuerySpec pivot.columnLimit must be an integer between 0 and ${MAX_PIVOT_COL_LIMIT}.`
    );
    assertNonNegInt(
      columnOffset,
      'LiveQuerySpec pivot.columnOffset must be a non-negative integer.'
    );
    assertIntRange(
      maxCells,
      1,
      MAX_PIVOT_MAX_CELLS,
      `LiveQuerySpec pivot.maxCells must be an integer between 1 and ${MAX_PIVOT_MAX_CELLS}.`
    );
    if (pv.rowSubtotals !== undefined && typeof pv.rowSubtotals !== 'boolean') {
      invalidQuery('LiveQuerySpec pivot.rowSubtotals must be a boolean.');
    }
    if (
      pv.columnSubtotals !== undefined &&
      typeof pv.columnSubtotals !== 'boolean'
    ) {
      invalidQuery('LiveQuerySpec pivot.columnSubtotals must be a boolean.');
    }

    normalizedPivot = Object.freeze({
      aggregates: pv.aggregates,
      columnLimit,
      columnOffset,
      columnOrderBy,
      columns: Object.freeze([...pv.columns]),
      columnSubtotals: pv.columnSubtotals ?? true,
      maxCells,
      rowLimit,
      rowOffset,
      rowOrderBy,
      rows: Object.freeze([...pv.rows]),
      rowSubtotals: pv.rowSubtotals ?? true,
    });
  }

  // --- GroupedTopK (Kanban) stage ---
  let normalizedGroupedTopK: NormalizedGroupedTopKPlan | undefined;

  if (spec.groupedTopK !== undefined) {
    const gk = spec.groupedTopK;

    assertPlainObject(gk, 'LiveQuerySpec groupedTopK must be an object.');
    validateRowField(gk.groupBy);

    const groupOrderBy = normalizeSortList(
      gk.groupOrderBy,
      'groupedTopK.groupOrderBy',
      (field) => {
        if (field !== 'groupKey' && field !== 'count') {
          invalidQuery(
            `Invalid groupedTopK.groupOrderBy field "${field}". Expected "groupKey" or "count".`
          );
        }
      }
    );
    const laneOrderBy = normalizeSortList(
      gk.orderBy,
      'groupedTopK.orderBy',
      validateRowField
    );

    const maxGroups = gk.maxGroups ?? DEFAULT_MAX_GROUPS;
    const { perGroupLimit } = gk;
    const perGroupOffset = gk.perGroupOffset ?? 0;

    assertIntRange(
      maxGroups,
      1,
      MAX_GROUPED_TOPK_GROUPS,
      `LiveQuerySpec groupedTopK.maxGroups must be an integer between 1 and ${MAX_GROUPED_TOPK_GROUPS}.`
    );
    assertIntRange(
      perGroupLimit,
      0,
      MAX_PER_GROUP_LIMIT,
      `LiveQuerySpec groupedTopK.perGroupLimit must be an integer between 0 and ${MAX_PER_GROUP_LIMIT}.`
    );
    assertNonNegInt(
      perGroupOffset,
      'LiveQuerySpec groupedTopK.perGroupOffset must be a non-negative integer.'
    );

    normalizedGroupedTopK = Object.freeze({
      groupBy: gk.groupBy,
      groupOrderBy,
      maxGroups,
      orderBy: laneOrderBy,
      perGroupLimit,
      perGroupOffset,
    });
  }

  // --- Schedule (Gantt CPM) stage ---
  let normalizedSchedule: NormalizedSchedulePlan | undefined;

  if (spec.schedule !== undefined) {
    const sc = spec.schedule;

    assertPlainObject(sc, 'LiveQuerySpec schedule must be an object.');
    const hasDuration = sc.durationField !== undefined;
    const hasStartEnd =
      sc.startField !== undefined && sc.endField !== undefined;

    if (!hasDuration && !hasStartEnd) {
      invalidQuery(
        'LiveQuerySpec schedule requires durationField or both startField and endField.'
      );
    }
    if (sc.idField !== undefined) validateRowField(sc.idField);
    if (sc.durationField !== undefined) validateRowField(sc.durationField);
    if (sc.startField !== undefined) validateRowField(sc.startField);
    if (sc.endField !== undefined) validateRowField(sc.endField);
    if (sc.minStartField !== undefined) validateRowField(sc.minStartField);
    if (sc.maxFinishField !== undefined) validateRowField(sc.maxFinishField);
    if (sc.dependenciesField !== undefined) {
      validateRowField(sc.dependenciesField);
    }
    if (
      sc.projectDeadline !== undefined &&
      (typeof sc.projectDeadline !== 'number' ||
        !Number.isFinite(sc.projectDeadline))
    ) {
      invalidQuery(
        'LiveQuerySpec schedule.projectDeadline must be a finite number.'
      );
    }
    if (
      sc.epsilon !== undefined &&
      (typeof sc.epsilon !== 'number' ||
        !Number.isFinite(sc.epsilon) ||
        sc.epsilon < 0)
    ) {
      invalidQuery(
        'LiveQuerySpec schedule.epsilon must be a finite non-negative number.'
      );
    }

    normalizedSchedule = Object.freeze({
      dependenciesField: sc.dependenciesField,
      durationField: sc.durationField,
      endField: sc.endField,
      epsilon: sc.epsilon,
      idField: sc.idField,
      maxFinishField: sc.maxFinishField,
      minStartField: sc.minStartField,
      projectDeadline: sc.projectDeadline,
      startField: sc.startField,
    });
  }

  // --- Project stage ---
  let normalizedProject: Readonly<Record<string, string>> | undefined;

  if (spec.project !== undefined) {
    assertPlainObject(
      spec.project,
      'LiveQuerySpec project must be a record mapping output keys to field paths.'
    );
    const keys = Object.keys(spec.project).sort(compareCodePoints);

    if (keys.length === 0) {
      invalidQuery('LiveQuerySpec project requires at least one output field.');
    }
    const clean: Record<string, string> = {};

    for (const key of keys) {
      if (!SAFE_METRIC_AS_PATTERN.test(key) || RESERVED_JOIN_ALIASES.has(key)) {
        invalidQuery(`Invalid project output key "${key}".`);
      }
      const sourcePath = spec.project[key];

      validateRowField(sourcePath);
      clean[key] = sourcePath;
    }
    normalizedProject = Object.freeze(clean);
  }

  // --- Top-level orderBy, limit, offset ---
  const orderBy = normalizeSortList(spec.orderBy, 'orderBy', (field) => {
    if (normalizedAggregate !== undefined) {
      if (
        field !== 'count' &&
        field !== 'groupingMask' &&
        !aggMetricNames.has(field) &&
        !aggGroupBySet.has(field)
      ) {
        invalidQuery(`Unknown aggregate orderBy field "${field}".`);
      }
    } else {
      validateRowField(field);
    }
  });

  const limit = spec.limit ?? DEFAULT_LIVE_LIMIT;
  const offset = spec.offset ?? 0;

  assertIntRange(
    limit,
    0,
    MAX_LIVE_LIMIT,
    `LiveQuerySpec limit must be an integer between 0 and ${MAX_LIVE_LIMIT}.`
  );
  assertNonNegInt(
    offset,
    'LiveQuerySpec offset must be a non-negative integer.'
  );

  const sourceMap = new Map<LiveSourceKey, NormalizedSourceRef>();
  const baseRef = normalizeSourceKeyRef(spec.from);

  sourceMap.set(encodeSourceKey(baseRef), baseRef);
  for (const join of joins) {
    const ref = normalizeSourceKeyRef(join.right);

    sourceMap.set(encodeSourceKey(ref), ref);
  }

  const sensitivityLattice =
    spec.sensitivityLattice ??
    sensitivityDefaults?.lattice ??
    DEFAULT_SENSITIVITY_LATTICE;
  const clearances: SensitivityLabel[] = [];

  if (sensitivityDefaults?.clearance !== undefined) {
    try {
      clearances.push(
        sensitivityLattice.normalize(sensitivityDefaults.clearance)
      );
    } catch {
      invalidQuery('Invalid store-level sensitivity clearance.');
    }
  }
  if (spec.clearance !== undefined) {
    try {
      clearances.push(sensitivityLattice.normalize(spec.clearance));
    } catch {
      invalidQuery('Invalid LiveQuerySpec sensitivity clearance.');
    }
  }

  const canonicalKey = canonicalJsonSerialize({
    aggregate:
      normalizedAggregate !== undefined
        ? {
            aggregates: normalizedAggregate.aggregates,
            groupBy: normalizedAggregate.groupBy,
            groupingMasks: normalizedAggregate.groupingMasks,
          }
        : null,
    clearances,
    from:
      spec.from.kind === 'docs'
        ? { kind: 'docs', where: canonicalShapeKey(spec.from.where) }
        : {
            docId: spec.from.docId ?? null,
            kind: 'records',
            recordSet: spec.from.recordSet,
            where: spec.from.where ?? null,
          },
    groupedTopK: normalizedGroupedTopK ?? null,
    interval: normalizedInterval ?? null,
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
    pivot: normalizedPivot ?? null,
    project: normalizedProject ?? null,
    schedule: normalizedSchedule ?? null,
    sensitivityLattice:
      clearances.length > 0 ? sensitivityLattice.fingerprint : null,
    where: spec.where ?? null,
  });

  return {
    aggregate: normalizedAggregate,
    canonicalKey,
    clearances: Object.freeze(clearances),
    from: spec.from,
    groupedTopK: normalizedGroupedTopK,
    interval: normalizedInterval,
    joins,
    limit,
    offset,
    orderBy,
    pivot: normalizedPivot,
    project: normalizedProject,
    requiredSources: [...sourceMap.values()],
    schedule: normalizedSchedule,
    sensitivityLattice,
    where: spec.where,
  };
};
