import { type CalcCustomRef, createCalcGraph } from 'platejs/calc';

export type PresetDatasetId = 'saas-revenue' | 'usage-billing';
export type NotebookFilters = typeof DEFAULT_NOTEBOOK_FILTERS;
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
export type DuckDbInstance = {
  connect: () => Promise<{
    close: () => Promise<void>;
    query: (sql: string) => Promise<{
      schema: {
        fields: ReadonlyArray<{ name: string; type?: { scale?: number } }>;
      };
      toArray: () => ReadonlyArray<Record<string, unknown>>;
    }>;
  }>;
  dropFile?: (name: string) => Promise<void>;
  instantiate: (mainModule: string, pthreadWorker?: string) => Promise<void>;
  registerFileBuffer: (name: string, buffer: Uint8Array) => Promise<void>;
  registerFileText: (name: string, text: string) => Promise<void>;
  terminate: () => Promise<void>;
};
type Conn = Awaited<ReturnType<DuckDbInstance['connect']>>;
export type DuckDbWasmClient = ReturnType<typeof createDuckDbClient>;

export const DEFAULT_NOTEBOOK_FILTERS = {
  minMrr: 0,
  plan: 'All',
  quarter: 'All',
  region: 'All',
};
export const EMPTY_SUMMARY = {
  accounts: 0,
  avgMrr: 0,
  expansionMrr: 0,
  totalArr: 0,
  totalMrr: 0,
};
export const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(
  ' '
);
const SALES_COLS: ReadonlyArray<{ kind: 'number' | 'string'; name: string }> =
  'month quarter region plan segment account mrr expansion_mrr seats'
    .split(' ')
    .map((name, i) => ({ kind: i < 6 ? 'string' : 'number', name }));
const WHERE =
  "WHERE ($region = 'All' OR region = $region)\n  AND ($plan = 'All' OR plan = $plan)\n  AND ($quarter = 'All' OR quarter = $quarter)\n  AND mrr >= $min_mrr";
export const DEFAULT_SQL_CELLS: readonly NotebookCellSpec[] = [
  {
    id: 'revenue_by_month',
    sql: `SELECT month, SUM(mrr) AS revenue, SUM(expansion_mrr) AS expansion, COUNT(*) AS accounts\nFROM sales\n${WHERE}\nGROUP BY month\nORDER BY month ASC`,
  },
  {
    id: 'segment_breakdown',
    sql: `SELECT segment, SUM(mrr) AS revenue, AVG(mrr) AS avg_mrr, COUNT(*) AS accounts\nFROM sales\n${WHERE}\nGROUP BY segment\nORDER BY revenue DESC\nLIMIT 5`,
  },
];

export function createPresetTableMeta(presetId: PresetDatasetId) {
  const u = presetId === 'usage-billing';
  const distinctFilters: Record<string, readonly string[]> = {
    plan: ['Starter', 'Pro', 'Enterprise'],
    quarter: ['Q3', 'Q4'],
    region: ['NA', 'EMEA', 'APAC'],
  };
  return {
    columns: SALES_COLS,
    distinctFilters,
    fileName: u ? 'eu_usage_50k.csv' : 'saas_revenue_50k.parquet',
    fileSizeBytes: u ? 3_124_800 : 1_482_400,
    rowCount: 50_000,
  };
}

export function buildPresetSql(presetId: PresetDatasetId): string {
  const [s, mPow, mult, r1, r2, p1, p2] =
    presetId === 'usage-billing'
      ? [91_407, 0.72, 1.18, 0.36, 0.76, 0.4, 0.75]
      : [42_026, 0.85, 1, 0.48, 0.81, 0.52, 0.84];
  const h = (k: number) => `((hash(i * ${k} + ${s}) % 1000000) / 1000000.0)`;
  return `CREATE OR REPLACE TABLE sales AS WITH raw AS (SELECT i, least(6, 1 + floor(pow(${h(7)}, ${mPow}) * 6)::INTEGER) AS m, CASE WHEN ${h(13)} < ${r1} THEN 1 WHEN ${h(13)} < ${r2} THEN 2 ELSE 3 END AS r, CASE WHEN ${h(17)} < ${p1} THEN 1 WHEN ${h(17)} < ${p2} THEN 2 ELSE 3 END AS p, CASE WHEN ${h(23)} < 0.32 THEN 4 WHEN ${h(23)} < 0.58 THEN 2 WHEN ${h(23)} < 0.78 THEN 3 WHEN ${h(23)} < 0.91 THEN 1 ELSE 5 END AS sg, 0.58 + ${h(29)} * 1.15 AS sp, ${h(31)} AS re, ${h(37)} AS rs FROM range(50000) AS t(i)), priced AS (SELECT (['Jul','Aug','Sep','Oct','Nov','Dec'])[m] AS month, CASE WHEN m <= 3 THEN 'Q3' ELSE 'Q4' END AS quarter, (['NA','EMEA','APAC'])[r] AS region, (['Starter','Pro','Enterprise'])[p] AS plan, (['SaaS','Fintech','DevTools','AI Labs','Health'])[sg] AS segment, (['Northstar','Vanguard','Meridian','Helios','Kestrel','Cobalt','Redwood','Lattice'])[1 + (i % 8)] || ' ' || (['Cloud','Labs','Systems','AI','Data','Pay','Ops','Grid'])[1 + ((i // 8) % 8)] AS account, p, re, rs, round(([420, 2150, 8600])[p] * ${mult} * ([1.24, 0.94, 0.78])[r] * ([0.84, 0.91, 0.98, 1.06, 1.15, 1.28])[m] * sp)::INTEGER AS mrr FROM raw) SELECT month, quarter, region, plan, segment, account, mrr, round(mrr * CASE WHEN p = 3 THEN 0.08 + re * 0.24 WHEN p = 2 THEN 0.03 + re * 0.14 ELSE -0.02 + re * 0.08 END)::INTEGER AS expansion_mrr, CASE WHEN p = 3 THEN 40 + floor(rs * 210)::INTEGER WHEN p = 2 THEN 10 + floor(rs * 38)::INTEGER ELSE 2 + floor(rs * 10)::INTEGER END AS seats FROM priced`;
}

export function buildCellsForSchema(
  cols: NotebookTableMeta['columns']
): readonly NotebookCellSpec[] {
  const names = new Set(cols.map((c) => c.name));
  if (
    'month mrr expansion_mrr region plan quarter segment'
      .split(' ')
      .every((c) => names.has(c))
  ) {
    return DEFAULT_SQL_CELLS;
  }
  const q = (n: string) =>
    /^[a-zA-Z_]\w*$/.test(n) ? n : `"${n.replace(/"/g, '""')}"`;
  const [d0, d1] = cols.filter((c) => c.kind === 'string');
  const m = cols.find((c) => c.kind === 'number');
  const sel = (d: typeof m, ex: string, n: number) =>
    d && m
      ? `SELECT ${q(d.name)}, SUM(${q(m.name)}) AS revenue${ex}, COUNT(*) AS accounts\nFROM sales\nGROUP BY ${q(d.name)}\nORDER BY revenue DESC\nLIMIT ${n}`
      : `SELECT * FROM sales LIMIT ${n}`;
  return [
    { id: 'revenue_by_month', sql: sel(d0 ?? cols[0], '', 12) },
    {
      id: 'segment_breakdown',
      sql: sel(
        d1 ?? d0 ?? cols[0],
        m ? `, AVG(${q(m.name)}) AS avg_value` : '',
        5
      ),
    },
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
const str = (v: unknown, fb = '') => (typeof v === 'string' ? v : fb);
const no = (code: NonNullable<SqlQueryResult['policyCode']>, msg: string) => ({
  code,
  message: code === 'syntax' ? msg : `Read-only SQL policy blocked ${msg}`,
  ok: false as const,
});
const syn = (m: string) => no('syntax', m);
const bindVal = (p: string, read: (k: keyof NotebookFilters) => unknown) =>
  p === 'min_mrr'
    ? String(Math.max(0, Math.round(Number(read('minMrr') ?? 0) || 0)))
    : p === 'region' || p === 'plan' || p === 'quarter'
      ? `'${str(read(p), 'All').replace(/'/g, "''")}'`
      : undefined;

/** Single-pass SQL tokenizer fence blocking writes, chaining, SSRF/file I/O, and replacement scans. */
function scanSql(sql: string, getParam?: (name: string) => string | undefined) {
  let [out, cur, fm, d, sawSemi] = ['', 0, 0, 0, false];
  let first: [string, string] | null = null;
  let prev: [string, string] | null = null;
  TOK_RE.lastIndex = 0;
  while (TOK_RE.lastIndex < sql.length) {
    const s = TOK_RE.lastIndex;
    const raw = TOK_RE.exec(sql)?.[0];
    if (!raw || /^\s/.test(raw)) continue;
    let e = TOK_RE.lastIndex;
    if (raw === '/*' || raw.startsWith('--')) {
      if (raw === '/*') {
        let depth = 1;
        while (e < sql.length && depth > 0) {
          const p = sql.slice(e, e + 2);
          depth += p === '/*' ? 1 : p === '*/' ? -1 : 0;
          e += p === '/*' || p === '*/' ? 2 : 1;
        }
        if (depth > 0) return syn('Unterminated block comment.');
        TOK_RE.lastIndex = e;
      }
      out += `${sql.slice(cur, s)} `;
      cur = e;
      continue;
    }
    if (raw === "'" || raw === '"') return syn('Unterminated SQL literal.');
    let [k, v] = ['o', raw];
    if (raw.length >= 2 && raw.startsWith('$') && raw.endsWith('$')) {
      const close = sql.indexOf(raw, e);
      if (close === -1) return syn('Unterminated dollar-quoted string.');
      TOK_RE.lastIndex = close + raw.length;
      [k, v] = ['s', ''];
    } else if (raw.startsWith("'") || /^[eE]'/.test(raw)) [k, v] = ['s', ''];
    else if (raw.startsWith('"')) {
      [k, v] = ['q', raw.slice(1, -1).replace(/""/g, '"').toLowerCase()];
    } else if (raw.startsWith('$') && raw.length > 1) {
      [k, v] = ['p', raw.slice(1).toLowerCase()];
    } else if (/^[a-zA-Z_]/.test(raw)) [k, v] = ['i', raw.toLowerCase()];
    const isRep = prev?.[0] === 'i' && prev[1] === 'replace';
    if (isRep && v !== '(') return no('write-blocked', 'REPLACE statement.');
    if (k === 'o' && v === ';') {
      sawSemi = true;
      prev = [k, v];
      continue;
    }
    if (sawSemi) return no('multi-statement', 'chained statements.');
    const pk = prev?.[0];
    if (
      prev &&
      (pk === 'i' || pk === 'q') &&
      v === '(' &&
      IO_FN_RE.test(prev[1])
    ) {
      return no('ssrf-blocked', `${prev[1]}().`);
    }
    if (k === 'i' && WRITES_RE.test(v)) {
      return no('write-blocked', `${v.toUpperCase()} statement.`);
    }
    if (k === 'o' && v === '(') d += 1;
    else if (k === 'o' && v === ')') {
      fm &= ~(1 << d);
      d = Math.max(0, d - 1);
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
    if (rep !== undefined) {
      out += sql.slice(cur, s) + rep;
      cur = e;
    }
  }
  if (!first) return syn('Write a SELECT query to run.');
  if (prev?.[0] === 'i' && prev[1] === 'replace') {
    return no('write-blocked', 'REPLACE statement.');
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
      const res = ctx.read(
        ref(`c:res:${str(ctx.read(ref('c:primary')), 'revenue_by_month')}`)
      ) as SqlQueryResult | undefined;
      if (!res || res.error || !res.rows.length) return EMPTY_SUMMARY;
      let [mrr, exp, acc] = [0, 0, 0];
      for (const r of res.rows) {
        mrr += Number(r.revenue ?? r.mrr ?? r.sum_mrr ?? 0) || 0;
        exp += Number(r.expansion ?? r.expansion_mrr ?? 0) || 0;
        acc += Number(r.accounts ?? r.count_rows ?? 0) || 0;
      }
      return {
        accounts: acc,
        avgMrr: acc > 0 ? Math.round(mrr / acc) : 0,
        expansionMrr: exp,
        totalArr: mrr * 12,
        totalMrr: mrr,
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
      for (const [k, v] of Object.entries(filters)) {
        g.setInput(ref(`f:${k}`), v);
      }
      g.setInput(ref('ds:v'), dv);
      g.setInput(ref('c:primary'), cells[0]?.id ?? 'revenue_by_month');
      for (const id of [...ids]) {
        if (next.has(id)) continue;
        for (const p of ['c:plan:', 'c:sql:', 'c:res:']) {
          g.removeNode(ref(p + id));
        }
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
            const r = (k: keyof NotebookFilters) => ctx.read(ref(`f:${k}`));
            const v = scanSql(str(ctx.read(sn)), (p) => bindVal(p, r));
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

const NUM_RE =
  /^(?:TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|DOUBLE|REAL|DECIMAL|NUMERIC)/i;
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
  conn: Conn,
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
    const r = await conn.query(sql);
    return r.toArray();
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
        const isCsv = src.kind === 'csv';
        const vpath = `upload_${src.version}.${src.kind}`;
        await (isCsv
          ? db.registerFileText(vpath, src.text)
          : db.registerFileBuffer(vpath, src.bytes));
        try {
          await conn.query(
            `CREATE OR REPLACE TABLE sales AS SELECT * FROM ${isCsv ? `read_csv_auto('${vpath}', header=true)` : `read_parquet('${vpath}')`}`
          );
          const desc = await rowsOf('DESCRIBE sales');
          const columns: Array<{ kind: 'number' | 'string'; name: string }> =
            desc
              .filter((r) => str(r.column_name))
              .map((r) => ({
                kind: NUM_RE.test(str(r.column_type)) ? 'number' : 'string',
                name: str(r.column_name),
              }));
          const cnt = await rowsOf('SELECT COUNT(*) AS n FROM sales');
          activeRows = Number(normVal(cnt[0]?.n ?? 0));
          const distinctFilters: Record<string, string[]> = {};
          for (const col of ['region', 'plan', 'quarter']) {
            if (!columns.some((c) => c.name === col)) continue;
            const fr = await rowsOf(
              `SELECT DISTINCT ${col} AS v FROM sales WHERE ${col} IS NOT NULL ORDER BY 1 LIMIT 6`
            );
            distinctFilters[col] = fr
              .map((r) => String(normVal(r.v)))
              .filter(Boolean);
          }
          const fileSizeBytes = isCsv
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
          const rows = res.toArray().map((rec) => {
            const o: Record<string, number | string> = {};
            for (const f of fields) {
              o[f.name] = normVal(rec[f.name], f.type?.scale);
            }
            return o;
          });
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
  const urlStr: string =
    'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm';
  const r: {
    aborted?: boolean;
    conn?: Conn;
    db?: DuckDbInstance;
    timer?: ReturnType<typeof setTimeout>;
    url?: string;
    worker?: Worker;
  } = {};
  const boot = async () => {
    const mod = (await import(
      /* webpackIgnore: true */
      urlStr
    )) as {
      AsyncDuckDB: new (l: unknown, w: Worker) => DuckDbInstance;
      getJsDelivrBundles: () => unknown;
      selectBundle: (b: unknown) => Promise<Record<string, string | null>>;
    };
    const b = await mod.selectBundle(mod.getJsDelivrBundles());
    if (!b.mainModule || !b.mainWorker) {
      throw new Error('DuckDB-WASM worker bundle unavailable');
    }
    const code = `importScripts(${JSON.stringify(b.mainWorker)});`;
    r.url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    r.worker = new Worker(r.url);
    r.db = new mod.AsyncDuckDB({ log: () => undefined }, r.worker);
    await r.db.instantiate(b.mainModule, b.pthreadWorker ?? undefined);
    r.conn = await r.db.connect();
    if (r.aborted) throw new Error('DuckDB-WASM boot aborted');
    return createDuckDbClient(r.db, r.conn, r.worker);
  };
  try {
    return await Promise.race([
      boot(),
      new Promise<never>((_resolve, reject) => {
        r.timer = setTimeout(
          () => reject(new Error('DuckDB-WASM boot timed out')),
          15_000
        );
      }),
    ]);
  } catch (error) {
    r.aborted = true;
    await r.conn?.close().catch(() => undefined);
    await r.db?.terminate().catch(() => r.worker?.terminate());
    if (!r.db) r.worker?.terminate();
    throw error;
  } finally {
    clearTimeout(r.timer);
    if (r.url) URL.revokeObjectURL(r.url);
  }
}

export const formatCurrencyCompact = (n: number) => {
  const [a, s] = [Math.abs(n), n < 0 ? '-' : ''];
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}k`;
  return `${s}$${Math.round(a).toLocaleString('en-US')}`;
};
export const formatBytes = (b: number) =>
  b >= 1e6
    ? `${(b / 1e6).toFixed(1)} MB`
    : b >= 1000
      ? `${Math.round(b / 1000)} KB`
      : `${b} B`;

type DocNode = Record<string, unknown> & {
  children?: readonly DocNode[];
  text?: string;
  type?: string;
};
const inline = (ns?: readonly DocNode[]): string =>
  (ns ?? [])
    .map((n) => (typeof n.text === 'string' ? n.text : inline(n.children)))
    .join('');

export function serializeNotebookMarkdown(
  children: readonly DocNode[],
  table: NotebookTableMeta,
  filters: NotebookFilters,
  summary: NotebookSummaryMetrics
): string {
  let title = 'Q4 SaaS Revenue Notebook';
  const blocks: string[] = [];
  for (const n of children) {
    const [type, text] = [n.type ?? '', inline(n.children).trim()];
    const m = /^h([1-6])$/.exec(type);
    const h =
      type === 'heading'
        ? Math.min(6, Math.max(1, Number(n.level) || 1))
        : m
          ? Number(m[1])
          : 0;
    if (h && text) {
      if (h === 1) title = text;
      blocks.push(`${'#'.repeat(h)} ${text}`);
    } else if ((type === 'paragraph' || type === 'p') && text) {
      blocks.push(text);
    } else if (type === 'blockquote' && text) blocks.push(`> ${text}`);
    else if (type === 'sqlQueryCell' && typeof n.cellId === 'string') {
      blocks.push(`\`\`\`sql name=${n.cellId}\n${str(n.sql).trim()}\n\`\`\``);
    } else if (type === 'sqlChart') {
      blocks.push(
        `<!-- Live ARR: ${formatCurrencyCompact(summary.totalArr)} · ${summary.accounts.toLocaleString('en-US')} rows -->\n<Chart query="revenue_by_month" x="month" y="revenue" type="bar" />`
      );
    }
  }
  return `---\ntitle: ${title}\ndataset: ${table.fileName}\nrows: ${table.rowCount}\nengine: duckdb-wasm\nfilters:\n  region: ${filters.region}\n  plan: ${filters.plan}\n  quarter: ${filters.quarter}\n  min_mrr: ${filters.minMrr}\n---\n\n${blocks.join('\n\n')}\n`;
}
