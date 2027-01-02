import { isRecord, utf8ByteLength } from '../../internal/engine-kit';
import { parseScalarLiteral, propertyValueOf, readYaml } from './extract';
import {
  type SupertagScalarValue,
  isScalarList,
  normalizePropertyKey,
  normalizeSupertagId,
} from './schema-types';

/** How a filter of a view compares. */
export type SupertagBaseFilterOp =
  | 'contains'
  | 'eq'
  | 'exists'
  | 'gt'
  | 'gte'
  | 'in'
  | 'lt'
  | 'lte'
  | 'neq';

/** One filter of a view. A document has to fit all of them. */
export type SupertagBaseFilterClause =
  | Readonly<{ field: string; op: 'exists' }>
  | Readonly<{
      field: string;
      op: 'in';
      values: readonly SupertagScalarValue[];
    }>
  | Readonly<{
      field: string;
      op: 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: SupertagScalarValue;
    }>;

/** A view from a `.base` file. */
export interface SupertagBaseViewSpec {
  readonly columns: readonly string[];
  readonly filterTag?: string;
  readonly filters: readonly SupertagBaseFilterClause[];
  readonly groupBy?: string;
  readonly limit?: number;
  readonly name: string;
  readonly sort?: Readonly<{ direction: 'asc' | 'desc'; field: string }>;
  readonly viewType: 'board' | 'cards' | 'table';
}

const MAX_BYTES = 32_768;
const MAX_ROWS = 500;
const COMPARISONS: Readonly<
  Record<string, Exclude<SupertagBaseFilterOp, 'exists' | 'in'>>
> = {
  '!=': 'neq',
  '<': 'lt',
  '<=': 'lte',
  '=': 'eq',
  '==': 'eq',
  '>': 'gt',
  '>=': 'gte',
  contains: 'contains',
};
const OPS = ['exists', 'in', ...Object.values(COMPARISONS)] as const;
/** `owner exists`, `status in [a, b]` or `amount != 1`. */
const SHORTHAND =
  /^([A-Za-z_][\w-]{0,63})(?:\s+(exists)|\s+in\s+\[(.*)\]|\s*(==|=|!=|>=|<=|>|<|contains)\s*(.+))$/i;

class BaseError extends Error {
  override readonly name = 'BaseError';
}
const fail = (message: string): never => {
  throw new BaseError(message);
};
const textOf = (raw: unknown) => String(propertyValueOf(raw) ?? '');
const fieldOf = (raw: unknown, what: string): string =>
  normalizePropertyKey(textOf(raw)) ||
  fail(`Invalid ${what} "${textOf(raw)}".`);

const readShorthand = (raw: string): SupertagBaseFilterClause => {
  const text = raw.trim();
  const [, name = '', exists, list, symbol = '', operand = ''] =
    SHORTHAND.exec(text) ?? [];
  const field = normalizePropertyKey(name);
  if (!field) return fail(`Invalid filter expression "${text}".`);
  if (exists) return { field, op: 'exists' };
  if (list === undefined) {
    const op = COMPARISONS[symbol.toLowerCase()];
    return { field, op, value: parseScalarLiteral(operand) };
  }
  const items = list.trim() ? list.split(',') : [];
  return { field, op: 'in', values: items.map(parseScalarLiteral) };
};
const readFilter = (raw: unknown): SupertagBaseFilterClause => {
  if (!isRecord(raw)) return readShorthand(textOf(raw));
  const field = fieldOf(raw.field, 'filter field');
  const op = OPS.find((name) => name === raw.op);
  if (!op) return fail(`Unsupported filter op "${textOf(raw.op)}".`);
  if (op === 'exists') return { field, op };
  const value = propertyValueOf(raw.value ?? null);
  if (value === undefined) return fail(`Invalid value for filter "${field}".`);
  if (op !== 'in') return { field, op, value };
  const values = Array.isArray(raw.values)
    ? raw.values.map((item) => propertyValueOf(item) ?? null)
    : isScalarList(value)
      ? value
      : [value];
  return { field, op, values };
};
const listOf = (raw: unknown, key: string): readonly unknown[] =>
  Array.isArray(raw) ? raw : raw === null ? [] : fail(`"${key}" is no list.`);
type Reader = (raw: unknown) => Partial<SupertagBaseViewSpec>;
const readColumns: Reader = (raw) => ({
  columns: listOf(raw, 'columns').map((item) => fieldOf(item, 'column key')),
});
const readViewType: Reader = (raw) => {
  const viewType = textOf(raw).toLowerCase();
  return viewType === 'board' || viewType === 'cards' || viewType === 'table'
    ? { viewType }
    : fail(`Unsupported viewType "${viewType}".`);
};
/** What each key of a view says about it. */
const READERS: Readonly<Record<string, Reader>> = {
  columns: readColumns,
  filterTag(raw) {
    const filterTag = normalizeSupertagId(textOf(raw));
    return filterTag
      ? { filterTag }
      : fail(`Invalid filterTag "${textOf(raw)}".`);
  },
  filters(raw) {
    // Bases writes `and:` over its list. Every filter of a view has to hold, so `or:` has no place here.
    const isAnd = isRecord(raw) && Object.keys(raw).join(',') === 'and';
    return {
      filters: listOf(isAnd ? raw.and : raw, 'filters').map(readFilter),
    };
  },
  groupBy: (raw) => ({ groupBy: fieldOf(raw, 'groupBy field') }),
  limit(raw) {
    const limit = Number(propertyValueOf(raw));
    return Number.isInteger(limit) && limit >= 1 && limit <= MAX_ROWS
      ? { limit }
      : fail(`Invalid limit "${textOf(raw)}" (expected integer 1..500).`);
  },
  name: (raw) => ({ name: textOf(raw) || 'Untitled View' }),
  order: readColumns,
  sort(raw) {
    const [name, side] = isRecord(raw)
      ? [raw.field ?? raw.property, raw.direction]
      : textOf(raw).trim().split(/\s+/);
    const field = fieldOf(name, 'sort field');
    const direction = textOf(side ?? 'asc').toLowerCase();
    return direction === 'asc' || direction === 'desc'
      ? { sort: { direction, field } }
      : fail(`Invalid sort direction "${direction}".`);
  },
  type: readViewType,
  viewType: readViewType,
};

/** Reads one map of the file. Its `filterTag` and its filters also hold for the `views` inside of it. */
const readViews = ({
  views,
  ...source
}: Readonly<Record<string, unknown>>): readonly SupertagBaseViewSpec[] => {
  const spec: SupertagBaseViewSpec = {
    columns: [],
    filters: [],
    name: 'Untitled View',
    viewType: 'table',
  };
  for (const [key, raw] of Object.entries(source)) {
    if (!Object.hasOwn(READERS, key)) {
      fail(`Unsupported or forbidden .base key "${key}".`);
    }
    Object.assign(spec, READERS[key](raw));
  }
  const nested = listOf(views ?? null, 'views').map((view) =>
    isRecord(view) ? readViews(view)[0] : fail('A view has to be a map.')
  );
  if (nested.length === 0) return [spec];
  const { filters, filterTag } = spec;
  return nested.map((view) => ({
    ...(filterTag ? { filterTag } : {}),
    ...view,
    filters: [...filters, ...view.filters],
  }));
};

/** Reads the views of a `.base` file. `spec` is the first one. */
export const parseSupertagBaseYaml = (
  yaml: string
): Readonly<{
  error?: string;
  ok: boolean;
  spec?: SupertagBaseViewSpec;
  views?: readonly SupertagBaseViewSpec[];
}> => {
  if (typeof yaml !== 'string' || yaml.trim() === '') {
    return { error: 'Empty .base YAML input.', ok: false };
  }
  if (utf8ByteLength(yaml) > MAX_BYTES) {
    return { error: '.base YAML exceeds 32 KB limit.', ok: false };
  }
  const data = readYaml(yaml);
  if (typeof data === 'string') {
    return { error: `Invalid .base YAML: ${data}.`, ok: false };
  }
  try {
    const views = readViews(data);
    return { ok: true, spec: views[0], views };
  } catch (error) {
    if (!(error instanceof BaseError)) throw error;
    return { error: error.message, ok: false };
  }
};
