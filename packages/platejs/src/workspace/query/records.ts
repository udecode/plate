import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import { type DocId, parseDocId } from '../types';
import {
  type QueryStoreReadContext,
  paginateItems,
  parseOffsetCursor,
  parseOptionalLimit,
} from './docs';
import {
  isRowCleared,
  parseJsonObject,
  parseStoredSensitivity,
  resolveEffectiveSecurity,
} from './sql-security';
import { buildOrderBySql, compileWhereFilter } from './sql-where';
import type {
  QueryRecordRow,
  QuerySortSpec,
  RecordAggregateGroup,
  RecordAggregateMetricSpec,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordFilter,
  RecordQueryPage,
  RecordQuerySpec,
  SqliteValue,
} from './types';

function lookupRecordRowField(
  row: QueryRecordRow,
  field: string,
  requireDataPrefix = false
): { readonly present: boolean; readonly value: unknown } {
  if (field === 'docId') return { present: true, value: row.docId };
  if (field === 'recordSet') return { present: true, value: row.recordSet };
  if (field === 'recordId' || field === 'id') {
    return { present: true, value: row.recordId };
  }
  if (requireDataPrefix && !field.startsWith('data.')) {
    return { present: false, value: undefined };
  }
  const path = field.startsWith('data.') ? field.slice('data.'.length) : field;
  let cur: unknown = row.data;
  for (const seg of path.split('.')) {
    if (
      !cur ||
      typeof cur !== 'object' ||
      Array.isArray(cur) ||
      !Object.hasOwn(cur, seg)
    ) {
      return { present: false, value: undefined };
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return { present: cur !== undefined, value: cur };
}

/** Evaluates a `RecordFilter` over a `QueryRecordRow` in memory with 2-valued SQLite parity. */
export function evaluateRecordFilter(
  row: QueryRecordRow,
  filter: RecordFilter
): boolean {
  switch (filter.op) {
    case 'and': {
      return filter.filters.every((child) => evaluateRecordFilter(row, child));
    }
    case 'or': {
      return filter.filters.some((child) => evaluateRecordFilter(row, child));
    }
    case 'not': {
      return !evaluateRecordFilter(row, filter.filter);
    }
    case 'exists': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      const exists = present && value !== null && value !== undefined;
      return filter.value === false ? !exists : exists;
    }
    case 'eq': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (filter.value === null) return !present || value === null;
      return present && value === filter.value;
    }
    case 'neq': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (filter.value === null) return present && value !== null;
      return present && value !== null && value !== filter.value;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (!present || value === null || filter.value === null) return false;
      if (typeof value !== typeof filter.value) return false;
      if (typeof value !== 'number' && typeof value !== 'string') return false;
      const rhs = filter.value as number | string;
      if (filter.op === 'gt') return value > rhs;
      if (filter.op === 'gte') return value >= rhs;
      if (filter.op === 'lt') return value < rhs;
      return value <= rhs;
    }
    case 'in': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      return present && filter.values.includes(value);
    }
    case 'contains': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (!present) return false;
      if (Array.isArray(value)) return value.includes(filter.value);
      return (
        typeof value === 'string' &&
        typeof filter.value === 'string' &&
        value.includes(filter.value)
      );
    }
    default: {
      return false;
    }
  }
}

async function queryFilteredRecordRows(
  ctx: QueryStoreReadContext,
  spec: {
    readonly clearance?: SensitivityLabel;
    readonly docId?: DocId;
    readonly orderBy?: readonly QuerySortSpec[];
    readonly recordSet?: string;
    readonly sensitivityLattice?: SensitivityLattice;
    readonly where?: RecordFilter;
  }
): Promise<QueryRecordRow[]> {
  const { clearance, effLattice } = resolveEffectiveSecurity(
    ctx.lattice,
    ctx.storeClearance,
    spec.sensitivityLattice,
    spec.clearance
  );
  const params: SqliteValue[] = [];
  const clauses: string[] = [];
  if (spec.recordSet !== undefined) {
    clauses.push('r.record_set = ?');
    params.push(spec.recordSet);
  }
  if (spec.docId !== undefined) {
    clauses.push('r.doc_id = ?');
    params.push(spec.docId);
  }
  clauses.push(
    compileWhereFilter(
      spec.where,
      'r',
      ctx.recordGenColByPath,
      params,
      0,
      'records'
    )
  );
  const orderSql = buildOrderBySql(
    spec.orderBy,
    'r',
    ctx.recordGenColByPath,
    'r.doc_id ASC, r.record_set ASC, r.record_id ASC',
    false,
    'records'
  );
  const rawRows = await ctx.driver.query<{
    readonly data_json: SqliteValue;
    readonly doc_id: SqliteValue;
    readonly record_id: SqliteValue;
    readonly record_set: SqliteValue;
    readonly sensitivity_json: SqliteValue;
  }>(
    `SELECT r.doc_id, r.record_set, r.record_id, r.data_json, r.sensitivity_json FROM ${ctx.recordsTable} r WHERE ${clauses.join(' AND ')} ORDER BY ${orderSql}`,
    params
  );
  const out: QueryRecordRow[] = [];
  for (const raw of rawRows) {
    if (
      typeof raw.doc_id !== 'string' ||
      typeof raw.record_set !== 'string' ||
      typeof raw.record_id !== 'string'
    ) {
      continue;
    }
    const parsedSens = parseStoredSensitivity(raw.sensitivity_json, effLattice);
    if (!isRowCleared(parsedSens, clearance, effLattice)) continue;
    out.push({
      data: parseJsonObject(raw.data_json),
      docId: (parseDocId(raw.doc_id) ?? raw.doc_id) as DocId,
      recordId: raw.record_id,
      recordSet: raw.record_set,
      ...(parsedSens.sensitivity
        ? { sensitivity: parsedSens.sensitivity }
        : {}),
    });
  }
  return out;
}

function computeAggregateMetric(
  metric: RecordAggregateMetricSpec,
  rows: readonly QueryRecordRow[]
): unknown {
  const values = metric.field
    ? rows
        .map((r) => lookupRecordRowField(r, metric.field as string, true).value)
        .filter((v) => v !== undefined && v !== null)
    : rows;
  if (metric.fn === 'count') return values.length;
  if (metric.fn === 'countDistinct') {
    return new Set(values.map((v) => JSON.stringify(v))).size;
  }
  if (metric.fn === 'sum' || metric.fn === 'avg') {
    const nums = values.filter(
      (v): v is number => typeof v === 'number' && Number.isFinite(v)
    );
    if (nums.length === 0) return metric.fn === 'sum' ? 0 : null;
    const sum = nums.reduce((a, b) => a + b, 0);
    return metric.fn === 'sum' ? sum : sum / nums.length;
  }
  if (values.length === 0) return null;
  const pickMin = metric.fn === 'min';
  return values.reduce((best, cur) =>
    pickMin
      ? (cur as number | string) < (best as number | string)
        ? cur
        : best
      : (cur as number | string) > (best as number | string)
        ? cur
        : best
  );
}

export async function queryRecordsImpl(
  ctx: QueryStoreReadContext,
  spec: RecordQuerySpec = {}
): Promise<RecordQueryPage> {
  const visible = await queryFilteredRecordRows(ctx, spec);
  return paginateItems(
    visible,
    parseOffsetCursor(spec.cursor),
    parseOptionalLimit(spec.limit),
    spec.includeTotal
  );
}

export async function aggregateRecordsImpl(
  ctx: QueryStoreReadContext,
  spec: RecordAggregateSpec
): Promise<RecordAggregateResult> {
  const rows = await queryFilteredRecordRows(ctx, spec);
  if (rows.length === 0) return { groups: [] };
  const groupBy = spec.groupBy ?? [];
  const buckets = new Map<
    string,
    {
      readonly groupKeys: unknown[];
      readonly missingMask: number;
      readonly rows: QueryRecordRow[];
    }
  >();
  for (const row of rows) {
    const groupKeys: unknown[] = [];
    let missingMask = 0;
    for (let i = 0; i < groupBy.length; i += 1) {
      const val = lookupRecordRowField(row, groupBy[i], true).value;
      if (val === undefined) {
        missingMask |= 1 << i;
        groupKeys.push(null);
      } else {
        groupKeys.push(val);
      }
    }
    const key = JSON.stringify(groupKeys);
    const existing = buckets.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      buckets.set(key, { groupKeys, missingMask, rows: [row] });
    }
  }

  const groups: RecordAggregateGroup[] = [];
  for (const [key, bucket] of buckets) {
    const metrics: Record<string, unknown> = {};
    for (const metric of spec.aggregates) {
      metrics[metric.as] = computeAggregateMetric(metric, bucket.rows);
    }
    groups.push({
      count: bucket.rows.length,
      groupKeys: bucket.groupKeys,
      groupingMask: 0,
      key,
      metrics,
      missingMask: bucket.missingMask,
    });
  }
  const limit = parseOptionalLimit(spec.limit);
  return { groups: limit !== undefined ? groups.slice(0, limit) : groups };
}
