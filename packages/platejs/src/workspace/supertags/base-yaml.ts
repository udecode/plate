import { utf8ByteLength } from '../values';
import { parseScalarLiteral } from './extract';
import {
  type SupertagScalarValue,
  isForbiddenPropertyKey,
  normalizePropertyKey,
  normalizeSupertagId,
} from './schema-types';

/** Allowed supertag base filter op values ('contains' | 'eq' | 'exists' | 'gt' | 'gte' (9 variants)) in the workspace supertags schema, migration, and query engine. */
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

/** Union of 3 supertag base filter clause shapes in the workspace supertags schema, migration, and query engine. */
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

/** Interface defining supertag base view spec in the workspace supertags schema, migration, and query engine. */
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

const VALID_FILTER_OPS = new Set<SupertagBaseFilterOp>([
  'contains',
  'eq',
  'exists',
  'gt',
  'gte',
  'in',
  'lt',
  'lte',
  'neq',
]);

const VALID_VIEW_TYPES = new Set<SupertagBaseViewSpec['viewType']>([
  'board',
  'cards',
  'table',
]);

const ALLOWED_BASE_TOP_KEYS = new Set<string>([
  'columns',
  'filterTag',
  'filters',
  'groupBy',
  'limit',
  'name',
  'order',
  'sort',
  'type',
  'viewType',
  'views',
]);

const SHORTHAND_OP_MAP: Readonly<
  Record<string, 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq'>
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

const parseFilterShorthand = (raw: string): SupertagBaseFilterClause | null => {
  const trimmed = raw.trim();
  const existsMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s+exists$/i.exec(
    trimmed
  );
  if (existsMatch) {
    const field = normalizePropertyKey(existsMatch[1] ?? '');
    return field ? { field, op: 'exists' } : null;
  }
  const inMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s+in\s+(\[.*\])$/i.exec(
    trimmed
  );
  if (inMatch) {
    const field = normalizePropertyKey(inMatch[1] ?? '');
    if (!field) return null;
    const rawList = (inMatch[2] ?? '').slice(1, -1).trim();
    const values =
      rawList.length === 0
        ? []
        : rawList.split(',').map((item) => parseScalarLiteral(item));
    return { field, op: 'in', values };
  }
  const cmpMatch =
    /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s*(==|=|!=|>=|<=|>|<|contains)\s*(.+)$/i.exec(
      trimmed
    );
  if (!cmpMatch) return null;
  const field = normalizePropertyKey(cmpMatch[1] ?? '');
  if (!field) return null;
  const op = SHORTHAND_OP_MAP[(cmpMatch[2] ?? '').toLowerCase()];
  if (!op) return null;
  return {
    field,
    op,
    value: parseScalarLiteral(cmpMatch[3] ?? ''),
  };
};

/** Evaluates parse supertag base yaml in the workspace supertags schema, migration, and query engine. */
export const parseSupertagBaseYaml = (
  yaml: string
): Readonly<{
  error?: string;
  ok: boolean;
  spec?: SupertagBaseViewSpec;
  views?: readonly SupertagBaseViewSpec[];
}> => {
  if (typeof yaml !== 'string' || yaml.trim().length === 0) {
    return { error: 'Empty .base YAML input.', ok: false };
  }
  if (utf8ByteLength(yaml) > 32_768) {
    return { error: '.base YAML exceeds 32 KB limit.', ok: false };
  }

  const lines = yaml.replaceAll('\r\n', '\n').split('\n');
  let name = 'Untitled View';
  let viewType: SupertagBaseViewSpec['viewType'] = 'table';
  let filterTag: string | undefined;
  let columns: string[] = [];
  const filters: SupertagBaseFilterClause[] = [];
  let sort: Readonly<{ direction: 'asc' | 'desc'; field: string }> | undefined;
  let groupBy: string | undefined;
  let limit: number | undefined;
  const multiViews: SupertagBaseViewSpec[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^\s/.test(rawLine)) {
      return { error: `Unexpected indentation at line ${i + 1}.`, ok: false };
    }
    const colon = rawLine.indexOf(':');
    if (colon <= 0) {
      return { error: `Invalid YAML line ${i + 1}.`, ok: false };
    }
    const key = rawLine.slice(0, colon).trim();
    if (isForbiddenPropertyKey(key) || !ALLOWED_BASE_TOP_KEYS.has(key)) {
      return {
        error: `Unsupported or forbidden .base key "${key}".`,
        ok: false,
      };
    }
    const rest = rawLine.slice(colon + 1).trim();
    if (rest.startsWith('&') || rest.startsWith('*') || rest.startsWith('!')) {
      return {
        error: 'YAML anchors/aliases/tags are forbidden in .base.',
        ok: false,
      };
    }

    if (key === 'name') {
      const parsed = parseScalarLiteral(rest);
      name = parsed === null ? 'Untitled View' : String(parsed);
    } else if (key === 'viewType' || key === 'type') {
      const rawType = String(parseScalarLiteral(rest) ?? '').toLowerCase();
      if (!VALID_VIEW_TYPES.has(rawType as SupertagBaseViewSpec['viewType'])) {
        return { error: `Unsupported viewType "${rawType}".`, ok: false };
      }
      viewType = rawType as SupertagBaseViewSpec['viewType'];
    } else if (key === 'filterTag') {
      const normalized = normalizeSupertagId(
        String(parseScalarLiteral(rest) ?? '')
      );
      if (!normalized) {
        return { error: `Invalid filterTag "${rest}".`, ok: false };
      }
      filterTag = normalized;
    } else if (key === 'groupBy') {
      const normalized = normalizePropertyKey(
        String(parseScalarLiteral(rest) ?? '')
      );
      if (!normalized) {
        return { error: `Invalid groupBy field "${rest}".`, ok: false };
      }
      groupBy = normalized;
    } else if (key === 'limit') {
      const n = Number(parseScalarLiteral(rest));
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        return {
          error: `Invalid limit "${rest}" (expected integer 1..500).`,
          ok: false,
        };
      }
      limit = n;
    } else if (key === 'columns' || key === 'order') {
      const nextCols: string[] = [];
      if (rest.startsWith('[') && rest.endsWith(']')) {
        const list = parseScalarLiteral(rest);
        if (Array.isArray(list)) {
          for (const item of list) {
            const col = normalizePropertyKey(item);
            if (!col) {
              return { error: `Invalid column key "${item}".`, ok: false };
            }
            nextCols.push(col);
          }
        }
      } else if (rest.length === 0) {
        let j = i + 1;
        while (j < lines.length && /^\s+-\s+/.test(lines[j])) {
          const item = String(
            parseScalarLiteral(lines[j].replace(/^\s+-\s+/, '')) ?? ''
          );
          const col = normalizePropertyKey(item);
          if (!col) {
            return { error: `Invalid column key "${item}".`, ok: false };
          }
          nextCols.push(col);
          j += 1;
        }
        i = j - 1;
      }
      columns = nextCols;
    } else if (key === 'sort') {
      if (rest.length > 0) {
        const parts = String(parseScalarLiteral(rest) ?? '')
          .trim()
          .split(/\s+/);
        const field = normalizePropertyKey(parts[0] ?? '');
        const dir = (parts[1] ?? 'asc').toLowerCase();
        if (!field || (dir !== 'asc' && dir !== 'desc')) {
          return { error: `Invalid sort "${rest}".`, ok: false };
        }
        sort = { direction: dir, field };
      } else {
        let sortField = '';
        let sortDir: 'asc' | 'desc' = 'asc';
        let j = i + 1;
        while (j < lines.length && /^\s+/.test(lines[j])) {
          const sub = lines[j].trim();
          const sc = sub.indexOf(':');
          if (sc > 0) {
            const sk = sub.slice(0, sc).trim();
            const sv = String(parseScalarLiteral(sub.slice(sc + 1)) ?? '');
            if (sk === 'field' || sk === 'property') {
              sortField = normalizePropertyKey(sv);
            } else if (sk === 'direction') {
              if (sv !== 'asc' && sv !== 'desc') {
                return { error: `Invalid sort direction "${sv}".`, ok: false };
              }
              sortDir = sv;
            }
          }
          j += 1;
        }
        if (!sortField) return { error: 'Missing sort field.', ok: false };
        sort = { direction: sortDir, field: sortField };
        i = j - 1;
      }
    } else if (key === 'filters') {
      let j = i + 1;
      while (j < lines.length && /^\s+/.test(lines[j])) {
        const sub = lines[j].trim();
        if (sub.length === 0 || sub.startsWith('#')) {
          j += 1;
          continue;
        }
        if (sub.startsWith('- ')) {
          const expr = sub.slice(2).trim();
          if (expr.includes(':')) {
            let fField = '';
            let fOp: SupertagBaseFilterOp | '' = '';
            let fValue: SupertagScalarValue = null;
            let fValues: SupertagScalarValue[] | undefined;
            const consumePair = (pairLine: string): boolean => {
              const pc = pairLine.indexOf(':');
              if (pc <= 0) return false;
              const pk = pairLine.slice(0, pc).trim();
              const pv = pairLine.slice(pc + 1).trim();
              if (pk === 'field') {
                fField = normalizePropertyKey(
                  String(parseScalarLiteral(pv) ?? '')
                );
              } else if (pk === 'op') {
                const opCand = String(parseScalarLiteral(pv) ?? '');
                if (VALID_FILTER_OPS.has(opCand as SupertagBaseFilterOp)) {
                  fOp = opCand as SupertagBaseFilterOp;
                }
              } else if (pk === 'value') {
                fValue = parseScalarLiteral(pv);
              } else if (
                pk === 'values' &&
                pv.startsWith('[') &&
                pv.endsWith(']')
              ) {
                const inner = pv.slice(1, -1).trim();
                fValues =
                  inner.length === 0
                    ? []
                    : inner.split(',').map((item) => parseScalarLiteral(item));
              }
              return true;
            };
            consumePair(expr);
            let k = j + 1;
            while (
              k < lines.length &&
              /^\s{4,}/.test(lines[k]) &&
              !lines[k].trim().startsWith('- ')
            ) {
              consumePair(lines[k].trim());
              k += 1;
            }
            if (!fField || !fOp) {
              return {
                error: `Malformed structured filter at line ${j + 1}.`,
                ok: false,
              };
            }
            if (fOp === 'exists') filters.push({ field: fField, op: 'exists' });
            else if (fOp === 'in') {
              filters.push({
                field: fField,
                op: 'in',
                values: fValues ?? (Array.isArray(fValue) ? fValue : [fValue]),
              });
            } else {
              filters.push({ field: fField, op: fOp, value: fValue });
            }
            j = k;
            continue;
          }
          const parsedClause = parseFilterShorthand(
            String(parseScalarLiteral(expr) ?? expr)
          );
          if (!parsedClause) {
            return { error: `Invalid filter expression "${expr}".`, ok: false };
          }
          filters.push(parsedClause);
        }
        j += 1;
      }
      i = j - 1;
    } else if (key === 'views') {
      // Obsidian multi-view subset (`views:` list of view specs)
      let j = i + 1;
      let currentBlock: string[] = [];
      const flushBlock = (): string | null => {
        if (currentBlock.length === 0) return null;
        const subParsed = parseSupertagBaseYaml(currentBlock.join('\n'));
        if (!subParsed.ok || !subParsed.spec) {
          return subParsed.error ?? 'Invalid nested view in views[].';
        }
        multiViews.push(subParsed.spec);
        currentBlock = [];
        return null;
      };
      while (j < lines.length && /^\s+/.test(lines[j])) {
        const sub = lines[j];
        if (/^\s{2}-\s+/.test(sub)) {
          const err = flushBlock();
          if (err) return { error: err, ok: false };
          currentBlock.push(sub.replace(/^\s{2}-\s+/, ''));
        } else {
          currentBlock.push(sub.replace(/^\s{4}/, ''));
        }
        j += 1;
      }
      const err = flushBlock();
      if (err) return { error: err, ok: false };
      i = j - 1;
    }

    i += 1;
  }

  if (multiViews.length > 0) {
    const mergedViews = multiViews.map((v) => ({
      ...v,
      ...(filterTag && !v.filterTag ? { filterTag } : {}),
      filters: [...filters, ...v.filters],
    }));
    return { ok: true, spec: mergedViews[0], views: mergedViews };
  }

  const spec: SupertagBaseViewSpec = {
    columns,
    ...(filterTag ? { filterTag } : {}),
    filters,
    ...(groupBy ? { groupBy } : {}),
    ...(limit !== undefined ? { limit } : {}),
    name,
    ...(sort ? { sort } : {}),
    viewType,
  };
  return { ok: true, spec, views: [spec] };
};
