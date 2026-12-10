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
  'joins',
  'limit',
  'offset',
  'orderBy',
  'project',
  'sensitivityLattice',
  'where',
]);
const MAX_JOINS = 4;
const DEFAULT_LIVE_LIMIT = 200;
const MAX_LIVE_LIMIT = 10_000;
const DEFAULT_AGGREGATE_MAX_GROUPS = 100_000;
const MAX_AGGREGATE_MAX_GROUPS = 1_000_000;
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

export const validateMetricList = (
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
  readonly maxGroups: number;
}

export interface NormalizedLiveQueryPlan {
  readonly aggregate: NormalizedAggregatePlan | undefined;
  readonly canonicalKey: string;
  readonly clearances: readonly SensitivityLabel[];
  readonly from: LiveQuerySourceSpec;
  readonly joins: readonly LiveQueryJoinSpec[];
  readonly limit: number;
  readonly offset: number;
  readonly orderBy: ReadonlyArray<Required<QuerySortSpec>>;
  readonly project: Readonly<Record<string, string>> | undefined;
  readonly requiredSources: readonly NormalizedSourceRef[];
  readonly sensitivityLattice: SensitivityLattice;
  readonly where: RecordFilter | undefined;
}

/** Optional store-level default clearance and sensitivity lattice enforced on every live query. */
export type LiveQuerySensitivityDefaults = Readonly<{
  clearance?: SensitivityLabel;
  labelProperty?: string;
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

  if (spec.project !== undefined && spec.aggregate !== undefined) {
    invalidQuery('LiveQuerySpec cannot combine "project" with "aggregate".');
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
    const maxGroups = agg.maxGroups ?? DEFAULT_AGGREGATE_MAX_GROUPS;

    assertIntRange(
      maxGroups,
      1,
      MAX_AGGREGATE_MAX_GROUPS,
      `LiveQuerySpec aggregate.maxGroups must be an integer between 1 and ${MAX_AGGREGATE_MAX_GROUPS}.`
    );

    normalizedAggregate = Object.freeze({
      aggregates: agg.aggregates,
      groupBy,
      grouping: agg.grouping,
      groupingMasks,
      maxGroups,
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
            maxGroups: normalizedAggregate.maxGroups,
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
    sensitivityLattice: sensitivityLattice.fingerprint,
    where: spec.where ?? null,
  });

  return {
    aggregate: normalizedAggregate,
    canonicalKey,
    clearances: Object.freeze(clearances),
    from: spec.from,
    joins,
    limit,
    offset,
    orderBy,
    project: normalizedProject,
    requiredSources: [...sourceMap.values()],
    sensitivityLattice,
    where: spec.where,
  };
};
