import {
  type Descendant,
  type Element,
  ElementApi,
  NodeApi,
} from '../../../../core';
import type { TableSelectionBounds } from '../types';
import { compileTableGrid } from './grid';

const fieldEnd = /[\t\n\r]/;
const csvSpecial = /[",\n\r]/;
const gfmHtmlTagStart = /<(?=[!/A-Za-z?])/g;
const gfmLineBreak = /\r\n|\r|\n/g;
const gfmPipeWithSlashes = /(\\*)\|/g;

const readContentText = (
  node: Descendant,
  isContent: (node: Descendant) => boolean
): string => {
  if (!isContent(node)) return '';
  if (!ElementApi.isElement(node)) return NodeApi.string(node);

  return node.children
    .map((child) => readContentText(child, isContent))
    .join('');
};

/** Extract cell text joining content block children with `\n` while skipping non-content descendants. */
export const extractTableCellText = (
  cell: { readonly children: readonly Descendant[] },
  isContent: (node: Descendant) => boolean = () => true
): string => {
  const blocks: string[] = [];

  for (const child of cell.children) {
    if (!isContent(child)) continue;
    blocks.push(readContentText(child, isContent));
  }

  return blocks.join('\n');
};

/** Extract a 2D logical string grid from a table or rectangular selection bounds, skipping non-content rows and columns. */
export const extractTableTextGrid = (
  table: Element,
  isContent: (node: Descendant) => boolean = () => true,
  bounds?: TableSelectionBounds
): string[][] => {
  const grid = compileTableGrid(table);

  if (grid.height === 0 || grid.width === 0) return [];
  const minRow = bounds ? Math.max(0, bounds.minRow) : 0;
  const maxRow = bounds
    ? Math.min(grid.height - 1, bounds.maxRow)
    : grid.height - 1;
  const minCol = bounds ? Math.max(0, bounds.minCol) : 0;
  const maxCol = bounds
    ? Math.min(grid.width - 1, bounds.maxCol)
    : grid.width - 1;

  const contentRows: number[] = [];

  for (let rowIndex = minRow; rowIndex <= maxRow; rowIndex++) {
    const row = table.children[rowIndex];

    if (ElementApi.isElement(row) && isContent(row)) {
      contentRows.push(rowIndex);
    }
  }
  if (contentRows.length === 0) return [];

  const contentCols: number[] = [];

  for (let colIndex = minCol; colIndex <= maxCol; colIndex++) {
    if (
      contentRows.some((rowIndex) => {
        const slot = grid.slots[rowIndex]?.[colIndex];

        return Boolean(slot && isContent(slot.cell));
      })
    ) {
      contentCols.push(colIndex);
    }
  }
  if (contentCols.length === 0) return [];

  return contentRows.map((rowIndex) =>
    contentCols.map((colIndex) => {
      const slot = grid.slots[rowIndex]?.[colIndex];

      if (
        !slot ||
        slot.row !== rowIndex ||
        slot.col !== colIndex ||
        !isContent(slot.cell)
      ) {
        return '';
      }

      return extractTableCellText(slot.cell, isContent);
    })
  );
};

const padTabularRows = (rows: ReadonlyArray<readonly string[]>): string[][] => {
  const maxCols = rows.reduce((max, row) => Math.max(max, row.length), 0);

  if (rows.length === 0 || maxCols === 0) return [];

  return rows.map((row) =>
    row.length === maxCols
      ? [...row]
      : [...row, ...Array.from({ length: maxCols - row.length }, () => '')]
  );
};

/** Serialize a rectangular 2D string grid as RFC 4180 CSV with CRLF record separators. */
export const serializeCsv = (
  rows: ReadonlyArray<readonly string[]>
): string => {
  const normalized = padTabularRows(rows);

  if (normalized.length === 0) return '';

  return normalized
    .map((row) =>
      row
        .map((field) =>
          csvSpecial.test(field) ? `"${field.replaceAll('"', '""')}"` : field
        )
        .join(',')
    )
    .join('\r\n');
};

const escapeGfmCell = (value: string): string =>
  value
    .replace(
      gfmPipeWithSlashes,
      (_, slashes: string) => `${slashes}${slashes}\\|`
    )
    .replace(gfmHtmlTagStart, '&lt;')
    .replace(gfmLineBreak, '<br>');

/** Serialize a 2D string grid as a GFM Markdown pipe table. */
export const serializeMarkdownTable = (
  rows: ReadonlyArray<readonly string[]>,
  alignments?: ReadonlyArray<'center' | 'left' | 'right' | null>
): string => {
  const normalized = padTabularRows(rows);

  if (normalized.length === 0) return '';
  const [header, ...body] = normalized;
  const formatRow = (row: readonly string[]) =>
    `| ${row.map(escapeGfmCell).join(' | ')} |`;
  const divider = `| ${header
    .map((_, index) => {
      const align = alignments?.[index];

      if (align === 'left') return ':---';
      if (align === 'center') return ':---:';
      if (align === 'right') return '---:';

      return '---';
    })
    .join(' | ')} |`;

  return [formatRow(header), divider, ...body.map(formatRow)].join('\n');
};

/** Extract uniform column text alignments across a table or selection bounds. */
export const extractTableColumnAlignments = (
  table: Element,
  isContent: (node: Descendant) => boolean = () => true,
  bounds?: TableSelectionBounds
): Array<'center' | 'left' | 'right' | null> => {
  const grid = compileTableGrid(table);

  if (grid.height === 0 || grid.width === 0) return [];
  const minRow = bounds ? Math.max(0, bounds.minRow) : 0;
  const maxRow = bounds
    ? Math.min(grid.height - 1, bounds.maxRow)
    : grid.height - 1;
  const minCol = bounds ? Math.max(0, bounds.minCol) : 0;
  const maxCol = bounds
    ? Math.min(grid.width - 1, bounds.maxCol)
    : grid.width - 1;

  const contentRows: number[] = [];

  for (let rowIndex = minRow; rowIndex <= maxRow; rowIndex++) {
    const row = table.children[rowIndex];

    if (ElementApi.isElement(row) && isContent(row)) {
      contentRows.push(rowIndex);
    }
  }
  if (contentRows.length === 0) return [];

  const contentCols: number[] = [];

  for (let colIndex = minCol; colIndex <= maxCol; colIndex++) {
    if (
      contentRows.some((rowIndex) => {
        const slot = grid.slots[rowIndex]?.[colIndex];

        return Boolean(slot && isContent(slot.cell));
      })
    ) {
      contentCols.push(colIndex);
    }
  }

  return contentCols.map((colIndex) => {
    let uniform: 'center' | 'left' | 'right' | undefined;

    for (const rowIndex of contentRows) {
      const slot = grid.slots[rowIndex]?.[colIndex];

      if (
        !slot ||
        slot.row !== rowIndex ||
        slot.col !== colIndex ||
        !isContent(slot.cell)
      ) {
        continue;
      }
      for (const child of slot.cell.children) {
        if (!ElementApi.isElement(child) || !isContent(child)) continue;
        const align = Reflect.get(child, 'textAlign');

        if (align !== 'left' && align !== 'center' && align !== 'right') {
          return null;
        }
        if (uniform === undefined) {
          uniform = align;
        } else if (uniform !== align) {
          return null;
        }
      }
    }

    return uniform ?? null;
  });
};

// Spreadsheets write a bare field such as `"quoted"` or `6"` unquoted, so a
// quote only opens a quoted field when the field also needed quoting.
const needsQuotes = (field: string) =>
  fieldEnd.test(field) || field.startsWith('"');

export const serializeTabSeparated = (
  rows: ReadonlyArray<readonly string[]>
) =>
  rows.length === 0
    ? ''
    : `${rows
        .map((row) =>
          row
            .map((field) =>
              needsQuotes(field) ? `"${field.replaceAll('"', '""')}"` : field
            )
            .join('\t')
        )
        .join('\n')}\n`;

export const serializePlainTable = (rows: ReadonlyArray<readonly string[]>) =>
  rows
    .map((row) => row.map((field) => field.replaceAll('\n', ' ')).join('\t'))
    .join('\n');

const readQuotedField = (text: string, start: number) => {
  let value = '';
  let hasEscapedQuote = false;
  let index = start + 1;

  while (index < text.length) {
    const char = text[index];

    if (char !== '"') {
      value += char;
      index += 1;
      continue;
    }
    if (text[index + 1] === '"') {
      value += '"';
      hasEscapedQuote = true;
      index += 2;
      continue;
    }

    const next = text[index + 1];
    const atBoundary =
      next === undefined || next === '\t' || next === '\n' || next === '\r';

    return atBoundary && (hasEscapedQuote || needsQuotes(value))
      ? { end: index + 1, value }
      : null;
  }

  return null;
};

export const parseTabSeparated = (text: string) => {
  const rows: string[][] = [];
  let row: string[] = [];
  let index = 0;

  while (index < text.length) {
    const quoted = text[index] === '"' ? readQuotedField(text, index) : null;
    let end = quoted?.end ?? index;

    if (!quoted) {
      while (end < text.length && !fieldEnd.test(text[end])) end += 1;
    }

    row.push(quoted ? quoted.value : text.slice(index, end));

    const separator = text[end];

    if (separator === '\t') {
      index = end + 1;
      if (index === text.length) rows.push([...row, '']);
      continue;
    }

    rows.push(row);
    row = [];
    index = end + (separator === '\r' && text[end + 1] === '\n' ? 2 : 1);
  }

  return rows;
};

const MAX_IMPLICIT_TSV_LENGTH = 512_000;
const MAX_IMPLICIT_TSV_COLUMNS = 100;
const MAX_IMPLICIT_TSV_CELLS = 1000;
const markdownBlockPrefix =
  /^(?: {4}|\s*(?:[-*+•]|(?:\d+[.)])|#{1,6})(?: |$)|\s*>|\s*(?:```|~~~|\|))/;

export const parseImplicitTabSeparatedTable = (text: string) => {
  if (text.length > MAX_IMPLICIT_TSV_LENGTH || !text.includes('\t')) {
    return null;
  }

  const rows = parseTabSeparated(text);
  let start = 0;
  let end = rows.length;

  while (
    start < end &&
    rows[start].length === 1 &&
    rows[start][0].trim() === ''
  ) {
    start += 1;
  }
  while (
    end > start &&
    rows[end - 1].length === 1 &&
    rows[end - 1][0].trim() === ''
  ) {
    end -= 1;
  }

  const trimmed =
    start === 0 && end === rows.length ? rows : rows.slice(start, end);

  if (trimmed.length < 2) return null;

  const width = trimmed[0].length;

  if (
    width < 2 ||
    width > MAX_IMPLICIT_TSV_COLUMNS ||
    trimmed.length * width > MAX_IMPLICIT_TSV_CELLS
  ) {
    return null;
  }

  let hasCol0Content = false;
  let hasOtherColContent = false;

  for (const row of trimmed) {
    if (row.length !== width) return null;
    if (markdownBlockPrefix.test(row[0])) return null;
    if (row[0].trim() !== '') hasCol0Content = true;

    for (let col = 1; col < width; col += 1) {
      if (row[col].trim() !== '') {
        hasOtherColContent = true;
        break;
      }
    }
  }

  return hasCol0Content && hasOtherColContent ? trimmed : null;
};
