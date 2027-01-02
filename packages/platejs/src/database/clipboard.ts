/** Cells as text: copy, paste, and the plain table of an export. */
import { decodeHtmlEntities, escapeHtmlText } from '../core/render-values';
import {
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from '../html/engine/write';
import { createViews } from './columnar-view';
import {
  type CellValue,
  type RecordOp,
  type RecordRow,
  type RecordSource,
  type RowId,
  rowId,
} from './contract';
import { type ExactNumber, exactNumber, isWire, textOfNumber } from './exact';
import type { GridBounds, GridTable } from './grid';
import {
  insertOp,
  positionAtEnd,
  positionBetween,
  same,
  titleOf,
  writeOps,
} from './operations';
import {
  type AddOption,
  createDatabaseKey,
  type DatabaseProperty,
  isDate,
  isReadOnlyPropertyType,
  MAX_FILES,
  MAX_NAME_LENGTH,
  MAX_OPTIONS,
  MAX_PEOPLE,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  OPTION_COLORS,
  readCell,
  type SelectOption,
  type ValueProperty,
} from './schema';
import { viewSpecFromConfig, visibleProperties } from './view-config';

/** Keeps the types of the cells when a table is copied into another one. */
const CELLS_MIME = 'application/x-database-cells';
/** A copied value. Options and people are the list of their names. */
export type PasteValue =
  | ExactNumber
  | boolean
  | string
  | readonly string[]
  | null;

const isPasteValue = (value: unknown): value is PasteValue =>
  value === null ||
  typeof value === 'boolean' ||
  typeof value === 'string' ||
  Number.isFinite(value) ||
  isWire(value) ||
  (Array.isArray(value) && value.every((item) => typeof item === 'string'));
const listOrNull = <T>(items: readonly T[]) => (items.length ? items : null);
export function valueOf(
  row: RecordRow,
  property: DatabaseProperty,
  by: 'id' | 'name' = 'name'
): PasteValue {
  if (property.type === 'title') return titleOf(row) || null;
  const cell = row.cells[property.id];
  const view = readCell(property, cell, row);
  switch (view.type) {
    case 'files':
    case 'person': {
      return listOrNull(view.value);
    }
    case 'multi-select': {
      return listOrNull(view.value.map((option) => option[by]));
    }
    case 'number': {
      return isWire(cell) ? cell : view.value;
    }
    case 'select':
    case 'status': {
      return view.value && [view.value[by]];
    }
    default: {
      return view.value;
    }
  }
}
export function textOf(value: PasteValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || isWire(value)) return textOfNumber(value);
  return value.join(', ');
}

/** What the clipboard gets for a range, by type. */
export function copyCells(
  { properties, rows }: Pick<GridTable, 'properties' | 'rows'>,
  { bottom, left, right, top }: GridBounds
): Record<string, string> {
  const columns = properties.slice(left, right + 1);
  const values = rows
    .slice(top, bottom + 1)
    .map((row) => columns.map((property) => valueOf(row, property)));
  const lines = values.map((row) => row.map(textOf));
  const quoted = (text: string) =>
    /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  const cell = (text: string) =>
    `<td>${escapeHtmlText(text).replaceAll('\n', '<br>')}</td>`;
  return {
    [CELLS_MIME]: JSON.stringify({ rows: values }),
    'text/html': `<table><tbody>${lines
      .map((line) => `<tr>${line.map(cell).join('')}</tr>`)
      .join('')}</tbody></table>`,
    'text/plain': lines.map((line) => line.map(quoted).join('\t')).join('\n'),
  };
}

/** Null when a quote does not end where its cell does. */
function splitQuoted(text: string): string[][] | null {
  const rows: string[][] = [[]];
  const cell = /(?:"((?:[^"]|"")*)"|([^\t\n]*))(\t|\n|$)/y;
  while (cell.lastIndex < text.length) {
    const match = cell.exec(text);
    if (!match) return null;
    const [, quoted, plain = '', end] = match;
    if (quoted === undefined && plain.startsWith('"')) return null;
    rows.at(-1)?.push(quoted?.replaceAll('""', '"') ?? plain);
    if (end === '\n') rows.push([]);
    else if (end === '\t' && cell.lastIndex === text.length) {
      rows.at(-1)?.push('');
    }
  }
  return rows.at(-1)?.length ? rows : rows.slice(0, -1);
}
function parseTsv(raw: string): string[][] {
  const text = raw.replace(/\r\n?/g, '\n');
  return (
    splitQuoted(text) ??
    text
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => line.split('\t'))
  );
}
/** The first table of a page. A table inside of a cell is left out. */
function parseHtmlTable(html: string): string[][] {
  const rows: string[][] = [];
  let depth = 0;
  let isDone = false;
  let row: string[] | null = null;
  let cell: string | null = null;
  const endCell = () => {
    const lines = cell?.split('\n').map((line) => line.trim());
    if (lines) row?.push(lines.join('\n').trim());
    cell = null;
  };
  const endRow = () => {
    endCell();
    if (row?.length) rows.push(row);
    row = null;
  };
  scanHtmlTokens(html, {
    onTag(tag, _attributes, isClose, isSelfClose) {
      if (isDone || (isSelfClose && tag !== 'br')) return;
      if (tag === 'table') {
        depth = Math.max(0, depth + (isClose ? -1 : 1));
        if (!depth) {
          endRow();
          isDone = rows.length > 0;
        }
      } else if (depth === 1 && tag === 'tr') {
        endRow();
        if (!isClose) row = [];
      } else if (depth === 1 && (tag === 'td' || tag === 'th')) {
        endCell();
        if (!isClose) [row, cell] = [row ?? [], ''];
      } else if (depth === 1 && tag === 'br' && cell !== null) cell += '\n';
    },
    onText(raw) {
      if (depth === 1 && cell !== null) {
        cell += decodeHtmlEntities(raw).replace(/\s+/g, ' ');
      }
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });
  endRow();
  return rows;
}
function parseCopied(text: string): PasteValue[][] {
  try {
    const { rows }: { rows?: unknown } = JSON.parse(text) ?? {};
    const isGrid = (list: unknown): list is PasteValue[][] =>
      Array.isArray(list) &&
      list.every((row) => Array.isArray(row) && row.every(isPasteValue));
    return isGrid(rows) ? rows : [];
  } catch {
    return [];
  }
}
/** Reads the cells of a clipboard: those of another table first, then an HTML table, then text. */
export function readPaste(
  data: Pick<DataTransfer, 'getData'>
): PasteValue[][] | null {
  const readers = [
    [CELLS_MIME, parseCopied],
    ['text/html', parseHtmlTable],
    ['text/plain', parseTsv],
  ] as const;
  for (const [type, read] of readers) {
    const text = data.getData(type);
    const rows = text ? read(text) : [];
    if (rows.length) return rows;
  }
  return null;
}

/** Cuts a text without leaving half of a character. */
const cut = (text: string, length: number) =>
  text.slice(0, length).replaceAll('\u0000', '').toWellFormed();
const GROUPED = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const CHECKED = new Set([
  '1',
  'checked',
  'on',
  'true',
  'x',
  'y',
  'yes',
  '☑',
  '✓',
  '✔',
]);
function parseDay(raw: string): string | null {
  const text = raw.trim();
  const day = text.slice(0, 10);
  if (isDate(day) && /^$|^[T ]/.test(text.slice(10))) return day;
  const date = new Date(/[a-z/]/i.test(text) ? text : Number.NaN);
  if (Number.isNaN(date.getTime())) return null;
  const [month, at] = [date.getMonth() + 1, date.getDate()].map((part) =>
    String(part).padStart(2, '0')
  );
  return `${date.getFullYear()}-${month}-${at}`;
}
/** The value as the type of the column. Null when it does not read as one. */
function cellFor(
  property: ValueProperty,
  value: PasteValue,
  optionIds: (names: readonly string[]) => readonly string[]
): CellValue | null {
  if (value === null) return null;
  const { type } = property;
  const text = textOf(value);
  const items = Array.isArray(value) ? value : null;
  switch (type) {
    case 'checkbox': {
      if (typeof value === 'number') return value !== 0 || null;
      return value === true || CHECKED.has(text.trim().toLowerCase())
        ? true
        : null;
    }
    case 'date': {
      return typeof value === 'string' ? parseDay(value) : null;
    }
    case 'files':
    case 'person': {
      const [size, length] =
        type === 'files'
          ? [MAX_FILES, MAX_TEXT_LENGTH]
          : [MAX_PEOPLE, MAX_NAME_LENGTH];
      const names = (items ?? text.split(','))
        .map((item) => cut(item.trim(), length))
        .filter(Boolean);
      return listOrNull([...new Set(names)].slice(0, size));
    }
    case 'multi-select': {
      return listOrNull(optionIds(items ?? text.split(',')));
    }
    case 'select':
    case 'status': {
      return listOrNull(optionIds(items?.slice(0, 1) ?? [text]));
    }
    case 'number': {
      if (typeof value === 'number' || isWire(value)) return value;
      const digits = text.trim();
      return exactNumber(
        GROUPED.test(digits) ? digits.replaceAll(',', '') : digits
      );
    }
    default: {
      return cut(text, MAX_TEXT_LENGTH) || null;
    }
  }
}
/** What a paste does. The options have to go into the schema before the operations. */
export interface PastePlan {
  readonly options: readonly AddOption[];
  readonly ops: readonly RecordOp[];
  /** The rows that it adds behind the last one. */
  readonly added: readonly RowId[];
}
/**
 * Puts copied cells into a table, from the corner of a range on. One copied cell fills the whole range. `end` is the
 * position of the first new row, for a view that does not show all rows.
 */
export function pastePlan(
  { hasPages, properties, rows }: GridTable,
  target: GridBounds,
  clip: ReadonlyArray<readonly PasteValue[]>,
  newId: () => string = createDatabaseKey,
  end: string = positionAtEnd(rows)
): PastePlan {
  const lists = new Map<string, SelectOption[]>();
  const options: AddOption[] = [];
  /** Finds options by name, and makes those that are not there. */
  const idsIn = (property: ValueProperty) => (names: readonly string[]) => {
    const known = lists.get(property.id) ?? [...property.options];
    lists.set(property.id, known);
    const ids = names.flatMap((raw) => {
      const name = cut(raw.replace(/\s+/g, ' ').trim(), MAX_NAME_LENGTH).trim();
      const small = name.toLowerCase();
      const found =
        known.find((option) => option.name === name) ??
        known.find((option) => option.name.toLowerCase() === small);
      if (found) return found.id;
      if (!name || known.length >= MAX_OPTIONS) return [];
      const color = OPTION_COLORS[known.length % OPTION_COLORS.length];
      const option = { color, id: newId(), name };
      known.push(option);
      options.push({ option, propertyId: property.id, type: 'addOption' });
      return option.id;
    });
    return [...new Set(ids)];
  };
  const isSingle = clip.length === 1 && clip[0].length === 1;
  const height = isSingle ? target.bottom - target.top + 1 : clip.length;
  const width = isSingle
    ? target.right - target.left + 1
    : clip.reduce((most, { length }) => Math.max(most, length), 0);
  const columns = properties.slice(target.left, target.left + width);
  const ops: RecordOp[] = [];
  const added: RowId[] = [];
  let pos = end;
  for (let at = 0; at < height; at += 1) {
    const row = rows[target.top + at];
    const cells: Record<string, CellValue | null> = {};
    let title: string | null | undefined;
    for (const [place, property] of columns.entries()) {
      const value = isSingle ? clip[0][0] : (clip[at][place] ?? null);
      if (property.type === 'title') {
        const next = cut(textOf(value), MAX_TITLE_LENGTH) || null;
        if (((row && titleOf(row)) || null) !== next) title = next;
      } else if (!isReadOnlyPropertyType(property.type)) {
        const cell = cellFor(property, value, idsIn(property));
        if (!same(row?.cells[property.id] ?? null, cell)) {
          cells[property.id] = cell;
        }
      }
    }
    const id = row ? null : rowId(newId());
    if (row) ops.push(...writeOps(row.id, { title, cells }, hasPages));
    else if (id) {
      ops.push(insertOp(id, pos, { title, cells }, hasPages));
      added.push(id);
      pos = positionBetween(pos, null);
    }
  }
  return { added, ops, options };
}

/** A view as text, for a document or a file. */
export interface DatabaseExportTable {
  readonly title: string;
  readonly columns: readonly string[];
  readonly rows: ReadonlyArray<readonly string[]>;
}
function exportText(row: RecordRow, property: DatabaseProperty): string {
  const text = textOf(valueOf(row, property)).trim();
  if (property.type === 'title') return text || 'Untitled';
  if (property.type === 'checkbox') return text === 'Yes' ? text : '';
  return isReadOnlyPropertyType(property.type) ? text.slice(0, 10) : text;
}
/** The rows and the columns that a view shows, or the first view. Null while the table is not loaded. */
export function buildDatabaseExportTable(
  source: RecordSource,
  viewId?: string | null,
  maxRows?: number
): DatabaseExportTable | null {
  const [model, rows] = [source.meta?.model, source.rows()];
  if (!model || !rows) return null;
  const { properties, views } = model;
  const view = views.find(({ id }) => id === viewId) ?? views[0];
  const table = createViews(source);
  const snap = table.view(viewSpecFromConfig(view, properties)).get();
  const columns = visibleProperties(properties, view);
  const lines = snap?.ids(0, maxRows).flatMap((id) => rows.get(id) ?? []) ?? [];
  table.dispose();
  return {
    title: model.title?.trim() || 'Database',
    columns: columns.map(({ name }) => name),
    rows: lines.map((row) =>
      columns.map((property) => exportText(row, property))
    ),
  };
}
/** A view as a Markdown table under a heading. */
export function formatDatabaseMarkdown(
  source: RecordSource,
  viewId?: string | null,
  maxRows = 100
): string | null {
  const table = buildDatabaseExportTable(source, viewId, maxRows);
  if (!table) return null;
  const line = (cells: readonly string[]) =>
    `| ${cells
      .map((cell) =>
        cell.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ').trim()
      )
      .join(' | ')} |`;
  return [
    `### ${table.title}`,
    '',
    line(table.columns),
    line(table.columns.map(() => '---')),
    ...table.rows.map(line),
  ].join('\n');
}
