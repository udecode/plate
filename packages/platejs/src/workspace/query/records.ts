import { type DocId, evaluateFilter, readPath } from '../types';
import { type QueryStore, parseCount, parseCursor, readPage } from './docs';
import type { StoreTables } from './sql-schema';
import {
  parseJsonObject,
  readVisibleLabel,
  resolveClearance,
} from './sql-security';
import { compileOrderBy, compileWhere } from './sql-where';
import type {
  QueryRecordRow,
  RecordAggregateMetricSpec,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordFilter,
  RecordQueryPage,
  RecordQuerySpec,
  SqliteValue,
} from './types';

/** Every field of the data starts with `data.`, unless `isLoose` lets a filter leave that out. */
function readRecordField(
  row: QueryRecordRow,
  field: string,
  isLoose = false
): unknown {
  if (field === 'docId' || field === 'recordSet') return row[field];
  if (field === 'recordId' || field === 'id') return row.recordId;
  if (field.startsWith('data.')) return readPath(row, field);
  return isLoose ? readPath(row.data, field) : undefined;
}

/** Evaluates a `RecordFilter` over a `QueryRecordRow` in memory with 2-valued SQLite parity. */
export function evaluateRecordFilter(
  row: QueryRecordRow,
  filter: RecordFilter
): boolean {
  return evaluateFilter(filter, (field) => readRecordField(row, field, true));
}

/** The label of a record and that of its document now, because a document can get a stricter one and keep its records. */
export const recordLabels = ({ docs }: StoreTables) =>
  `r.sensitivity_json, (SELECT d.sensitivity_json FROM ${docs} d WHERE d.doc_id = r.doc_id) AS doc_sensitivity_json`;

export async function queryRecords(
  store: QueryStore,
  spec: RecordQuerySpec = {}
): Promise<RecordQueryPage> {
  const clearance = resolveClearance(store, spec);
  const { driver, lattice, records, tables } = store;
  const params: SqliteValue[] = [];
  const clauses = [compileWhere(records, spec.where, params)];
  for (const field of ['recordSet', 'docId'] as const) {
    const value = spec[field];
    if (value === undefined) continue;
    clauses.push(compileWhere(records, { field, op: 'eq', value }, params));
  }
  return readPage<QueryRecordRow>(
    driver,
    {
      columns: `r.doc_id, r.record_set, r.record_id, r.data_json, ${recordLabels(tables)}`,
      from: `${tables.records} r WHERE ${clauses.join(' AND ')}`,
      fromParams: params,
      hidesRows: clearance !== undefined,
      orderBy: compileOrderBy(records, spec.orderBy, records.tieBreak),
      read: (row) => {
        const label = readVisibleLabel(row, clearance, lattice);
        return (
          label && {
            data: parseJsonObject(row.data_json),
            docId: row.doc_id as DocId,
            recordId: row.record_id as string,
            recordSet: row.record_set as string,
            ...label,
          }
        );
      },
    },
    spec,
    parseCursor(spec.cursor)
  );
}

function computeMetric(
  { field, fn }: RecordAggregateMetricSpec,
  rows: readonly QueryRecordRow[]
): unknown {
  const values: readonly unknown[] = field
    ? rows
        .map((row) => readRecordField(row, field))
        .filter((value) => value !== undefined && value !== null)
    : rows;
  if (fn === 'count') return values.length;
  if (fn === 'countDistinct') {
    return new Set(values.map((value) => JSON.stringify(value))).size;
  }
  if (fn === 'sum' || fn === 'avg') {
    const numbers = values.filter(
      (value): value is number =>
        typeof value === 'number' && Number.isFinite(value)
    );
    const sum = numbers.reduce((a, b) => a + b, 0);
    if (fn === 'sum') return sum;
    return numbers.length === 0 ? null : sum / numbers.length;
  }
  if (values.length === 0) return null;
  return (values as ReadonlyArray<number | string>).reduce((best, value) =>
    (fn === 'min' ? value < best : value > best) ? value : best
  );
}

export async function aggregateRecords(
  store: QueryStore,
  spec: RecordAggregateSpec
): Promise<RecordAggregateResult> {
  const buckets = new Map<
    string,
    { readonly rows: QueryRecordRow[]; readonly values: readonly unknown[] }
  >();
  const limit = parseCount(spec.limit, 'limit');
  const { items } = await queryRecords(store, {
    ...spec,
    cursor: undefined,
    limit: undefined,
  });
  for (const row of items) {
    const values = (spec.groupBy ?? []).map((field) =>
      readRecordField(row, field)
    );
    // JSON has the same text for a missing value and for null, so both are in one group.
    const key = JSON.stringify(values);
    const bucket = buckets.get(key);
    if (bucket) bucket.rows.push(row);
    else buckets.set(key, { rows: [row], values });
  }
  const groups = [...buckets].map(([key, { rows, values }]) => ({
    count: rows.length,
    groupKeys: values.map((value) => value ?? null),
    groupingMask: 0,
    key,
    metrics: Object.fromEntries(
      spec.aggregates.map((metric) => [metric.as, computeMetric(metric, rows)])
    ),
    missingMask: values.reduce<number>(
      (mask, value, at) => (value === undefined ? mask | (1 << at) : mask),
      0
    ),
  }));
  return { groups: groups.slice(0, limit) };
}
