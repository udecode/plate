import { type ElementNode, isElementNode, type NodeJSON } from 'platejs';
import { decimal, projectChartView } from 'platejs/database/records';
import { type CalcCustomRef, createCalcGraph } from 'platejs/labs/calc';

import * as data from './sql-notebook-datasets';
import type { SqlQueryResult, SqlRow } from './sql-notebook-duckdb';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

type ChartMode = 'bar' | 'line' | 'table';
export type NotebookState = typeof INITIAL_STATE;
type NotebookControls = {
  patch: (state: Partial<NotebookState>) => void;
  runCell: (cellId: string, sql: string) => void;
};

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const UNITS = [
  [1e9, 2, 'B'],
  [1e6, 1, 'M'],
  [1e3, 1, 'k'],
] as const;

export const formatCount = (n: number) => n.toLocaleString('en-US');

export function formatMeasure(
  n: number,
  format: data.MeasureFormat = 'currency',
  scaleBy = n
) {
  const unit = UNITS.find(([size]) => Math.abs(scaleBy) >= size);
  const abs = Math.abs(n);
  const text = unit
    ? `${(abs / unit[0]).toFixed(unit[1])}${unit[2]}`
    : formatCount(Math.round(abs));
  return `${n < 0 ? '-' : ''}${format === 'currency' ? '$' : ''}${text}`;
}

function summarize(rows: readonly SqlRow[] = []) {
  const isMonthly = rows.every((r) => MONTHS.includes(`${r.month}`));
  const months = MONTHS.filter(
    (m) => isMonthly && rows.some((r) => r.month === m)
  );
  const [firstMonth = '', latestMonth = ''] = [months.at(0), months.at(-1)];
  const total = (read: (r: SqlRow) => unknown, m = '') =>
    rows
      .filter((r) => !m || r.month === m)
      .reduce((s, r) => s + (Number(read(r)) || 0), 0);
  const rev = (r: SqlRow) => r.revenue ?? r.mrr;
  const accounts = total(
    (r) => r.row_count ?? r.rows ?? r.accounts,
    latestMonth
  );
  const totalMrr = total(rev, latestMonth);
  return {
    accounts,
    avgMrr: accounts ? Math.round(totalMrr / accounts) : 0,
    expansionMrr: total((r) => r.expansion, latestMonth),
    firstMonth,
    firstMrr: firstMonth ? total(rev, firstMonth) : 0,
    latestMonth,
    monthCount: months.length,
    periodRevenue: total(rev),
    totalArr: totalMrr * 12,
    totalMrr,
  };
}

export const INITIAL_STATE = {
  chartMode: 'bar' as ChartMode,
  controls: null as NotebookControls | null,
  dataset: 'parquet' as data.OpenTable['dataset'],
  filters: data.DEFAULT_FILTERS,
  loading: null as string | null,
  notice: null as string | null,
  results: {} as Record<string, SqlQueryResult>,
  status: 'booting' as 'booting' | 'offline' | 'ready',
  summary: summarize(),
  table: data.presetTable('parquet'),
  viewMode: 'notebook' as 'markdown' | 'notebook',
};

export function createNotebookDag() {
  const graph = createCalcGraph<unknown>();
  const at = (id: string): CalcCustomRef => ({ id, kind: 'custom' });
  graph.setFormula(at('summary'), {
    compute: (ctx) =>
      summarize(
        (
          ctx.read(at(`result:${String(ctx.read(at('first')))}`)) as
            | SqlQueryResult
            | undefined
        )?.rows
      ),
  });
  return {
    setResult(id: string, result: SqlQueryResult) {
      graph.setInput(at(`result:${id}`), result);
      return graph.get(at('summary')) as NotebookState['summary'];
    },
    sync(
      cells: readonly data.NotebookCell[],
      filters: data.NotebookFilters,
      table: number
    ) {
      for (const [k, v] of Object.entries({
        ...filters,
        first: cells[0]?.id,
        table,
      })) {
        graph.setInput(at(k), v);
      }
      for (const { id, sql } of cells) {
        graph.setInput(at(`sql:${id}`), sql);
        if (graph.has(at(`bound:${id}`))) continue;
        graph.setFormula(at(`bound:${id}`), {
          compute: (c) =>
            JSON.stringify([
              c.read(at('table')),
              data.compileSql(String(c.read(at(`sql:${id}`))), (k) =>
                c.read(at(k))
              ),
            ]),
        });
      }
      const ids = new Set(
        graph.flush().changed.map((r) => r.kind === 'custom' && r.id)
      );
      return cells.flatMap(({ id }) => (ids.has(`bound:${id}`) ? id : []));
    },
  };
}

function axesOf(result: SqlQueryResult | undefined, label = 'month') {
  const columns = result?.columns.length ? result.columns : [label, 'revenue'];
  const [xField, second = xField] = columns;
  const isMeasure = (name: string) =>
    /^(?:revenue|mrr|sum_mrr|total)$/.test(name);
  return { xField, yField: columns.find(isMeasure) ?? second };
}

export function pointsOf(result: SqlQueryResult | undefined) {
  const { xField, yField } = axesOf(result);
  const points = (result?.rows ?? []).map((row) => ({
    label: `${row[xField] ?? ''}`,
    month: MONTHS.indexOf(`${row[xField]}`),
    value: Number(row[yField]) || 0,
  }));
  return points.every(({ month }) => month >= 0)
    ? points.toSorted((a, b) => a.month - b.month)
    : points;
}

export function toChartProjection(
  result: SqlQueryResult | undefined,
  mode: ChartMode,
  format: data.MeasureFormat = 'currency'
) {
  const points = pointsOf(result);
  const rows = points.map(({ value }, i) => {
    const id = `${i}`.padStart(6, '0');
    return {
      file: { folder: '', name: id, path: id },
      formulas: {},
      id,
      values: { x: id, y: decimal(value.toFixed(4)) },
    };
  });
  const projection = projectChartView(rows, {
    agg: 'sum',
    chartType: mode === 'line' ? 'line' : 'bar',
    xField: 'x',
    yField: 'y',
  });
  return {
    ...projection,
    ...axesOf(result),
    buckets: projection.buckets.map((bucket, i) => ({
      ...bucket,
      display: formatMeasure(points[i].value, format),
      label: points[i].label,
    })),
  };
}

export function toDataTable(
  { columns, rows }: SqlQueryResult,
  format: data.MeasureFormat
) {
  const maxes = columns.map((name) =>
    Math.max(...rows.map((r) => Math.abs(Number(r[name]) || 0)))
  );
  return {
    caption: 'Revenue by month',
    footer: null,
    header: columns.map((n) => data.capitalize(n.replaceAll('_', ' '))),
    numeric: columns.map((n) => typeof rows[0]?.[n] === 'number'),
    rowHeaderCount: 0,
    rows: rows.map((row) =>
      columns.map((name, i) => {
        const v = row[name] ?? '';
        if (typeof v === 'string') return v;
        return format === 'currency' && data.MONEY_RE.test(name)
          ? formatMeasure(v, format, maxes[i])
          : formatCount(v);
      })
    ),
  };
}

const CLAUSE_STOP_RE =
  /\b(?:group\s+by|having|window|qualify|order\s+by|limit|offset|union|except|intersect)\b/i;

function normalizeSqlScope(sql: string) {
  let out = '';
  let top = '';
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      top += ' ';
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          out += sql[i + 1];
          top += ' ';
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      top += ' ';
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    const normalized = /\s/.test(ch) ? ' ' : ch.toLowerCase();
    if (normalized === ' ' && (out.length === 0 || out.endsWith(' '))) {
      continue;
    }
    top += depth === 0 ? normalized : ' ';
    out += normalized;
  }
  const clean = out.trimEnd();
  const cleanTop = top.slice(0, clean.length);
  const fromMatch = /\bfrom\b/.exec(cleanTop);
  if (!fromMatch) return null;
  const selectMatch = /\bselect\b/.exec(cleanTop);
  const ctePrefix =
    selectMatch && selectMatch.index > 0
      ? clean.slice(0, selectMatch.index).trim()
      : '';
  const tailTop = cleanTop.slice(fromMatch.index);
  const stopMatch = CLAUSE_STOP_RE.exec(tailTop);
  const fromWhere = clean
    .slice(
      fromMatch.index,
      stopMatch ? fromMatch.index + stopMatch.index : clean.length
    )
    .trim();
  return {
    hasLimit: /\b(?:limit|offset)\b/.test(tailTop),
    hasPostFilter: /\b(?:having|qualify|union|except|intersect)\b/.test(
      tailTop
    ),
    scope: `${ctePrefix}\0${fromWhere}`,
  };
}

export function hasAlignedBreakdownScope(notebook: NotebookState): boolean {
  const { results, summary: s } = notebook;
  const primary = results.revenue_by_month;
  const split = results.segment_breakdown;
  if (!primary || !split || primary.error || split.error) return false;
  if (s.periodRevenue <= 0) return false;

  const segments = pointsOf(split);
  if (!segments.length || segments.some((p) => p.value < 0)) return false;

  const segmentTotal = segments.reduce((sum, p) => sum + p.value, 0);
  const tolerance = Math.max(1, s.periodRevenue * 0.005);
  if (segmentTotal <= 0 || segmentTotal > s.periodRevenue + tolerance) {
    return false;
  }

  if (primary.sql && split.sql) {
    const primaryScope = normalizeSqlScope(primary.sql);
    const splitScope = normalizeSqlScope(split.sql);
    if (!primaryScope || !splitScope) return false;
    if (
      primaryScope.hasPostFilter ||
      splitScope.hasPostFilter ||
      primaryScope.hasLimit ||
      primaryScope.scope !== splitScope.scope
    ) {
      return false;
    }
    if (
      !splitScope.hasLimit &&
      Math.abs(segmentTotal - s.periodRevenue) > tolerance
    ) {
      return false;
    }
  }

  return true;
}

export function describeTakeaway(notebook: NotebookState): string | null {
  const { filters, results, summary: s, table } = notebook;
  const primary = results.revenue_by_month;
  if (!primary) return null;
  if (primary.error) return 'The revenue query did not run. Fix it below.';
  if (!primary.rows.length) return 'No rows match these filters.';
  if (!s.periodRevenue) return `${formatCount(table.rowCount)} rows loaded.`;

  const format = data.measureFormatOf(table.columns);
  const show = (n: number) => formatMeasure(n, format);
  const [closed, led, drove] =
    notebook.dataset === 'csv'
      ? ['is forecast to close', 'leads', 'drives']
      : ['closed', 'led', 'drove'];
  const scope = [
    ...data.FILTER_DIMENSIONS.map((key) => filters[key]),
    filters.minMrr && `≥$${formatCount(filters.minMrr)} MRR`,
  ]
    .filter((part) => part && part !== 'All')
    .join(' · ');
  const month = s.latestMonth;
  let head = `${scope && `${scope}: `}${show(s.periodRevenue)} total`;
  if (month) {
    head = `${scope ? `${scope} ${closed} ${month}` : `${month} ${closed}`} at ${show(s.totalMrr)}${format === 'currency' ? ' MRR' : ''}`;
    if (s.monthCount > 1 && s.firstMrr > 0) {
      const pct = Math.round((s.totalMrr / s.firstMrr - 1) * 100);
      head += `, ${pct < 0 ? 'down' : 'up'} ${Math.abs(pct)}% from ${s.firstMonth}`;
    }
  } else if (s.accounts) head += ` across ${formatCount(s.accounts)} rows`;
  if (!hasAlignedBreakdownScope(notebook)) return `${head}.`;
  const [top] = pointsOf(results.segment_breakdown).toSorted(
    (a, b) => b.value - a.value
  );
  if (!top) return `${head}.`;
  return s.monthCount > 1
    ? `${head}. ${top.label} ${drove} ${Math.round((top.value / s.periodRevenue) * 100)}% of ${s.monthCount}-month revenue.`
    : `${head}. ${top.label} ${led} at ${show(top.value)}.`;
}

export function toMarkdown(
  children: readonly ElementNode[],
  { chartMode, filters, results, table }: NotebookState
): string {
  const { dimensions, hasMinMrr } = data.filterControlsOf(table);
  const names = dimensions.length && `dimensions="${dimensions.join(', ')}"`;
  const controls = [names, hasMinMrr && 'minMrr'].filter(Boolean).join(' ');
  const [first, second] = data.groupColumnsOf(table.columns);
  const trend = axesOf(results.revenue_by_month, first);
  const split = axesOf(results.segment_breakdown, second);
  const tags: Record<string, string> = {
    sqlChart: `<Metrics query="revenue_by_month" items="annual_run_rate, matched_rows, avg_mrr, expansion_mrr" />\n\n<Chart query="revenue_by_month" x="${trend.xField}" y="${trend.yField}" type="${chartMode}" />\n<Chart query="segment_breakdown" x="${split.xField}" y="${split.yField}" type="bar" orientation="horizontal" />`,
    sqlFilterBar: controls && `<Filters ${controls} />`,
    sqlInsight:
      '<Insight query="revenue_by_month" breakdown="segment_breakdown" />',
  };
  const blocks = children.map((node) => {
    if (node.type === 'sqlQueryCell') {
      const cellId = typeof node.cellId === 'string' ? node.cellId : '';
      const sql = typeof node.sql === 'string' ? node.sql : '';
      return `\`\`\`sql name=${cellId}\n${sql.trim()}\n\`\`\``;
    }
    const text = nodeText(node).trim();
    const prefix =
      node.type === 'blockquote'
        ? '>'
        : '#'.repeat(node.type === 'heading' ? Number(node.level) || 1 : 0);
    return tags[node.type] ?? (text && `${prefix} ${text}`.trim());
  });
  const h1 = children.find((n) => n.type === 'heading' && n.level === 1);
  const title = (h1 ? nodeText(h1).trim() : '') || 'Untitled';
  const f = Object.entries(filters)
    .map(([k, v]) => `  ${k === 'minMrr' ? 'min_mrr' : k}: ${v}`)
    .join('\n');
  return `---\ntitle: ${title}\ndataset: ${table.fileName}\ntable: sales\nrows: ${table.rowCount}\nengine: duckdb-wasm\nfilters:\n${f}\n---\n\n${blocks.filter(Boolean).join('\n\n')}\n`;
}
