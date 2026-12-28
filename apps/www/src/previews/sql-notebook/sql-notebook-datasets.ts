export type NotebookFilters = typeof DEFAULT_FILTERS;
export type PresetId = keyof typeof PRESETS;
export type TableColumn = { kind: 'number' | 'string'; name: string };
export type NotebookTable = ReturnType<typeof presetTable>;
export type OpenTable = { dataset: PresetId | 'custom'; table: NotebookTable };
export type NotebookCell = { id: string; sql: string };
export type MeasureFormat = 'currency' | 'number';

export const FILTER_DIMENSIONS = ['region', 'plan', 'quarter'] as const;
export const DEFAULT_FILTERS = {
  minMrr: 0,
  plan: 'All',
  quarter: 'All',
  region: 'All',
};

const COMMENT = [1, 2, 3, 4].reduce(
  (inner) => String.raw`\/\*(?:${inner}(?!\/\*|\*\/)[\s\S])*\*\/|`,
  ''
);
const LITERAL_RE = new RegExp(
  String.raw`${COMMENT}--[^\n]*|\b[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\$(\w*)\$[\s\S]*?\$\1\$|\$\w+`,
  'g'
);
const IO_FUNCTION_RE =
  /\b((?:read|write|parquet|ndjson|duckdb|pragma|http|s3|gcs|azure|iceberg|delta|sqlite|postgres|mysql)_\w*|(?:csv|json)_scan\w*|httpfs\w*|st_read\w*|glob|sniff_csv|getenv|current_setting|which_secret|query|query_table|load_aws_credentials)`?\s*\(/;
const WRITE_RE =
  /(?<!`)\b(alter|attach|begin|call|checkpoint|commit|copy|create|deallocate|delete|detach|drop|execute|export|grant|import|insert|install|load|merge|pragma|prepare|replace(?!\s*\()|reset|revoke|rollback|set|truncate|update|use|vacuum)\b(?!`)/;
const FILE_SCAN_RE =
  /\b(?:from|join)\s*\?|^\s*\?[^,]*\bjoin\b|\bfrom\b(?:(?!(?<!`)\b(?:select|values|where|group|having|qualify|window|order|limit|union|except|intersect)\b)[\s\S])*,\s*\?/;

function refusalOf(shape: string) {
  if (!shape) return 'Write a SELECT query to run.';
  if (/['"$]|\/\*/.test(shape)) return 'Unterminated SQL literal or comment.';
  const blocked = 'Read-only SQL policy blocked';
  if (shape.includes(';')) return `${blocked} chained statements.`;
  const write = WRITE_RE.exec(shape)?.[1];
  if (write) return `${blocked} ${write.toUpperCase()} statement.`;
  const reader = IO_FUNCTION_RE.exec(shape)?.[1];
  if (reader) return `${blocked} ${reader}().`;
  let rest = `(${shape})`;
  for (let level; (level = /\([^()]*\)/.exec(rest)?.[0]);) {
    if (FILE_SCAN_RE.test(level.slice(1, -1))) {
      return `${blocked} external/file scan.`;
    }
    rest = rest.replace(level, ' ');
  }
  return /^(?:select|with)\b/.test(shape)
    ? null
    : 'Only SELECT queries are permitted.';
}

export function compileSql(
  source: string,
  read: (key: keyof NotebookFilters) => unknown
) {
  const sql = source
    .replaceAll(LITERAL_RE, (raw) => {
      if (/^(?:--|\/\*)/.test(raw)) return ' ';
      const name = raw.toLowerCase();
      if (name === '$min_mrr') return `${Math.max(0, Number(read('minMrr')))}`;
      const dim = FILTER_DIMENSIONS.find((k) => name === `$${k}`);
      return dim ? `'${String(read(dim)).replaceAll("'", "''")}'` : raw;
    })
    .replace(/[;\s]+$/, '')
    .trim();
  const shape = sql
    .replaceAll(LITERAL_RE, (raw) =>
      /^"[^./:\\*]*"$/.test(raw)
        ? `\`${raw.slice(1, -1).replaceAll(/\W/g, '_')}\``
        : '?'
    )
    .toLowerCase();
  return { error: refusalOf(shape), sql };
}

export const PRESETS = {
  csv: {
    expansion: '0.10 + re * 0.16',
    fileName: 'fy26_forecast_75k.csv',
    monthScale: '[0.96, 1.01, 1.06, 1.11, 1.16, 1.22]',
    monthSkew: 0.9,
    note: 'Forecast assumptions preserve segment mix while stepping up enterprise seat expansion through Q4. Next step: stress-test EMEA and APAC ramp against Q3 pipeline coverage.',
    planCuts: [0.47, 0.79],
    priceScale: 1.12,
    rowCount: 75_000,
    seed: 91_407,
    title: 'FY26 Revenue Forecast, Jul–Dec',
  },
  parquet: {
    expansion: '0.08 + re * 0.24',
    fileName: 'saas_revenue_50k.parquet',
    monthScale: '[0.84, 0.91, 0.98, 1.06, 1.15, 1.28]',
    monthSkew: 0.85,
    note: 'Segment mix held steady across regions, with AI Labs and Fintech driving over half of recurring revenue. Next review: verify Enterprise renewal pacing before locking FY26 quota targets.',
    planCuts: [0.52, 0.84],
    priceScale: 1,
    rowCount: 50_000,
    seed: 42_026,
    title: 'FY25 SaaS Revenue, Jul–Dec',
  },
};

const SALES_COLUMNS: readonly TableColumn[] =
  'month quarter region plan segment account mrr expansion_mrr seats'
    .split(' ')
    .map((name, i) => ({ kind: i < 6 ? 'string' : 'number', name }));

const cellsOf = (
  where: string,
  ...queries: ReadonlyArray<readonly [by: string, values: string, tail: string]>
) =>
  queries.map(([by, values, tail], i): NotebookCell => ({
    id: ['revenue_by_month', 'segment_breakdown'][i],
    sql: `SELECT ${by}, ${values}COUNT(*) AS row_count\nFROM sales\n${where}GROUP BY ${by}\nORDER BY ${tail}`,
  }));

export const SALES_CELLS = cellsOf(
  `WHERE ($region = 'All' OR region = $region)\n  AND ($plan = 'All' OR plan = $plan)\n  AND ($quarter = 'All' OR quarter = $quarter)\n  AND mrr >= $min_mrr\n`,
  [
    'month',
    'SUM(mrr) AS revenue, SUM(expansion_mrr) AS expansion, ',
    "strptime(month, '%b') ASC",
  ],
  [
    'segment',
    'SUM(mrr) AS revenue, AVG(mrr) AS avg_mrr, ',
    'revenue DESC\nLIMIT 5',
  ]
);

const DISTINCT_FILTERS: Record<string, readonly string[]> = {
  plan: ['Starter', 'Pro', 'Enterprise'],
  quarter: ['Q3', 'Q4'],
  region: ['NA', 'EMEA', 'APAC'],
};
export const presetTable = (id: PresetId) => ({
  columns: SALES_COLUMNS,
  distinctFilters: DISTINCT_FILTERS,
  fileName: PRESETS[id].fileName,
  rowCount: PRESETS[id].rowCount,
});

export function presetSql(id: PresetId): string {
  const p = PRESETS[id];
  const h = (s: number) =>
    `((hash(i * ${s} + ${p.seed}) % 1000000) / 1000000.0)`;
  const pick = (s: number, cuts: readonly number[]) =>
    `CASE ${cuts.map((c, i) => `WHEN ${h(s)} < ${c} THEN ${i + 1}`).join(' ')} ELSE ${cuts.length + 1} END`;
  return `CREATE OR REPLACE TABLE sales AS WITH raw AS (SELECT i, least(6, 1 + floor(pow(${h(7)}, ${p.monthSkew}) * 6)::INTEGER) AS m, ${pick(13, [0.48, 0.81])} AS r, ${pick(17, p.planCuts)} AS p, ${pick(23, [0.32, 0.58, 0.78, 0.91])} AS s, 0.58 + ${h(29)} * 1.15 AS spread, ${h(31)} AS re, ${h(37)} AS rs FROM range(${p.rowCount}) AS t(i)), priced AS (SELECT *, round(([420, 2150, 8600])[p] * ${p.priceScale} * ([1.24, 0.94, 0.78])[r] * (${p.monthScale})[m] * spread)::INTEGER AS mrr FROM raw) SELECT (['Jul','Aug','Sep','Oct','Nov','Dec'])[m] AS month, CASE WHEN m <= 3 THEN 'Q3' ELSE 'Q4' END AS quarter, (['NA','EMEA','APAC'])[r] AS region, (['Starter','Pro','Enterprise'])[p] AS plan, (['AI Labs','Fintech','DevTools','Retail','Health'])[s] AS segment, (['Northstar','Vanguard','Meridian','Helios','Kestrel','Cobalt','Redwood','Lattice'])[1 + (i % 8)] || ' ' || (['Cloud','Labs','Systems','AI','Data','Pay','Ops','Grid'])[1 + ((i // 8) % 8)] AS account, mrr, round(mrr * CASE p WHEN 3 THEN ${p.expansion} WHEN 2 THEN 0.03 + re * 0.14 ELSE -0.02 + re * 0.08 END)::INTEGER AS expansion_mrr, CASE p WHEN 3 THEN 40 + floor(rs * 210) WHEN 2 THEN 10 + floor(rs * 38) ELSE 2 + floor(rs * 10) END::INTEGER AS seats FROM priced`;
}

const isSalesTable = (columns: readonly TableColumn[]) =>
  ['month', 'mrr', 'expansion_mrr', 'segment', ...FILTER_DIMENSIONS].every(
    (name) => columns.some((column) => column.name === name)
  );
const measureOf = (columns: readonly TableColumn[]) =>
  columns.find((column) => column.kind === 'number')?.name;

export function groupColumnsOf(columns: readonly TableColumn[]) {
  if (isSalesTable(columns)) return ['month', 'segment'] as const;
  const [first = columns[0], second = first] = columns.filter(
    (c) => c.kind === 'string'
  );
  return [first.name, second.name] as const;
}

export function cellsFor(columns: readonly TableColumn[]) {
  if (isSalesTable(columns)) return SALES_CELLS;
  const quote = (name: string) =>
    /^\w+$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
  const [trend, split] = groupColumnsOf(columns).map(quote);
  const measure = measureOf(columns);
  const sum = measure ? `SUM(${quote(measure)}) AS revenue, ` : '';
  const both = measure ? `${sum}AVG(${quote(measure)}) AS avg_value, ` : '';
  const order = `${measure ? 'revenue' : 'row_count'} DESC\nLIMIT`;
  return cellsOf('', [trend, sum, `${order} 12`], [split, both, `${order} 5`]);
}

export const filterControlsOf = (table: NotebookTable) => ({
  dimensions: FILTER_DIMENSIONS.filter((k) => table.distinctFilters[k]?.length),
  hasMinMrr: table.columns.some((column) => column.name === 'mrr'),
});

export const MONEY_RE =
  /\barr\b|amount|cost|expansion|mrr|price|revenue|spend|usd/i;
export const measureFormatOf = (columns: readonly TableColumn[]) =>
  isSalesTable(columns) || MONEY_RE.test(measureOf(columns) ?? '')
    ? 'currency'
    : 'number';

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const proseFor = ({ dataset, table }: OpenTable) =>
  dataset !== 'custom'
    ? PRESETS[dataset]
    : {
        note: `Local DuckDB-WASM analysis over ${table.fileName}.`,
        title:
          table.fileName
            .split(/\.[^.]+$/)[0]
            .split(/[^\p{L}\p{N}]+/u)
            .filter(Boolean)
            .map(capitalize)
            .join(' ') || 'Untitled',
      };
