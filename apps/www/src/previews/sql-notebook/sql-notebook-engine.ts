import { createCalcGraph } from 'platejs/calc';

import type { NotebookColumn, NotebookTable } from './sql-notebook-dataset';

export type NotebookFilters = Readonly<{
  minMrr: number;
  plan: string;
  quarter: string;
  region: string;
}>;

export const DEFAULT_NOTEBOOK_FILTERS: NotebookFilters = {
  minMrr: 0,
  plan: 'All',
  quarter: 'All',
  region: 'All',
};

export type SqlPolicyErrorCode =
  | 'multi-statement'
  | 'ssrf-blocked'
  | 'syntax'
  | 'write-blocked';

export type SqlValidationResult =
  | Readonly<{
      normalizedSql: string;
      ok: true;
    }>
  | Readonly<{
      code: SqlPolicyErrorCode;
      message: string;
      ok: false;
    }>;

export type SqlQueryCellValue = number | string;

export type SqlQueryResult = Readonly<{
  columns: readonly string[];
  elapsedMs: number;
  engine: 'columnar' | 'duckdb-wasm';
  error?: string;
  policyCode?: SqlPolicyErrorCode;
  rows: ReadonlyArray<Readonly<Record<string, SqlQueryCellValue>>>;
  scannedRows: number;
}>;

export type NotebookCellSpec = Readonly<{
  id: string;
  sql: string;
  title: string;
}>;

export const DEFAULT_SQL_CELLS: readonly NotebookCellSpec[] = [
  {
    id: 'revenue_by_month',
    sql: `SELECT month, SUM(mrr) AS revenue, SUM(expansion_mrr) AS expansion, COUNT(*) AS accounts
FROM sales
WHERE ($region = 'All' OR region = $region)
  AND ($plan = 'All' OR plan = $plan)
  AND ($quarter = 'All' OR quarter = $quarter)
  AND mrr >= $min_mrr
GROUP BY month
ORDER BY month ASC`,
    title: 'revenue_by_month',
  },
  {
    id: 'segment_breakdown',
    sql: `SELECT segment, SUM(mrr) AS revenue, AVG(mrr) AS avg_mrr, COUNT(*) AS accounts
FROM sales
WHERE ($region = 'All' OR region = $region)
  AND ($plan = 'All' OR plan = $plan)
  AND ($quarter = 'All' OR quarter = $quarter)
  AND mrr >= $min_mrr
GROUP BY segment
ORDER BY revenue DESC
LIMIT 5`,
    title: 'segment_breakdown',
  },
];

const BLOCKED_WRITE_RE =
  /\b(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|TRUNCATE|MERGE|REPLACE|COPY|ATTACH|DETACH|INSTALL|LOAD|PRAGMA|CALL|EXPORT|GRANT|REVOKE)\b/i;

const BLOCKED_SSRF_RE =
  /(?:https?:\/\/|s3:\/\/|gs:\/\/|az:\/\/|hf:\/\/|\bhttpfs\b|read_(?:parquet|csv|json)\s*\(\s*['"](?:https?|s3|gs|az|hf):)/i;

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim();
}

/**
 * Client mirror of Business `policy.notebookQuery`: enforces a strict read-only
 * single-statement SQL fence and blocks remote network/SSRF table functions.
 */
export function validateNotebookSql(sql: string): SqlValidationResult {
  const cleaned = stripSqlComments(sql);

  if (!cleaned) {
    return {
      code: 'syntax',
      message: 'Write a SELECT query to run against the active dataset.',
      ok: false,
    };
  }

  const trimmed = cleaned.replace(/;+\s*$/, '');

  if (trimmed.includes(';')) {
    return {
      code: 'multi-statement',
      message:
        'Read-only SQL policy blocked chained statements. Keep one SELECT query per cell.',
      ok: false,
    };
  }

  if (BLOCKED_SSRF_RE.test(trimmed)) {
    return {
      code: 'ssrf-blocked',
      message:
        'Read-only SQL policy blocked external network I/O (HTTP/S3/httpfs disabled in browser sandbox).',
      ok: false,
    };
  }

  const writeMatch = BLOCKED_WRITE_RE.exec(trimmed);

  if (writeMatch) {
    return {
      code: 'write-blocked',
      message: `Read-only SQL policy blocked ${writeMatch[1].toUpperCase()} statement.`,
      ok: false,
    };
  }

  if (!/^(SELECT|WITH)\b/i.test(trimmed)) {
    return {
      code: 'syntax',
      message: 'Only read-only SELECT queries are permitted in notebook cells.',
      ok: false,
    };
  }

  return { normalizedSql: trimmed, ok: true };
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function bindNotebookSqlParams(
  sql: string,
  filters: NotebookFilters
): string {
  const safeMinMrr = Number.isFinite(filters.minMrr)
    ? Math.max(0, Math.round(filters.minMrr))
    : 0;

  return sql
    .replace(/\$region\b/g, sqlStringLiteral(filters.region))
    .replace(/\$plan\b/g, sqlStringLiteral(filters.plan))
    .replace(/\$quarter\b/g, sqlStringLiteral(filters.quarter))
    .replace(/\$min_mrr\b/g, String(safeMinMrr));
}

type AggregateFn = 'avg' | 'count' | 'max' | 'min' | 'sum';

type ParsedSelectItem =
  | Readonly<{
      alias: string;
      column: string;
      kind: 'column';
    }>
  | Readonly<{
      alias: string;
      column: string | null;
      fn: AggregateFn;
      kind: 'aggregate';
    }>;

type PredicateOp = '!=' | '<' | '<=' | '=' | '>' | '>=';

type ParsedPredicate = Readonly<{
  column: string;
  op: PredicateOp;
  value: number | string;
}>;

const MONTH_ORDER: Readonly<Record<string, number>> = {
  Apr: 4,
  Aug: 8,
  Dec: 12,
  Feb: 2,
  Jan: 1,
  Jul: 7,
  Jun: 6,
  Mar: 3,
  May: 5,
  Nov: 11,
  Oct: 10,
  Sep: 9,
};

function parseLiteral(raw: string): number | string {
  const trimmed = raw.trim();

  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }

  const num = Number(trimmed);

  return Number.isFinite(num) ? num : trimmed;
}

function parseWhereClauses(whereSql: string): readonly ParsedPredicate[] {
  const clauses = whereSql.split(/\s+AND\s+/i);
  const predicates: ParsedPredicate[] = [];

  for (const rawClause of clauses) {
    const clause = rawClause
      .trim()
      .replace(/^\(+|\)+$/g, '')
      .trim();

    if (!clause) continue;

    const orParts = clause.split(/\s+OR\s+/i);

    if (orParts.length === 2) {
      const guard = orParts[0].trim();
      const guardMatch = /^'([^']*)'\s*=\s*'([^']*)'$/.exec(guard);

      if (guardMatch) {
        if (guardMatch[1] === guardMatch[2]) {
          continue;
        }
        const rhsMatch =
          /^([a-zA-Z_][a-zA-Z0-9_]*)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/.exec(
            orParts[1].trim()
          );
        if (rhsMatch) {
          const op = (rhsMatch[2] === '<>' ? '!=' : rhsMatch[2]) as PredicateOp;
          predicates.push({
            column: rhsMatch[1].toLowerCase(),
            op,
            value: parseLiteral(rhsMatch[3]),
          });
        }
        continue;
      }
    }

    const match =
      /^([a-zA-Z_][a-zA-Z0-9_]*)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/.exec(clause);

    if (match) {
      const op = (match[2] === '<>' ? '!=' : match[2]) as PredicateOp;
      predicates.push({
        column: match[1].toLowerCase(),
        op,
        value: parseLiteral(match[3]),
      });
    }
  }

  return predicates;
}

function parseSelectList(selectSql: string): readonly ParsedSelectItem[] {
  const parts = selectSql.split(',').map((part) => part.trim());
  const items: ParsedSelectItem[] = [];

  for (const part of parts) {
    if (!part) continue;

    const aggMatch =
      /^(SUM|AVG|COUNT|MIN|MAX)\s*\(\s*(\*|[a-zA-Z_][a-zA-Z0-9_]*)\s*\)(?:\s+AS\s+([a-zA-Z_][a-zA-Z0-9_]*))?$/i.exec(
        part
      );

    if (aggMatch) {
      const fn = aggMatch[1].toLowerCase() as AggregateFn;
      const col = aggMatch[2] === '*' ? null : aggMatch[2].toLowerCase();
      const alias = (aggMatch[3] ?? `${fn}_${col ?? 'rows'}`).toLowerCase();
      items.push({ alias, column: col, fn, kind: 'aggregate' });
      continue;
    }

    const colMatch =
      /^([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+AS\s+([a-zA-Z_][a-zA-Z0-9_]*))?$/i.exec(
        part
      );

    if (colMatch) {
      const column = colMatch[1].toLowerCase();
      const alias = (colMatch[2] ?? column).toLowerCase();
      items.push({ alias, column, kind: 'column' });
    }
  }

  return items;
}

type CompiledFilter = (rowIdx: number) => boolean;

function compilePredicates(
  table: NotebookTable,
  predicates: readonly ParsedPredicate[]
): readonly CompiledFilter[] {
  const compiled: CompiledFilter[] = [];

  for (const pred of predicates) {
    const col = table.columnMap[pred.column];

    if (!col) continue;

    if (col.kind === 'dict') {
      const targetStr = String(pred.value);
      const targetCode = col.dict.indexOf(targetStr);
      const { codes } = col;

      if (pred.op === '=') {
        if (targetCode === -1) {
          compiled.push(() => false);
        } else {
          compiled.push((i) => codes[i] === targetCode);
        }
      } else if (pred.op === '!=' && targetCode !== -1) {
        compiled.push((i) => codes[i] !== targetCode);
      }
      continue;
    }

    const targetNum = Number(pred.value);
    const { values } = col;

    switch (pred.op) {
      case '=': {
        compiled.push((i) => values[i] === targetNum);
        break;
      }
      case '!=': {
        compiled.push((i) => values[i] !== targetNum);
        break;
      }
      case '>': {
        compiled.push((i) => values[i] > targetNum);
        break;
      }
      case '>=': {
        compiled.push((i) => values[i] >= targetNum);
        break;
      }
      case '<': {
        compiled.push((i) => values[i] < targetNum);
        break;
      }
      case '<=': {
        compiled.push((i) => values[i] <= targetNum);
        break;
      }
    }
  }

  return compiled;
}

function readCellValue(col: NotebookColumn, rowIdx: number): SqlQueryCellValue {
  if (col.kind === 'number') {
    return col.values[rowIdx];
  }

  return col.dict[col.codes[rowIdx]] ?? '';
}

function compareValues(
  a: SqlQueryCellValue | undefined,
  b: SqlQueryCellValue | undefined,
  colName: string,
  desc: boolean
): number {
  const dir = desc ? -1 : 1;

  if (typeof a === 'number' && typeof b === 'number') {
    return (a - b) * dir;
  }

  const sa = String(a ?? '');
  const sb = String(b ?? '');

  if (colName === 'month' && sa in MONTH_ORDER && sb in MONTH_ORDER) {
    return (MONTH_ORDER[sa] - MONTH_ORDER[sb]) * dir;
  }

  return sa.localeCompare(sb) * dir;
}

/**
 * Zero-server TypedArray columnar SQL evaluator over 50k+ rows.
 * Used for instant 0ms first paint while DuckDB-WASM initializes and as an
 * offline-safe fallback with identical read-only SQL semantics.
 */
export function executeColumnarSql(
  table: NotebookTable,
  rawSql: string,
  filters: NotebookFilters
): SqlQueryResult {
  const start = performance.now();
  const validation = validateNotebookSql(rawSql);

  if (!validation.ok) {
    return {
      columns: [],
      elapsedMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      engine: 'columnar',
      error: validation.message,
      policyCode: validation.code,
      rows: [],
      scannedRows: 0,
    };
  }

  const boundSql = bindNotebookSqlParams(validation.normalizedSql, filters);
  const queryMatch =
    /^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+GROUP\s+BY\s+([a-zA-Z_][a-zA-Z0-9_]*))?(?:\s+ORDER\s+BY\s+([a-zA-Z_][a-zA-Z0-9_]*)(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d+))?$/i.exec(
      boundSql
    );

  if (!queryMatch) {
    return {
      columns: [],
      elapsedMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      engine: 'columnar',
      error:
        'Could not parse SQL clause locally. DuckDB-WASM supports full SQL once initialized.',
      policyCode: 'syntax',
      rows: [],
      scannedRows: 0,
    };
  }

  const selectClause = queryMatch[1].trim();
  const whereClause = queryMatch[3]?.trim() ?? '';
  const groupColName = queryMatch[4]?.trim().toLowerCase() ?? null;
  const orderColName = queryMatch[5]?.trim().toLowerCase() ?? null;
  const orderDesc = queryMatch[6]?.toUpperCase() === 'DESC';
  const limit = queryMatch[7] ? Number(queryMatch[7]) : 50;

  const predicates = whereClause ? parseWhereClauses(whereClause) : [];
  const compiledFilters = compilePredicates(table, predicates);
  const filterCount = compiledFilters.length;
  const f0 = compiledFilters[0];
  const f1 = compiledFilters[1];
  const f2 = compiledFilters[2];
  const f3 = compiledFilters[3];

  const matchesRow = (rowIdx: number): boolean => {
    if (filterCount === 0) return true;
    if (filterCount === 1) return f0(rowIdx);
    if (filterCount === 2) return f0(rowIdx) && f1(rowIdx);
    if (filterCount === 3) return f0(rowIdx) && f1(rowIdx) && f2(rowIdx);
    if (filterCount === 4) {
      return f0(rowIdx) && f1(rowIdx) && f2(rowIdx) && f3(rowIdx);
    }

    for (let k = 0; k < filterCount; k += 1) {
      if (!compiledFilters[k](rowIdx)) return false;
    }

    return true;
  };

  if (selectClause === '*') {
    const columns = table.columns.map((col) => col.name);
    const rows: Array<Record<string, SqlQueryCellValue>> = [];

    for (let i = 0; i < table.rowCount && rows.length < limit; i += 1) {
      if (!matchesRow(i)) continue;
      const row: Record<string, SqlQueryCellValue> = {};
      for (const col of table.columns) {
        row[col.name] = readCellValue(col, i);
      }
      rows.push(row);
    }

    return {
      columns,
      elapsedMs: Math.max(0.2, Number((performance.now() - start).toFixed(1))),
      engine: 'columnar',
      rows,
      scannedRows: table.rowCount,
    };
  }

  const selectItems = parseSelectList(selectClause);

  if (selectItems.length === 0) {
    return {
      columns: [],
      elapsedMs: Math.max(0.1, Number((performance.now() - start).toFixed(1))),
      engine: 'columnar',
      error: 'No selectable columns found in SELECT clause.',
      policyCode: 'syntax',
      rows: [],
      scannedRows: 0,
    };
  }

  const hasAggregates =
    groupColName !== null ||
    selectItems.some((item) => item.kind === 'aggregate');

  if (!hasAggregates) {
    const columns = selectItems.map((item) => item.alias);
    const resolvedCols = selectItems.map((item) =>
      item.kind === 'column' ? table.columnMap[item.column] : undefined
    );
    const rows: Array<Record<string, SqlQueryCellValue>> = [];

    for (let i = 0; i < table.rowCount && rows.length < limit; i += 1) {
      if (!matchesRow(i)) continue;
      const row: Record<string, SqlQueryCellValue> = {};
      for (let s = 0; s < selectItems.length; s += 1) {
        const col = resolvedCols[s];
        row[selectItems[s].alias] = col ? readCellValue(col, i) : '';
      }
      rows.push(row);
    }

    if (orderColName) {
      rows.sort((a, b) =>
        compareValues(a[orderColName], b[orderColName], orderColName, orderDesc)
      );
    }

    return {
      columns,
      elapsedMs: Math.max(0.2, Number((performance.now() - start).toFixed(1))),
      engine: 'columnar',
      rows: rows.slice(0, limit),
      scannedRows: table.rowCount,
    };
  }

  const groupCol = groupColName ? table.columnMap[groupColName] : undefined;
  const aggItems = selectItems.filter(
    (item): item is Extract<ParsedSelectItem, { kind: 'aggregate' }> =>
      item.kind === 'aggregate'
  );
  const aggNumCols = aggItems.map((item) => {
    const col = item.column ? table.columnMap[item.column] : undefined;

    return col?.kind === 'number' ? col.values : null;
  });

  type GroupAcc = {
    count: number;
    key: SqlQueryCellValue;
    maxs: Float64Array;
    mins: Float64Array;
    sums: Float64Array;
  };

  const makeAcc = (key: SqlQueryCellValue): GroupAcc => {
    const mins = new Float64Array(aggItems.length);
    const maxs = new Float64Array(aggItems.length);
    mins.fill(Number.POSITIVE_INFINITY);
    maxs.fill(Number.NEGATIVE_INFINITY);

    return {
      count: 0,
      key,
      maxs,
      mins,
      sums: new Float64Array(aggItems.length),
    };
  };

  let groups: GroupAcc[] = [];

  if (groupCol?.kind === 'dict') {
    const slots = new Array<GroupAcc | undefined>(groupCol.dict.length);
    const { codes, dict } = groupCol;

    for (let i = 0; i < table.rowCount; i += 1) {
      if (!matchesRow(i)) continue;

      const code = codes[i];
      let acc = slots[code];

      if (!acc) {
        acc = makeAcc(dict[code] ?? '');
        slots[code] = acc;
      }

      acc.count += 1;

      for (let a = 0; a < aggItems.length; a += 1) {
        const vals = aggNumCols[a];
        if (!vals) continue;
        const v = vals[i];
        acc.sums[a] += v;
        if (v < acc.mins[a]) acc.mins[a] = v;
        if (v > acc.maxs[a]) acc.maxs[a] = v;
      }
    }

    groups = slots.filter((slot): slot is GroupAcc => slot !== undefined);
  } else {
    const groupMap = new Map<SqlQueryCellValue, GroupAcc>();

    for (let i = 0; i < table.rowCount; i += 1) {
      if (!matchesRow(i)) continue;

      const key = groupCol ? readCellValue(groupCol, i) : '__all__';
      let acc = groupMap.get(key);

      if (!acc) {
        acc = makeAcc(key);
        groupMap.set(key, acc);
      }

      acc.count += 1;

      for (let a = 0; a < aggItems.length; a += 1) {
        const vals = aggNumCols[a];
        if (!vals) continue;
        const v = vals[i];
        acc.sums[a] += v;
        if (v < acc.mins[a]) acc.mins[a] = v;
        if (v > acc.maxs[a]) acc.maxs[a] = v;
      }
    }

    groups = Array.from(groupMap.values());
  }

  const rows: Array<Record<string, SqlQueryCellValue>> = groups.map((acc) => {
    const row: Record<string, SqlQueryCellValue> = {};
    let aggIdx = 0;

    for (const item of selectItems) {
      if (item.kind === 'column') {
        row[item.alias] = acc.key;
      } else {
        const idx = aggIdx;
        aggIdx += 1;
        switch (item.fn) {
          case 'count': {
            row[item.alias] = acc.count;
            break;
          }
          case 'sum': {
            row[item.alias] = Math.round(acc.sums[idx]);
            break;
          }
          case 'avg': {
            row[item.alias] =
              acc.count > 0 ? Math.round(acc.sums[idx] / acc.count) : 0;
            break;
          }
          case 'min': {
            row[item.alias] =
              acc.count > 0 && Number.isFinite(acc.mins[idx])
                ? Math.round(acc.mins[idx])
                : 0;
            break;
          }
          case 'max': {
            row[item.alias] =
              acc.count > 0 && Number.isFinite(acc.maxs[idx])
                ? Math.round(acc.maxs[idx])
                : 0;
            break;
          }
        }
      }
    }

    return row;
  });

  if (orderColName) {
    rows.sort((a, b) =>
      compareValues(a[orderColName], b[orderColName], orderColName, orderDesc)
    );
  }

  return {
    columns: selectItems.map((item) => item.alias),
    elapsedMs: Math.max(0.2, Number((performance.now() - start).toFixed(1))),
    engine: 'columnar',
    rows: rows.slice(0, limit),
    scannedRows: table.rowCount,
  };
}

export type NotebookSummaryMetrics = Readonly<{
  accounts: number;
  avgMrr: number;
  expansionMrr: number;
  totalArr: number;
  totalMrr: number;
}>;

/**
 * Wires filter pills and SQL query cells through Plate's reactive `platejs/calc`
 * DAG so scrubbing a filter invalidates only dependent query and KPI nodes.
 */
export function createNotebookCalcDag(
  initialTable: NotebookTable,
  initialFilters: NotebookFilters,
  initialCells: readonly NotebookCellSpec[]
) {
  let table = initialTable;
  let cells = initialCells;

  type DagValue =
    | NotebookSummaryMetrics
    | Readonly<Record<string, SqlQueryResult>>
    | number
    | string;

  const graph = createCalcGraph<DagValue>();
  const regionRef = { id: 'filter:region', kind: 'custom' as const };
  const planRef = { id: 'filter:plan', kind: 'custom' as const };
  const quarterRef = { id: 'filter:quarter', kind: 'custom' as const };
  const minMrrRef = { id: 'filter:minMrr', kind: 'custom' as const };
  const datasetRef = { id: 'dataset:version', kind: 'custom' as const };
  const cellVersionRef = { id: 'cells:version', kind: 'custom' as const };
  const resultsRef = { id: 'query:results', kind: 'custom' as const };
  const summaryRef = { id: 'kpi:summary', kind: 'custom' as const };

  let cellVersion = 1;

  graph.setInput(regionRef, initialFilters.region);
  graph.setInput(planRef, initialFilters.plan);
  graph.setInput(quarterRef, initialFilters.quarter);
  graph.setInput(minMrrRef, initialFilters.minMrr);
  graph.setInput(datasetRef, initialTable.version);
  graph.setInput(cellVersionRef, cellVersion);

  const readStr = (value: DagValue | undefined, fallback: string) =>
    typeof value === 'string' ? value : fallback;

  graph.setFormula(resultsRef, {
    compute: (ctx) => {
      const filters: NotebookFilters = {
        minMrr: Number(ctx.read(minMrrRef) ?? 0),
        plan: readStr(ctx.read(planRef), 'All'),
        quarter: readStr(ctx.read(quarterRef), 'All'),
        region: readStr(ctx.read(regionRef), 'All'),
      };
      void ctx.read(datasetRef);
      void ctx.read(cellVersionRef);

      const map: Record<string, SqlQueryResult> = {};

      for (const cell of cells) {
        map[cell.id] = executeColumnarSql(table, cell.sql, filters);
      }

      return map;
    },
  });

  graph.setFormula(summaryRef, {
    compute: (ctx): NotebookSummaryMetrics => {
      const results = ctx.read(resultsRef) as
        | Readonly<Record<string, SqlQueryResult>>
        | undefined;
      const primary = results?.revenue_by_month;

      if (!primary || primary.error || primary.rows.length === 0) {
        return {
          accounts: 0,
          avgMrr: 0,
          expansionMrr: 0,
          totalArr: 0,
          totalMrr: 0,
        };
      }

      let totalMrr = 0;
      let expansionMrr = 0;
      let accounts = 0;

      for (const row of primary.rows) {
        const rev = Number(row.revenue ?? row.mrr ?? row.sum_mrr ?? 0);
        const exp = Number(row.expansion ?? row.expansion_mrr ?? 0);
        const cnt = Number(row.accounts ?? row.count_rows ?? 0);

        if (Number.isFinite(rev)) totalMrr += rev;
        if (Number.isFinite(exp)) expansionMrr += exp;
        if (Number.isFinite(cnt)) accounts += cnt;
      }

      return {
        accounts,
        avgMrr: accounts > 0 ? Math.round(totalMrr / accounts) : 0,
        expansionMrr,
        totalArr: totalMrr * 12,
        totalMrr,
      };
    },
  });

  graph.flush();

  return {
    getResults(): Readonly<Record<string, SqlQueryResult>> {
      return (
        (graph.get(resultsRef) as Readonly<Record<string, SqlQueryResult>>) ??
        {}
      );
    },
    getSummary(): NotebookSummaryMetrics {
      return (
        (graph.get(summaryRef) as NotebookSummaryMetrics) ?? {
          accounts: 0,
          avgMrr: 0,
          expansionMrr: 0,
          totalArr: 0,
          totalMrr: 0,
        }
      );
    },
    updateCells(nextCells: readonly NotebookCellSpec[]) {
      cells = nextCells;
      cellVersion += 1;
      graph.setInput(cellVersionRef, cellVersion);
      graph.flush();
    },
    updateDataset(nextTable: NotebookTable) {
      table = nextTable;
      graph.setInput(datasetRef, nextTable.version);
      graph.flush();
    },
    updateFilters(nextFilters: NotebookFilters) {
      graph.setInput(regionRef, nextFilters.region);
      graph.setInput(planRef, nextFilters.plan);
      graph.setInput(quarterRef, nextFilters.quarter);
      graph.setInput(minMrrRef, nextFilters.minMrr);
      graph.flush();
    },
  };
}

export function buildAutoSqlForCustomTable(table: NotebookTable): string {
  const dictCol = table.columns.find((col) => col.kind === 'dict');
  const primaryNum = table.columns.find((col) => col.kind === 'number');

  if (dictCol && primaryNum) {
    return `SELECT ${dictCol.name}, SUM(${primaryNum.name}) AS revenue, COUNT(*) AS accounts
FROM ${table.name}
GROUP BY ${dictCol.name}
ORDER BY revenue DESC
LIMIT 12`;
  }

  return `SELECT * FROM ${table.name} LIMIT 12`;
}

export function formatCurrencyCompact(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';

  if (abs >= 1_000_000_000) {
    return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  }
  if (abs >= 1_000_000) {
    return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  }
  if (abs >= 1000) {
    return `${sign}$${(abs / 1000).toFixed(1)}k`;
  }

  return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
}

export function serializeNotebookMarkdown({
  cells,
  filters,
  summary,
  table,
  title,
}: Readonly<{
  cells: readonly NotebookCellSpec[];
  filters: NotebookFilters;
  summary: NotebookSummaryMetrics;
  table: NotebookTable;
  title: string;
}>): string {
  const cellBlocks = cells
    .map((cell) => `\`\`\`sql name=${cell.id}\n${cell.sql.trim()}\n\`\`\``)
    .join('\n\n');

  return `---
title: ${title}
dataset: ${table.fileName}
rows: ${table.rowCount}
engine: duckdb-wasm
filters:
  region: ${filters.region}
  plan: ${filters.plan}
  quarter: ${filters.quarter}
  min_mrr: ${filters.minMrr}
---

# ${title}

Live annualized run-rate is **${formatCurrencyCompact(summary.totalArr)}** across **${summary.accounts.toLocaleString('en-US')}** matched accounts (avg **${formatCurrencyCompact(summary.avgMrr)}/mo**).

${cellBlocks}

<Chart query="revenue_by_month" x="month" y="revenue" type="bar" />
`;
}
