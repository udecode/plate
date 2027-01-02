import { type Block, splitRow } from '../../markdown/grammar/blocks';
import { defined } from '../shared';
import { limitOf, readGfm, unixLines } from './reply-blocks';

const MAX_TABLE_COLS = 32;
const MAX_TABLE_ROWS = 310;
const MAX_TABLE_CELLS = 10_000;

type ChatTableColumnFormat =
  | 'currency'
  | 'date'
  | 'number'
  | 'percent'
  | 'select'
  | 'text';

/** Name, inferred format and default summary of one column. */
export type ChatTableColumnMeta = Readonly<{
  currencySymbol?: string;
  format: ChatTableColumnFormat;
  header: string;
  index: number;
  slug: string;
  summaryFormula?: 'AVG' | 'SUM';
}>;

/** One table of a reply that may still stream. */
export type StreamedMarkdownTable = Readonly<{
  cellCount: number;
  columns: readonly ChatTableColumnMeta[];
  complete: boolean;
  headers: readonly string[];
  id: string;
  index: number;
  rowIds: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  truncated: boolean;
  warning?: string;
}>;

type LedgerCell = Readonly<{
  children: ReadonlyArray<
    Readonly<{
      children: ReadonlyArray<Readonly<{ text: string }>>;
      type: 'paragraph';
    }>
  >;
  header?: true;
  type: 'tableCell';
}>;
type LedgerRow = Readonly<{
  children: readonly LedgerCell[];
  id: string;
  type: 'tableRow';
}>;
type CanvasLedgerTableNode = Readonly<{
  children: readonly LedgerRow[];
  id: string;
  type: 'table';
}>;

type Aggregate = 'count' | 'sum';
type CanvasBasesViewPreset = Readonly<{
  chart?: Readonly<{
    agg: Aggregate;
    chartType: 'bar' | 'donut' | 'line';
    xField: string;
    yField?: string;
  }>;
  pivot?: Readonly<{
    agg: Aggregate;
    colFields?: readonly string[];
    rowFields: readonly string[];
    valueField?: string;
  }>;
  timeline?: Readonly<{ endField?: string; startField: string }>;
}>;

const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?`;
const CURRENCY = '(?:[$€£¥]|USD|EUR|GBP)';
/** The formats that every value of a column must match, the strictest first. */
const FORMATS: ReadonlyArray<
  Readonly<{
    format: ChatTableColumnFormat;
    summaryFormula?: 'AVG' | 'SUM';
    test: RegExp;
  }>
> = [
  {
    format: 'date',
    test: /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?Z?)?$/,
  },
  {
    format: 'currency',
    summaryFormula: 'SUM',
    test: new RegExp(
      `^[+-]?\\s*(?:${CURRENCY}\\s*${NUMBER}|${NUMBER}\\s*${CURRENCY})$`
    ),
  },
  {
    format: 'percent',
    summaryFormula: 'AVG',
    test: new RegExp(`^[+-]?\\s*${NUMBER}\\s*%$`),
  },
  {
    format: 'number',
    summaryFormula: 'SUM',
    test: new RegExp(`^[+-]?\\s*${NUMBER}$`),
  },
];

/** The stable identifier of a column, as `platejs/database/records` derives it. */
export function slugifyCanvasColumnHeader(
  header: string,
  fallbackIndex: number
): string {
  const slug = header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  // These two would read the prototype of a record.
  if (!slug || slug === 'constructor' || slug === 'prototype') {
    return `col_${fallbackIndex + 1}`;
  }

  return /^\d/.test(slug) ? `col_${slug}` : slug;
}

/** Few short values that repeat, so a column of them can be picked from a list. */
function looksLikeSelect(values: readonly string[]): boolean {
  const distinct = new Set(values.map((value) => value.toLowerCase())).size;

  return (
    values.length >= 3 &&
    distinct >= 2 &&
    distinct <= Math.min(6, Math.ceil(values.length * 0.6)) &&
    values.every((value) => value.length <= 28)
  );
}

function describeColumn(
  column: Pick<ChatTableColumnMeta, 'header' | 'index' | 'slug'>,
  rows: ReadonlyArray<readonly string[]>
): ChatTableColumnMeta {
  const { header, index, slug } = column;
  const values = rows
    .map((row) => (row[index] ?? '').trim())
    .filter((value) => value && !value.startsWith('='));
  const { format, summaryFormula } = (values.length > 0 &&
    FORMATS.find(({ test }) => values.every((value) => test.test(value)))) || {
    format: looksLikeSelect(values) ? 'select' : 'text',
  };

  return defined({
    currencySymbol:
      format === 'currency'
        ? (/[$€£¥]/.exec(values[0])?.[0] ?? '$')
        : undefined,
    format,
    header,
    index,
    slug,
    summaryFormula,
  });
}

/** The key under which a user's edit of a streamed cell is kept. */
export const buildChatTableOverrideKey = (
  tableIndex: number,
  rowIndex: number,
  colSlug: string
): string => `${tableIndex}:${rowIndex}:${colSlug}`;

const readCells = (line: string): string[] =>
  splitRow(line).map(({ text }) => text.replaceAll('\\|', '|'));

const findTables = (blocks: readonly Block[]): Block[] =>
  blocks.flatMap((block) =>
    block.kind === 'table' ? [block] : findTables(block.kids)
  );

/**
 * Reads the GFM tables of a reply, at most 310 rows by 32 columns each, which is
 * the 10,000-cell budget of `platejs/database/records`. With `flush: false`, a
 * last line without its line ending waits. `overrides` keep user edits while
 * more rows arrive.
 */
export function extractStreamedMarkdownTables(
  markdown: string,
  options: Readonly<{
    flush?: boolean;
    maxCols?: number;
    maxDataRows?: number;
    overrides?: Readonly<Record<string, string>>;
  }> = {}
): readonly StreamedMarkdownTable[] {
  const { flush = true, overrides = {} } = options;
  const maxCols = limitOf(MAX_TABLE_COLS, options.maxCols);
  const maxRows = limitOf(MAX_TABLE_ROWS, options.maxDataRows);
  const text = unixLines(markdown);
  const source = flush ? text : text.slice(0, text.lastIndexOf('\n') + 1);
  const isSettled = flush || text.endsWith('\n');

  return findTables(readGfm(source)).map((block, tableIndex) => {
    const [headerCells, ...dataCells] = block.lines.map(readCells);
    const headers = headerCells
      .slice(0, maxCols)
      .map((header, index) => header || `Column ${index + 1}`);
    const slugs: string[] = [];

    for (const [index, header] of headers.entries()) {
      const base = slugifyCanvasColumnHeader(header, index);
      let slug = base;

      for (let suffix = 2; slugs.includes(slug); suffix += 1) {
        slug = `${base}_${suffix}`;
      }
      slugs.push(slug);
    }
    const rowLimit = Math.min(
      maxRows,
      Math.floor(MAX_TABLE_CELLS / headers.length) - 2
    );
    const kept = dataCells.slice(0, rowLimit);
    const rows = kept.map((cells, rowIndex) =>
      slugs.map((slug, colIndex) => {
        const key = buildChatTableOverrideKey(tableIndex, rowIndex, slug);

        return Object.hasOwn(overrides, key)
          ? overrides[key]
          : (cells[colIndex] ?? '');
      })
    );
    const truncated =
      headerCells.length > maxCols ||
      dataCells.length > rowLimit ||
      kept.some((cells) => cells.length > headers.length);
    const id = `chat-table-${tableIndex}`;

    return defined({
      cellCount: headers.length * (rows.length + 1),
      columns: headers.map((header, index) =>
        describeColumn({ header, index, slug: slugs[index] }, rows)
      ),
      complete: isSettled || source.length > block.to + 1,
      headers,
      id,
      index: tableIndex,
      rowIds: rows.map((_, rowIndex) => `${id}-row-${rowIndex}`),
      rows,
      truncated,
      warning: truncated
        ? `Table clipped to ${maxRows} rows x ${maxCols} columns (${MAX_TABLE_CELLS} cell ledger budget).`
        : undefined,
    });
  });
}

/** Spreadsheet letters of a column: 0 is A, and 26 is AA. */
const columnLetter = (index: number): string =>
  (index >= 26 ? columnLetter(Math.floor(index / 26) - 1) : '') +
  String.fromCharCode(65 + (index % 26));

/** Builds the table node that `platejs/database/records` evaluates. */
export function buildLedgerTableNode(
  table: StreamedMarkdownTable,
  options?: Readonly<{ includeSummaryRow?: boolean }>
): CanvasLedgerTableNode {
  const { columns, headers, id, rowIds, rows } = table;
  const rowOf = (
    rowId: string,
    texts: readonly string[],
    isHeader = false
  ): LedgerRow => ({
    children: texts.map((text) => ({
      children: [{ children: [{ text }], type: 'paragraph' }],
      ...(isHeader && { header: true }),
      type: 'tableCell',
    })),
    id: rowId,
    type: 'tableRow',
  });
  const hasSummary =
    (options?.includeSummaryRow ?? true) &&
    rows.length > 0 &&
    columns.some(({ summaryFormula }) => summaryFormula) &&
    (rows.length + 2) * headers.length <= MAX_TABLE_CELLS;
  const summary = columns.map(({ summaryFormula }, index) => {
    if (!summaryFormula) return index ? '' : 'Total';
    const letter = columnLetter(index);

    return `=${summaryFormula}(${letter}2:${letter}${rows.length + 1})`;
  });

  return {
    children: [
      rowOf(`${id}-header`, headers, true),
      ...rows.map((row, index) =>
        rowOf(
          rowIds[index] ?? `${id}-row-${index}`,
          headers.map((_, col) => row[col] ?? '')
        )
      ),
      ...(hasSummary ? [rowOf(`${id}-summary`, summary)] : []),
    ],
    id,
    type: 'table',
  };
}

/** Picks the columns that a chart, a pivot and a timeline of the table start with. */
export function buildDefaultChatTableViews(
  table: StreamedMarkdownTable
): CanvasBasesViewPreset {
  const { columns } = table;
  const select = columns.find(({ format }) => format === 'select');
  const label =
    columns.find(({ format }) => format === 'text' || format === 'select') ??
    columns[0];
  const value = columns.find(({ summaryFormula }) => summaryFormula)?.slug;
  const group = select ?? label;
  const [start, end] = columns.filter(({ format }) => format === 'date');

  return defined({
    chart:
      label && value
        ? { agg: 'sum', chartType: 'bar', xField: label.slug, yField: value }
        : undefined,
    pivot: group
      ? defined({
          agg: value ? 'sum' : 'count',
          rowFields: [group.slug],
          valueField: value,
        } as const)
      : undefined,
    timeline: start
      ? defined({ endField: end?.slug, startField: start.slug })
      : undefined,
  });
}

/** Edits one cell. The returned key keeps the edit while more rows arrive. */
export function applyChatTableCellEdit(
  table: StreamedMarkdownTable,
  edit: Readonly<{ colIndex: number; rowIndex: number; value: string }>
): Readonly<{ overrideKey: string; table: StreamedMarkdownTable }> {
  const column = table.columns[edit.colIndex];
  const target = table.rows[edit.rowIndex];

  if (!column || !target) return { overrideKey: '', table };
  const rows = table.rows.with(
    edit.rowIndex,
    target.with(edit.colIndex, edit.value)
  );

  return {
    overrideKey: buildChatTableOverrideKey(
      table.index,
      edit.rowIndex,
      column.slug
    ),
    table: {
      ...table,
      columns: table.columns.with(edit.colIndex, describeColumn(column, rows)),
      rows,
    },
  };
}
