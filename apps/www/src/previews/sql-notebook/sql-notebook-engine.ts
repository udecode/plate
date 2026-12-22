import { type ElementNode, NodeApi } from 'platejs';
import { type CalcCustomRef, createCalcGraph } from 'platejs/calc';
import {
  type ChartProjection,
  decimal,
  projectChartView,
} from 'platejs/database/records';

export type PresetDatasetId = 'saas-revenue' | 'usage-billing';
export type ChartMode = 'bar' | 'line' | 'table';
export type NotebookFilters = typeof DEFAULT_NOTEBOOK_FILTERS;
export type NotebookProse = { note: string; title: string };
export type NotebookSummaryMetrics = typeof EMPTY_SUMMARY;
export type NotebookCellSpec = { id: string; sql: string };
export type NotebookTableMeta = ReturnType<typeof createPresetTableMeta>;
export type DatasetSource =
  | { kind: 'preset'; presetId: PresetDatasetId; version: number }
  | { fileName: string; kind: 'csv'; text: string; version: number }
  | { bytes: Uint8Array; fileName: string; kind: 'parquet'; version: number };
export type SqlQueryResult = {
  columns: readonly string[];
  elapsedMs: number;
  error?: string;
  policyCode?: 'multi-statement' | 'ssrf-blocked' | 'syntax' | 'write-blocked';
  rows: ReadonlyArray<Record<string, number | string>>;
  scannedRows: number;
};
type QRes = {
  schema: {
    fields: ReadonlyArray<{ name: string; type?: { scale?: number } }>;
  };
  toArray: () => ReadonlyArray<Record<string, unknown>>;
};
type DuckConn = {
  close: () => Promise<void>;
  query: (s: string) => Promise<QRes>;
};
export type DuckDbInstance = {
  connect: () => Promise<DuckConn>;
  dropFile?: (name: string) => Promise<void>;
  instantiate: (mainModule: string, pthreadWorker?: string) => Promise<void>;
  registerFileBuffer: (name: string, buffer: Uint8Array) => Promise<void>;
  registerFileText: (name: string, text: string) => Promise<void>;
  terminate: () => Promise<void>;
};
export type DuckDbWasmClient = ReturnType<typeof createDuckDbClient>;

export const DEFAULT_NOTEBOOK_FILTERS = {
  minMrr: 0,
  plan: 'All',
  quarter: 'All',
  region: 'All',
};
/** `totalMrr` is the latest month when the rows are months, otherwise the whole result. */
export const EMPTY_SUMMARY = {
  accounts: 0,
  avgMrr: 0,
  expansionMrr: 0,
  firstMonth: '',
  firstMrr: 0,
  latestMonth: '',
  monthCount: 0,
  periodRevenue: 0,
  totalArr: 0,
  totalMrr: 0,
};
export const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(
  ' '
);
const FILTER_DIMENSIONS = ['region', 'plan', 'quarter'] as const;
type Col = { kind: 'number' | 'string'; name: string };
const SALES_COLS: readonly Col[] =
  'month quarter region plan segment account mrr expansion_mrr seats'
    .split(' ')
    .map((name, i) => ({ kind: i < 6 ? 'string' : 'number', name }));
const WHERE =
  "WHERE ($region = 'All' OR region = $region)\n  AND ($plan = 'All' OR plan = $plan)\n  AND ($quarter = 'All' OR quarter = $quarter)\n  AND mrr >= $min_mrr";
export const DEFAULT_SQL_CELLS: readonly NotebookCellSpec[] = [
  {
    id: 'revenue_by_month',
    sql: `SELECT month, SUM(mrr) AS revenue, SUM(expansion_mrr) AS expansion, COUNT(*) AS accounts\nFROM sales\n${WHERE}\nGROUP BY month\nORDER BY strptime(month, '%b') ASC`,
  },
  {
    id: 'segment_breakdown',
    sql: `SELECT segment, SUM(mrr) AS revenue, AVG(mrr) AS avg_mrr, COUNT(*) AS accounts\nFROM sales\n${WHERE}\nGROUP BY segment\nORDER BY revenue DESC\nLIMIT 5`,
  },
];

export const createPresetTableMeta = (id: PresetDatasetId) => ({
  columns: SALES_COLS,
  distinctFilters: {
    plan: ['Starter', 'Pro', 'Enterprise'],
    quarter: ['Q3', 'Q4'],
    region: ['NA', 'EMEA', 'APAC'],
  } as Record<string, readonly string[]>,
  fileName:
    id === 'usage-billing'
      ? 'fy26_forecast_75k.csv'
      : 'saas_revenue_50k.parquet',
  fileSizeBytes: id === 'usage-billing' ? 4_687_200 : 1_482_400,
  rowCount: id === 'usage-billing' ? 75_000 : 50_000,
});

/** The controls a table supports. The filter bar and its `.md` tag both read this. */
export const filterControlsOf = (table: NotebookTableMeta) => ({
  dimensions: FILTER_DIMENSIONS.filter((k) => table.distinctFilters[k]?.length),
  hasMinMrr: table.columns.some((c) => c.name === 'mrr'),
});

const fileWords = (fileName: string) =>
  fileName
    .replace(/\.[^.]+$/, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export function notebookProse(
  preset: PresetDatasetId | 'custom',
  fileName: string
): NotebookProse {
  if (preset === 'saas-revenue') {
    return {
      note: 'Segment mix held steady across regions, with AI Labs and Fintech driving over half of recurring revenue. Next review: verify Enterprise renewal pacing before locking FY26 quota targets.',
      title: 'FY25 SaaS Revenue, Jul–Dec',
    };
  }
  if (preset === 'usage-billing') {
    return {
      note: 'Forecast assumptions preserve segment mix while stepping up enterprise seat expansion through Q4. Next step: stress-test EMEA and APAC ramp against Q3 pipeline coverage.',
      title: 'FY26 Revenue Forecast, Jul–Dec',
    };
  }
  return {
    note: `Local DuckDB-WASM analysis over ${fileName}.`,
    title:
      fileWords(fileName)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ') || 'Untitled',
  };
}

export const markdownFileName = (
  preset: PresetDatasetId | 'custom',
  fileName: string
) =>
  preset === 'saas-revenue'
    ? 'fy25-saas-revenue.md'
    : preset === 'usage-billing'
      ? 'fy26-revenue-forecast.md'
      : `${fileWords(fileName).join('-').toLowerCase() || 'notebook'}.md`;

export function buildPresetSql(id: PresetDatasetId): string {
  const isForecast = id === 'usage-billing';
  const [s, rows, mp, mu, r1, r2, p1, p2] = isForecast
    ? [91_407, 75_000, 0.9, 1.12, 0.48, 0.81, 0.47, 0.79]
    : [42_026, 50_000, 0.85, 1, 0.48, 0.81, 0.52, 0.84];
  const mScale = isForecast
    ? '[0.96, 1.01, 1.06, 1.11, 1.16, 1.22]'
    : '[0.84, 0.91, 0.98, 1.06, 1.15, 1.28]';
  const entExp = isForecast ? '0.10 + re * 0.16' : '0.08 + re * 0.24';
  const h = (k: number) => `((hash(i * ${k} + ${s}) % 1000000) / 1000000.0)`;
  return `CREATE OR REPLACE TABLE sales AS WITH raw AS (SELECT i, least(6, 1 + floor(pow(${h(7)}, ${mp}) * 6)::INTEGER) AS m, CASE WHEN ${h(13)} < ${r1} THEN 1 WHEN ${h(13)} < ${r2} THEN 2 ELSE 3 END AS r, CASE WHEN ${h(17)} < ${p1} THEN 1 WHEN ${h(17)} < ${p2} THEN 2 ELSE 3 END AS p, CASE WHEN ${h(23)} < 0.32 THEN 4 WHEN ${h(23)} < 0.58 THEN 2 WHEN ${h(23)} < 0.78 THEN 3 WHEN ${h(23)} < 0.91 THEN 1 ELSE 5 END AS sg, 0.58 + ${h(29)} * 1.15 AS sp, ${h(31)} AS re, ${h(37)} AS rs FROM range(${rows}) AS t(i)), priced AS (SELECT (['Jul','Aug','Sep','Oct','Nov','Dec'])[m] AS month, CASE WHEN m <= 3 THEN 'Q3' ELSE 'Q4' END AS quarter, (['NA','EMEA','APAC'])[r] AS region, (['Starter','Pro','Enterprise'])[p] AS plan, (['Retail','Fintech','DevTools','AI Labs','Health'])[sg] AS segment, (['Northstar','Vanguard','Meridian','Helios','Kestrel','Cobalt','Redwood','Lattice'])[1 + (i % 8)] || ' ' || (['Cloud','Labs','Systems','AI','Data','Pay','Ops','Grid'])[1 + ((i // 8) % 8)] AS account, p, re, rs, round(([420, 2150, 8600])[p] * ${mu} * ([1.24, 0.94, 0.78])[r] * (${mScale})[m] * sp)::INTEGER AS mrr FROM raw) SELECT month, quarter, region, plan, segment, account, mrr, round(mrr * CASE WHEN p = 3 THEN ${entExp} WHEN p = 2 THEN 0.03 + re * 0.14 ELSE -0.02 + re * 0.08 END)::INTEGER AS expansion_mrr, CASE WHEN p = 3 THEN 40 + floor(rs * 210)::INTEGER WHEN p = 2 THEN 10 + floor(rs * 38)::INTEGER ELSE 2 + floor(rs * 10)::INTEGER END AS seats FROM priced`;
}

const isSalesSchema = (cols: readonly Col[]) =>
  [
    'month',
    'mrr',
    'expansion_mrr',
    'region',
    'plan',
    'quarter',
    'segment',
  ].every((name) => cols.some((c) => c.name === name));

/** The columns the revenue cell and the breakdown cell group by. */
const groupColumnsOf = (cols: readonly Col[]) => {
  if (isSalesSchema(cols)) return ['month', 'segment'] as const;
  const [d0 = cols[0], d1 = d0] = cols.filter((c) => c.kind === 'string');
  return [d0.name, d1.name] as const;
};

export function buildCellsForSchema(
  cols: readonly Col[]
): readonly NotebookCellSpec[] {
  if (isSalesSchema(cols)) return DEFAULT_SQL_CELLS;
  const q = (n: string) =>
    /^\w+$/.test(n) ? n : `"${n.replaceAll('"', '""')}"`;
  const [d0, d1] = groupColumnsOf(cols);
  const m = cols.find((c) => c.kind === 'number');
  const sel = (d: string, ex: string, n: number) =>
    m
      ? `SELECT ${q(d)}, SUM(${q(m.name)}) AS revenue${ex}, COUNT(*) AS accounts\nFROM sales\nGROUP BY ${q(d)}\nORDER BY revenue DESC\nLIMIT ${n}`
      : `SELECT * FROM sales LIMIT ${n}`;
  const avg = m ? `, AVG(${q(m.name)}) AS avg_value` : '';
  return [
    { id: 'revenue_by_month', sql: sel(d0, '', 12) },
    { id: 'segment_breakdown', sql: sel(d1, avg, 5) },
  ];
}

export const isParquetHeader = (b: Uint8Array) =>
  b.byteLength >= 8 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'PAR1';

const WRITES_RE =
  /^(?:alter|attach|begin|call|checkpoint|commit|copy|create|deallocate|delete|detach|drop|execute|export|grant|import|insert|install|load|merge|pragma|prepare|reset|revoke|rollback|set|truncate|update|use|vacuum)$/;
const FROM_END_RE =
  /^(?:except|group|having|intersect|limit|on|order|qualify|select|set|union|using|where|window)$/;
const IO_FN_RE =
  /^(?:read_|write_|parquet_|csv_scan|json_scan|ndjson_|glob$|sniff_csv$|duckdb_|pragma_|http_|httpfs|s3_|gcs_|azure_|iceberg_|delta_|sqlite_|postgres_|mysql_|getenv$|current_setting$|which_secret$|query$|query_table$|load_aws_credentials$|st_read)/i;
const TOK_RE =
  /\s+|--[^\n]*|\/\*|[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$(?:[a-zA-Z_]\w*)?\$|\$[a-zA-Z_]\w*|[a-zA-Z_][\w$]*|['"]|./y;
const NUM_RE =
  /^(?:TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC)/i;
const str = (v: unknown, fb = '') => (typeof v === 'string' ? v : fb);
const no = (code: NonNullable<SqlQueryResult['policyCode']>, m: string) => ({
  code,
  message: code === 'syntax' ? m : `Read-only SQL policy blocked ${m}`,
  ok: false as const,
});
const bindVal = (p: string, rd: (k: keyof NotebookFilters) => unknown) =>
  p === 'min_mrr'
    ? String(Math.max(0, Math.round(Number(rd('minMrr') ?? 0) || 0)))
    : p === 'region' || p === 'plan' || p === 'quarter'
      ? `'${str(rd(p), 'All').replaceAll("'", "''")}'`
      : undefined;

/** Single-pass SQL tokenizer fence blocking writes, chaining, SSRF/file I/O, and replacement scans. */
function scanSql(sql: string, getParam?: (name: string) => string | undefined) {
  let [out, cur, fm, d, sawSemi] = ['', 0, 0, 0, false];
  let [first, prev] = [
    null as [string, string] | null,
    null as [string, string] | null,
  ];
  const syn = (m: string) => no('syntax', m);
  const wb = (m: string) => no('write-blocked', m);
  TOK_RE.lastIndex = 0;
  while (TOK_RE.lastIndex < sql.length) {
    const s = TOK_RE.lastIndex;
    const raw = TOK_RE.exec(sql)?.[0];
    if (!raw || /^\s/.test(raw)) continue;
    let e = TOK_RE.lastIndex;
    if (raw === '/*' || raw.startsWith('--')) {
      if (raw === '/*') {
        for (let n = 1; e < sql.length && n > 0;) {
          const p = sql.slice(e, e + 2);
          n += p === '/*' ? 1 : p === '*/' ? -1 : 0;
          e += p === '/*' || p === '*/' ? 2 : 1;
          if (e >= sql.length && n > 0) {
            return syn('Unterminated block comment.');
          }
        }
        TOK_RE.lastIndex = e;
      }
      [out, cur] = [`${out}${sql.slice(cur, s)} `, e];
      continue;
    }
    if (raw === "'" || raw === '"') return syn('Unterminated SQL literal.');
    const dollar = raw.length >= 2 && raw.startsWith('$') && raw.endsWith('$');
    if (dollar) {
      const close = sql.indexOf(raw, e);
      if (close === -1) return syn('Unterminated dollar-quoted string.');
      TOK_RE.lastIndex = close + raw.length;
    }
    const [k, v]: [string, string] =
      dollar || raw.startsWith("'") || /^[eE]'/.test(raw)
        ? ['s', '']
        : raw.startsWith('"')
          ? ['q', raw.slice(1, -1).replaceAll('""', '"').toLowerCase()]
          : raw.startsWith('$') && raw.length > 1
            ? ['p', raw.slice(1).toLowerCase()]
            : /^[a-zA-Z_]/.test(raw)
              ? ['i', raw.toLowerCase()]
              : ['o', raw];
    if (prev?.[0] === 'i' && prev[1] === 'replace' && v !== '(') {
      return wb('REPLACE statement.');
    }
    if (k === 'o' && v === ';') {
      [sawSemi, prev] = [true, [k, v]];
      continue;
    }
    if (sawSemi) return no('multi-statement', 'chained statements.');
    if (
      prev &&
      (prev[0] === 'i' || prev[0] === 'q') &&
      v === '(' &&
      IO_FN_RE.test(prev[1])
    ) {
      return no('ssrf-blocked', `${prev[1]}().`);
    }
    if (k === 'i' && WRITES_RE.test(v)) {
      return wb(`${v.toUpperCase()} statement.`);
    }
    if (k === 'o' && v === '(') d += 1;
    else if (k === 'o' && v === ')') {
      [fm, d] = [fm & ~(1 << d), Math.max(0, d - 1)];
    } else if (k === 'i' && (v === 'from' || v === 'join')) fm |= 1 << d;
    else if (k === 'i' && FROM_END_RE.test(v)) fm &= ~(1 << d);
    else if (
      (k === 'i' && v === 'httpfs') ||
      (k === 's' && (fm & (1 << d)) !== 0)
    ) {
      return no('ssrf-blocked', 'external/file scan.');
    }
    first ??= [k, v];
    prev = [k, v];
    const rep = getParam && k === 'p' ? getParam(v) : undefined;
    if (rep !== undefined) [out, cur] = [out + sql.slice(cur, s) + rep, e];
  }
  if (!first) return syn('Write a SELECT query to run.');
  if (prev?.[0] === 'i' && prev[1] === 'replace') {
    return wb('REPLACE statement.');
  }
  if (first[0] !== 'i' || (first[1] !== 'select' && first[1] !== 'with')) {
    return syn('Only SELECT queries are permitted.');
  }
  return {
    normalizedSql: (out + sql.slice(cur)).trim().replace(/[;\s]+$/, ''),
    ok: true as const,
  };
}

export const validateNotebookSql = (sql: string) => scanSql(sql);
export const bindNotebookSqlParams = (sql: string, f: NotebookFilters) => {
  const r = scanSql(sql, (p) => bindVal(p, (k) => f[k]));
  return r.ok ? r.normalizedSql : sql;
};

/** Per-cell `platejs/calc` DAG tracking dynamic filter dependencies and downstream KPI summary. */
export function createNotebookCalcDag(
  dv0: number,
  f0: NotebookFilters,
  cells0: readonly NotebookCellSpec[]
) {
  const g = createCalcGraph<unknown>();
  const ref = (id: string): CalcCustomRef => ({ id, kind: 'custom' });
  const ids = new Set<string>();
  const getSummary = () =>
    (g.get(ref('kpi:summary')) as NotebookSummaryMetrics) ?? EMPTY_SUMMARY;
  g.setFormula(ref('kpi:summary'), {
    compute: (ctx): NotebookSummaryMetrics => {
      const pId = str(ctx.read(ref('c:primary')), 'revenue_by_month');
      const res = ctx.read(ref(`c:res:${pId}`)) as SqlQueryResult | undefined;
      if (!res || res.error || !res.rows.length) return EMPTY_SUMMARY;
      let [periodRevenue, totalExpansion, totalAccounts] = [0, 0, 0];
      const byMonth = new Map<string, [number, number, number]>();
      for (const r of res.rows) {
        const revenue = Number(r.revenue ?? r.mrr ?? r.sum_mrr ?? 0) || 0;
        const rowAccounts =
          Number(r.accounts ?? r.account_months ?? r.count_rows ?? 0) || 0;
        const rowExpansion = Number(r.expansion ?? r.expansion_mrr ?? 0) || 0;
        const month = String(r.month);
        periodRevenue += revenue;
        totalExpansion += rowExpansion;
        totalAccounts += rowAccounts;
        const prev = byMonth.get(month) ?? [0, 0, 0];
        byMonth.set(month, [
          prev[0] + revenue,
          prev[1] + rowAccounts,
          prev[2] + rowExpansion,
        ]);
      }
      const months = [...byMonth.keys()].every((m) => MONTHS.includes(m))
        ? [...byMonth].sort(([a], [b]) => MONTHS.indexOf(a) - MONTHS.indexOf(b))
        : [];
      const [firstMonth, firstStats] = months.at(0) ?? ['', [0, 0, 0]];
      const [latestMonth, latestStats] = months.at(-1) ?? [
        '',
        [periodRevenue, totalAccounts, totalExpansion],
      ];
      const [totalMrr, accounts, expansionMrr] = latestStats;
      return {
        accounts,
        avgMrr: accounts > 0 ? Math.round(totalMrr / accounts) : 0,
        expansionMrr,
        firstMonth,
        firstMrr: firstStats[0],
        latestMonth,
        monthCount: months.length,
        periodRevenue,
        totalArr: totalMrr * 12,
        totalMrr,
      };
    },
  });
  const sync = (
    cells: readonly NotebookCellSpec[],
    filters: NotebookFilters,
    dv: number
  ) => {
    const next = new Set(cells.map((c) => c.id));
    const flush = g.batch(() => {
      Object.entries(filters).forEach(([k, v]) => g.setInput(ref(`f:${k}`), v));
      g.setInput(ref('ds:v'), dv);
      g.setInput(ref('c:primary'), cells[0]?.id ?? 'revenue_by_month');
      for (const id of [...ids]) {
        if (next.has(id)) continue;
        ['c:plan:', 'c:sql:', 'c:res:'].forEach((p) =>
          g.removeNode(ref(p + id))
        );
        ids.delete(id);
      }
      for (const c of cells) {
        const sn = ref(`c:sql:${c.id}`);
        g.setInput(sn, c.sql);
        if (ids.has(c.id)) continue;
        ids.add(c.id);
        g.setInput(ref(`c:res:${c.id}`), undefined);
        g.setFormula(ref(`c:plan:${c.id}`), {
          compute: (ctx): string => {
            const ver = Number(ctx.read(ref('ds:v')) ?? 0);
            const rd = (k: keyof NotebookFilters) => ctx.read(ref(`f:${k}`));
            const v = scanSql(str(ctx.read(sn)), (p) => bindVal(p, rd));
            return v.ok
              ? `=${ver}:${v.normalizedSql}`
              : `!${ver}:${v.code}:${v.message}`;
          },
        });
      }
      return g.flush();
    });
    const changedCellIds = flush.changed.flatMap((r) =>
      r.kind === 'custom' &&
      r.id.startsWith('c:plan:') &&
      next.has(r.id.slice(7))
        ? [r.id.slice(7)]
        : []
    );
    return { changedCellIds };
  };
  sync(cells0, f0, dv0);
  return {
    getPlan: (id: string) => str(g.get(ref(`c:plan:${id}`))),
    getSummary,
    setCellResult: (id: string, result: SqlQueryResult) => {
      if (ids.has(id)) {
        g.setInput(ref(`c:res:${id}`), result);
        g.flush();
      }
      return getSummary();
    },
    sync,
  };
}

export const createSqlError = (
  error: string,
  policyCode?: SqlQueryResult['policyCode']
): SqlQueryResult => ({
  columns: [],
  elapsedMs: 0.1,
  error,
  policyCode,
  rows: [],
  scannedRows: 0,
});

function normVal(v: unknown, scale?: number): number | string {
  const sc = (n: number) => (scale && scale > 0 ? n / 10 ** scale : n);
  if (typeof v === 'bigint') return sc(Number(v));
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string' || typeof v === 'boolean') return String(v);
  if (ArrayBuffer.isView(v) && v.byteLength >= 16) {
    const dv = new DataView(v.buffer, v.byteOffset, 16);
    return sc(
      Number(dv.getBigUint64(0, true) + (dv.getBigInt64(8, true) << 64n))
    );
  }
  return '';
}

/** Serialized single-connection DuckDB client with guaranteed VFS `dropFile` cleanup. */
export function createDuckDbClient(
  db: DuckDbInstance,
  conn: DuckConn,
  worker?: Pick<Worker, 'terminate'>
) {
  let [activeRows, disposed] = [0, false];
  let q: Promise<unknown> = Promise.resolve();
  const enq = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = q.then(fn, fn);
    q = run.catch(() => undefined);
    return run;
  };
  const rowsOf = async (sql: string) => {
    const res = await conn.query(sql);
    return res.toArray();
  };
  return {
    dispose: () =>
      enq(async () => {
        if (disposed) return;
        disposed = true;
        await conn.close().catch(() => undefined);
        await db.terminate().catch(() => worker?.terminate());
      }),
    mount: (src: DatasetSource): Promise<NotebookTableMeta> =>
      enq(async () => {
        if (src.kind === 'preset') {
          await conn.query(buildPresetSql(src.presetId));
          const meta = createPresetTableMeta(src.presetId);
          activeRows = meta.rowCount;
          return meta;
        }
        const vpath = `upload_${src.version}.${src.kind}`;
        await (src.kind === 'csv'
          ? db.registerFileText(vpath, src.text)
          : db.registerFileBuffer(vpath, src.bytes));
        try {
          const fn =
            src.kind === 'csv'
              ? `read_csv_auto('${vpath}', header=true)`
              : `read_parquet('${vpath}')`;
          await conn.query(
            `CREATE OR REPLACE TABLE sales AS SELECT * FROM ${fn}`
          );
          const desc = await rowsOf('DESCRIBE sales');
          const columns: Col[] = desc
            .filter((r) => str(r.column_name))
            .map((r) => ({
              kind: NUM_RE.test(str(r.column_type)) ? 'number' : 'string',
              name: str(r.column_name),
            }));
          const cnt = await rowsOf('SELECT COUNT(*) AS n FROM sales');
          activeRows = Number(normVal(cnt[0]?.n ?? 0));
          const distinctFilters: Record<string, string[]> = {};
          for (const col of FILTER_DIMENSIONS) {
            if (!columns.some((c) => c.name === col)) continue;
            const vs = await rowsOf(
              `SELECT DISTINCT ${col} AS v FROM sales WHERE ${col} IS NOT NULL ORDER BY 1 LIMIT 6`
            );
            distinctFilters[col] = vs
              .map((r) => String(normVal(r.v)))
              .filter(Boolean);
          }
          const fileSizeBytes =
            src.kind === 'csv'
              ? new TextEncoder().encode(src.text).byteLength
              : src.bytes.byteLength;
          return {
            columns,
            distinctFilters,
            fileName: src.fileName,
            fileSizeBytes,
            rowCount: activeRows,
          };
        } finally {
          await db.dropFile?.(vpath).catch(() => undefined);
        }
      }),
    query: async (
      rawSql: string,
      filters: NotebookFilters
    ): Promise<SqlQueryResult> => {
      const v = scanSql(rawSql, (p) => bindVal(p, (k) => filters[k]));
      if (!v.ok) return createSqlError(v.message, v.code);
      return enq(async () => {
        const t0 = performance.now();
        try {
          const res = await conn.query(v.normalizedSql);
          const { fields } = res.schema;
          const rows = res
            .toArray()
            .map((rec) =>
              Object.fromEntries(
                fields.map((f) => [f.name, normVal(rec[f.name], f.type?.scale)])
              )
            );
          const elapsedMs = Math.max(
            0.2,
            Number((performance.now() - t0).toFixed(1))
          );
          return {
            columns: fields.map((f) => f.name),
            elapsedMs,
            rows,
            scannedRows: activeRows,
          };
        } catch (error) {
          return createSqlError(
            error instanceof Error ? error.message : 'DuckDB query failed'
          );
        }
      });
    },
  };
}

export async function bootDuckDbWasmClient(): Promise<DuckDbWasmClient> {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    throw new Error('Web Workers unavailable');
  }
  const cdn = 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm';
  const st: {
    aborted?: boolean;
    conn?: DuckConn;
    db?: DuckDbInstance;
    timer?: ReturnType<typeof setTimeout>;
    url?: string;
    worker?: Worker;
  } = {};
  const boot = async () => {
    const mod = (await import(
      /* webpackIgnore: true */
      cdn
    )) as {
      AsyncDuckDB: new (l: unknown, w: Worker) => DuckDbInstance;
      getJsDelivrBundles: () => unknown;
      selectBundle: (b: unknown) => Promise<Record<string, string | null>>;
    };
    const b = await mod.selectBundle(mod.getJsDelivrBundles());
    if (!b.mainModule || !b.mainWorker) {
      throw new Error('DuckDB-WASM worker bundle unavailable');
    }
    const js = `importScripts(${JSON.stringify(b.mainWorker)});`;
    st.url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
    st.worker = new Worker(st.url);
    st.db = new mod.AsyncDuckDB({ log: () => undefined }, st.worker);
    await st.db.instantiate(b.mainModule, b.pthreadWorker ?? undefined);
    st.conn = await st.db.connect();
    if (st.aborted) throw new Error('DuckDB-WASM boot aborted');
    return createDuckDbClient(st.db, st.conn, st.worker);
  };
  try {
    const timeout = new Promise<never>((_resolve, reject) => {
      st.timer = setTimeout(
        () => reject(new Error('DuckDB-WASM boot timed out')),
        15_000
      );
    });
    return await Promise.race([boot(), timeout]);
  } catch (error) {
    st.aborted = true;
    await st.conn?.close().catch(() => undefined);
    await st.db?.terminate().catch(() => st.worker?.terminate());
    if (!st.db) st.worker?.terminate();
    throw error;
  } finally {
    clearTimeout(st.timer);
    if (st.url) URL.revokeObjectURL(st.url);
  }
}

export const formatCurrencyCompact = (n: number) => {
  const [a, s] = [Math.abs(n), n < 0 ? '-' : ''];
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}k`;
  return `${s}$${Math.round(a).toLocaleString('en-US')}`;
};
export const formatMeasure = (n: number, format: 'currency' | 'number') =>
  format === 'currency'
    ? formatCurrencyCompact(n)
    : formatCurrencyCompact(n).replace('$', '');
/** A custom file whose summed column is not money drops the `$` from its charts. */
export const chartFormatOf = (cols: readonly Col[]) =>
  isSalesSchema(cols) ||
  /\barr\b|amount|cost|mrr|price|revenue|spend|usd/i.test(
    cols.find((c) => c.kind === 'number')?.name ?? ''
  )
    ? 'currency'
    : 'number';
export const formatBytes = (b: number) =>
  b >= 1e6
    ? `${(b / 1e6).toFixed(1)} MB`
    : b >= 1000
      ? `${Math.round(b / 1000)} KB`
      : `${b} B`;

const chartFieldsOf = (res: SqlQueryResult | undefined, x = 'month') => {
  const xField = res?.columns[0] ?? x;
  const yField =
    res?.columns.find((c) => /^(?:revenue|mrr|sum_mrr|total)$/.test(c)) ??
    res?.columns[1] ??
    (res?.columns.length ? xField : 'revenue');
  return { xField, yField };
};

/** Projects SQL rows onto native `platejs/database/records` `ChartProjection`. */
export function toChartData(
  res: SqlQueryResult | undefined,
  chartType: 'bar' | 'line',
  horizontal = false,
  format: 'currency' | 'number' = 'currency'
) {
  const { xField, yField } = chartFieldsOf(res);
  const rows = !res || res.error ? [] : [...res.rows];
  const mi = (r: Record<string, number | string>) =>
    MONTHS.indexOf(String(r[xField]));
  if (xField === 'month' && rows.length > 1 && rows.every((r) => mi(r) >= 0)) {
    rows.sort((a, b) => mi(a) - mi(b));
  }
  const evaluated = rows.map((r, i) => ({
    file: { folder: '', name: `${i}`, path: `${i}` },
    formulas: {},
    id: `${i}`,
    values: {
      x: `${String(i).padStart(4, '0')}:${r[xField] ?? ''}`,
      y: decimal((Number(r[yField]) || 0).toFixed(4)),
    },
  }));
  const base = projectChartView(evaluated, {
    agg: 'sum',
    chartType,
    horizontal,
    xField: 'x',
    yField: 'y',
  });
  const projection: ChartProjection = {
    ...base,
    buckets: base.buckets.map((b, i) => ({
      ...b,
      count:
        Number(
          rows[i]?.account_months ??
            rows[i]?.accounts ??
            rows[i]?.count_rows ??
            1
        ) || 1,
      display: formatMeasure(Number(rows[i]?.[yField] ?? 0), format),
      label: String(rows[i]?.[xField] ?? ''),
    })),
    xField,
    yField,
  };
  return { projection, rows, xField, yField };
}

/** Reads the two live results as one line, so it moves with every filter. */
export function describeTakeaway(
  s: NotebookSummaryMetrics,
  primary: SqlQueryResult,
  breakdown: SqlQueryResult | undefined,
  format: 'currency' | 'number',
  preset?: PresetDatasetId | 'custom',
  filters?: NotebookFilters
): string {
  if (primary.error) return 'The revenue query did not run. Fix it below.';
  if (!primary.rows.length) return 'No rows match these filters.';
  if (!s.periodRevenue && !s.accounts) {
    return `${primary.scannedRows.toLocaleString('en-US')} rows loaded.`;
  }
  const show = (n: number) => formatMeasure(n, format);
  const isTrend = s.monthCount > 1;
  const scopeParts = filters
    ? [
        filters.region !== 'All' ? filters.region : '',
        filters.plan !== 'All' ? filters.plan : '',
        filters.quarter !== 'All' ? filters.quarter : '',
        filters.minMrr > 0
          ? `≥$${filters.minMrr.toLocaleString('en-US')} MRR`
          : '',
      ].filter(Boolean)
    : [];
  const scope = scopeParts.join(' · ');
  const isForecast = preset === 'usage-billing';
  let head = '';
  if (s.latestMonth) {
    const unit = format === 'currency' ? ' MRR' : '';
    const pct = Math.round((s.totalMrr / s.firstMrr - 1) * 100);
    const change =
      isTrend && s.firstMrr > 0
        ? `, ${pct < 0 ? `down ${Math.abs(pct)}%` : `up ${pct}%`} from ${s.firstMonth}`
        : '';
    if (isForecast) {
      head = scope
        ? `${scope} is forecast to close ${s.latestMonth} at ${show(s.totalMrr)}${unit}${change}`
        : `${s.latestMonth} is forecast to close at ${show(s.totalMrr)}${unit}${change}`;
    } else {
      head = scope
        ? `${scope} closed ${s.latestMonth} at ${show(s.totalMrr)}${unit}${change}`
        : `${s.latestMonth} closed at ${show(s.totalMrr)}${unit}${change}`;
    }
  } else {
    const count = s.accounts
      ? ` across ${s.accounts.toLocaleString('en-US')} rows`
      : '';
    head = `${scope ? `${scope}: ` : ''}${show(s.periodRevenue)} total${count}`;
  }
  if (breakdown?.rows.length) {
    const { xField, yField } = chartFieldsOf(breakdown);
    const valueOf = (r: Record<string, number | string>) =>
      Number(r[yField]) || 0;
    const top = breakdown.rows.reduce((x, y) =>
      valueOf(y) > valueOf(x) ? y : x
    );
    const topVal = valueOf(top);
    if (isTrend && s.periodRevenue > 0) {
      const share = Math.round((topVal / s.periodRevenue) * 100);
      return `${head}. ${top[xField]} ${isForecast ? 'drives' : 'drove'} ${share}% of ${s.monthCount}-month revenue.`;
    }
    return `${head}. ${top[xField]} ${isForecast ? 'leads' : 'led'} at ${show(topVal)}.`;
  }
  return `${head}.`;
}

export function serializeNotebookMarkdown(
  children: readonly ElementNode[],
  {
    chartMode,
    filters,
    results,
    table,
  }: {
    chartMode: ChartMode;
    filters: NotebookFilters;
    results: Record<string, SqlQueryResult>;
    table: NotebookTableMeta;
  }
): string {
  let title = 'FY25 SaaS Revenue, Jul–Dec';
  const hasExplicitInsight = children.some((n) => str(n.type) === 'sqlInsight');
  const blocks = children.flatMap((n) => {
    const [t, text] = [str(n.type), NodeApi.string(n).trim()];
    if (t === 'sqlQueryCell' && typeof n.cellId === 'string') {
      return [`\`\`\`sql name=${n.cellId}\n${str(n.sql).trim()}\n\`\`\``];
    }
    if (t === 'sqlInsight') {
      return [
        '<Insight query="revenue_by_month" breakdown="segment_breakdown" />',
      ];
    }
    if (t === 'sqlFilterBar') {
      const { dimensions, hasMinMrr } = filterControlsOf(table);
      const props = [
        ...(dimensions.length ? [`dimensions="${dimensions.join(', ')}"`] : []),
        ...(hasMinMrr ? ['minMrr'] : []),
      ];
      return props.length ? [`<Filters ${props.join(' ')} />`] : [];
    }
    if (t === 'sqlChart') {
      const [x0, x1] = groupColumnsOf(table.columns);
      const trend = chartFieldsOf(results.revenue_by_month, x0);
      const split = chartFieldsOf(results.segment_breakdown, x1);
      return [
        ...(hasExplicitInsight
          ? []
          : [
              '<Insight query="revenue_by_month" breakdown="segment_breakdown" />',
            ]),
        '<Metrics query="revenue_by_month" items="annual_run_rate, active_accounts, avg_mrr, expansion_mrr" />',
        `<Chart query="revenue_by_month" x="${trend.xField}" y="${trend.yField}" type="${chartMode}" />\n<Chart query="segment_breakdown" x="${split.xField}" y="${split.yField}" type="bar" orientation="horizontal" />`,
      ];
    }
    if (!text) return [];
    const h =
      t === 'heading'
        ? Math.min(6, Math.max(1, Number(n.level) || 1))
        : Number(/^h([1-6])$/.exec(t)?.[1] ?? 0);
    if (h) {
      if (h === 1) title = text;
      return [`${'#'.repeat(h)} ${text}`];
    }
    if (t === 'blockquote') return [`> ${text}`];
    return t === 'paragraph' || t === 'p' ? [text] : [];
  });
  return `---\ntitle: ${title}\ndataset: ${table.fileName}\ntable: sales\nrows: ${table.rowCount}\nengine: duckdb-wasm\nfilters:\n  region: ${filters.region}\n  plan: ${filters.plan}\n  quarter: ${filters.quarter}\n  min_mrr: ${filters.minMrr}\n---\n\n${blocks.join('\n\n')}\n`;
}
