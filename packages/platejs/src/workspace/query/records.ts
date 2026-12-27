import type { QueryRecordRow, RecordFilter } from './types';

function lookupRecordRowField(
  row: QueryRecordRow,
  field: string
): { readonly present: boolean; readonly value: unknown } {
  if (field === 'docId') return { present: true, value: row.docId };
  if (field === 'recordSet') return { present: true, value: row.recordSet };
  if (field === 'recordId' || field === 'id') {
    return { present: true, value: row.recordId };
  }
  const path = field.startsWith('data.') ? field.slice('data.'.length) : field;
  const segs = path.split('.');
  let cur: unknown = row.data;
  for (const seg of segs) {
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
      if (!present) return false;
      return filter.values.some((candidate) => candidate === value);
    }
    case 'contains': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (!present) return false;
      if (Array.isArray(value)) {
        return value.some((item) => item === filter.value);
      }
      if (typeof value === 'string' && typeof filter.value === 'string') {
        return value.includes(filter.value);
      }
      return false;
    }
    default: {
      return false;
    }
  }
}
