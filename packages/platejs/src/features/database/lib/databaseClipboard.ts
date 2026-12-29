import { decodeHtmlEntities } from '../../../core/render-values';
import {
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from '../../../html/engine/write';
import { isDate, readCell } from './databaseCells';
import type { GridBounds } from './databaseGrid';
import {
  type AddOption,
  type Cell,
  type DatabaseProperties,
  type DatabaseRow,
  type DatabaseRowValues,
  isReadOnlyPropertyType,
  MAX_NAME_LENGTH,
  MAX_OPTIONS,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  OPTION_COLORS,
  type SelectOption,
  type ValueProperty,
} from './databaseTypes';

/** Custom clipboard MIME type for copying and pasting typed database cell matrices. */
const DATABASE_CELLS_MIME = 'application/x-database-cells';

/** Typed value decoded from clipboard HTML, TSV, or custom database cell payloads. */
export type PasteValue = boolean | number | string | readonly string[] | null;

type Property = DatabaseProperties[number];
type Table = { properties: DatabaseProperties; rows: readonly DatabaseRow[] };

const isPasteValue = (value: unknown): value is PasteValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);

  return (
    Array.isArray(value) && value.every((entry) => typeof entry === 'string')
  );
};

function parseCellsPayload(raw: unknown): PasteValue[][] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const { rows } = raw as { rows?: unknown };
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const parsed: PasteValue[][] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || !row.every(isPasteValue)) return null;
    parsed.push(row);
  }

  return parsed;
}

function cellValue(row: DatabaseRow, property: Property): PasteValue {
  if (property.type === 'title') return row.title || null;

  const view = readCell(property, row.cells[property.id], row);

  switch (view.type) {
    case 'files':
    case 'person': {
      return view.value.length > 0 ? view.value : null;
    }
    case 'multi-select': {
      return view.value.length > 0
        ? view.value.map((option) => option.name)
        : null;
    }
    case 'select':
    case 'status': {
      return view.value ? [view.value.name] : null;
    }
    default: {
      return view.value;
    }
  }
}

/** Format any database cell value as plain text for copy, export, or search. */
function valueText(value: PasteValue): string {
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;

  return value.join(', ');
}

const tsvField = (text: string) =>
  /[\t\n\r"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** Serialize a selected database grid range into custom MIME, HTML table, and TSV strings. */
export function copyCells(
  { properties, rows }: Table,
  bounds: GridBounds
): Record<string, string> {
  const columns = properties.slice(bounds.left, bounds.right + 1);
  const values = rows
    .slice(bounds.top, bounds.bottom + 1)
    .map((row) => columns.map((property) => cellValue(row, property)));
  const texts = values.map((row) => row.map(valueText));

  return {
    [DATABASE_CELLS_MIME]: JSON.stringify({ rows: values }),
    'text/html': `<table><tbody>${texts
      .map(
        (row) =>
          `<tr>${row
            .map(
              (text) => `<td>${escapeHtml(text).replaceAll('\n', '<br>')}</td>`
            )
            .join('')}</tr>`
      )
      .join('')}</tbody></table>`,
    'text/plain': texts.map((row) => row.map(tsvField).join('\t')).join('\n'),
  };
}

function splitTsv(text: string, quotes: boolean): string[][] | null {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let index = 0;

  const endField = () => {
    row.push(field);
    field = '';
  };

  while (index < text.length) {
    if (quotes && field === '' && text[index] === '"') {
      index += 1;

      for (;;) {
        if (index >= text.length) return null;
        if (text[index] !== '"') {
          field += text[index];
          index += 1;
        } else if (text[index + 1] === '"') {
          field += '"';
          index += 2;
        } else {
          index += 1;
          break;
        }
      }
      if (index < text.length && text[index] !== '\t' && text[index] !== '\n') {
        return null;
      }
      continue;
    }

    const char = text[index];

    index += 1;
    if (char === '\t') {
      endField();
    } else if (char === '\n') {
      endField();
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    endField();
    rows.push(row);
  }

  return rows;
}

/** Parse a tab-separated values string into a 2D array of cell strings. */
function parseTsv(text: string): string[][] {
  const normalized = text.replace(/\r\n?/g, '\n');

  return splitTsv(normalized, true) ?? splitTsv(normalized, false) ?? [];
}

function formatCellText(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .trim();
}

function parseHtmlTableWithTokens(html: string): string[][] | null {
  const rows: string[][] = [];
  let tableDepth = 0;
  let foundTable = false;
  let currentRow: string[] | null = null;
  let currentCell: string | null = null;

  const flushCell = () => {
    if (currentCell !== null && currentRow !== null) {
      currentRow.push(formatCellText(currentCell));
    }
    currentCell = null;
  };
  const flushRow = () => {
    flushCell();
    if (currentRow && currentRow.length > 0) rows.push(currentRow);
    currentRow = null;
  };

  scanHtmlTokens(html, {
    onTag: (tag, _rawAttrs, isClose, isSelfClose) => {
      if (foundTable && tableDepth === 0) return;
      if (tag === 'table') {
        if (isClose) {
          if (tableDepth > 0) tableDepth -= 1;
          if (tableDepth === 0 && foundTable) flushRow();
        } else if (!isSelfClose) {
          tableDepth += 1;
          if (tableDepth === 1) foundTable = true;
        }
        return;
      }
      if (tableDepth !== 1) return;
      if (tag === 'tr') {
        if (isClose) flushRow();
        else if (!isSelfClose) {
          flushRow();
          currentRow = [];
        }
        return;
      }
      if (tag === 'td' || tag === 'th') {
        if (isClose) flushCell();
        else if (!isSelfClose) {
          if (!currentRow) currentRow = [];
          flushCell();
          currentCell = '';
        }
        return;
      }
      if (tag === 'br' && !isClose && currentCell !== null) {
        currentCell += '\n';
      }
    },
    onText: (raw) => {
      if (tableDepth === 1 && currentCell !== null) {
        currentCell += decodeHtmlEntities(raw).replace(/\s+/g, ' ');
      }
    },
    skipRawTags: RAW_SKIP_HTML_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  flushRow();
  return rows.length > 0 ? rows : null;
}

/** Parse the first HTML table in a string into a 2D cell matrix using the lightweight token scanner. */
function parseHtmlTable(html: string): string[][] | null {
  return parseHtmlTableWithTokens(html);
}

/** Minimal clipboard reader interface matching `DataTransfer.getData`. */
export type ClipboardSource = { getData: (type: string) => string };

/** Read a 2D matrix of typed paste values from custom database MIME, HTML table, or TSV clipboard data. */
export function readPaste(data: ClipboardSource): PasteValue[][] | null {
  const payload = data.getData(DATABASE_CELLS_MIME);

  if (payload) {
    try {
      const parsed = parseCellsPayload(JSON.parse(payload));

      if (parsed) return parsed;
    } catch {
      // Ignore malformed custom MIME payloads and fall through to HTML/TSV.
    }
  }

  const html = data.getData('text/html');

  if (html) {
    const table = parseHtmlTable(html);

    if (table) return table;
  }

  const text = data.getData('text/plain');
  const rows = text ? parseTsv(text) : [];

  return rows.length > 0 ? rows : null;
}

const storable = (text: string) => text.replaceAll('\u0000', '').toWellFormed();

const NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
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

const pad = (value: number) => String(value).padStart(2, '0');

function parseDate(text: string): string | null {
  const trimmed = text.trim();
  const iso = trimmed.slice(0, 10);

  if (isDate(iso) && /^$|^[T ]/.test(trimmed.slice(10))) {
    return iso;
  }
  if (!/[a-z/]/i.test(trimmed)) return null;

  const time = Date.parse(trimmed);

  if (Number.isNaN(time)) return null;

  const date = new Date(time);

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Computed row updates, new rows, and select option additions for a clipboard paste. */
export type PastePlan = {
  added: DatabaseRowValues[];
  options: AddOption[];
  rows: DatabaseRowValues[];
};

/** Compute cell edits, appended rows, and new select options for pasting a matrix at a grid range. */
export function pastePlan(
  { properties, rows }: Table,
  target: GridBounds,
  clip: ReadonlyArray<readonly PasteValue[]>,
  newId: () => string
): PastePlan {
  const optionLists = new Map<string, SelectOption[]>();
  const options: AddOption[] = [];

  const optionIds = (property: ValueProperty, names: readonly string[]) => {
    const list = optionLists.get(property.id) ?? [...property.options];

    optionLists.set(property.id, list);

    const ids: string[] = [];

    for (const raw of names) {
      const name = storable(
        raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH)
      ).trim();

      if (!name) continue;

      let option =
        list.find((candidate) => candidate.name === name) ??
        list.find(
          (candidate) => candidate.name.toLowerCase() === name.toLowerCase()
        );

      if (!option) {
        if (list.length >= MAX_OPTIONS) continue;

        option = {
          color: OPTION_COLORS[list.length % OPTION_COLORS.length],
          id: newId(),
          name,
        };
        list.push(option);
        options.push({ option, propertyId: property.id, type: 'addOption' });
      }
      if (!ids.includes(option.id)) ids.push(option.id);
    }

    return ids;
  };

  const toCell = (property: ValueProperty, value: PasteValue): Cell | null => {
    if (value === null) return null;

    const text = valueText(value);

    switch (property.type) {
      case 'checkbox': {
        if (typeof value === 'boolean') return value || null;
        if (typeof value === 'number') return value !== 0 || null;

        return CHECKED.has(text.trim().toLowerCase()) || null;
      }
      case 'created-time':
      case 'edited-time': {
        return null;
      }
      case 'date': {
        return typeof value === 'string' ? parseDate(value) : null;
      }
      case 'files':
      case 'person': {
        const items = (Array.isArray(value) ? value : text.split(','))
          .map((entry) =>
            storable(
              entry
                .trim()
                .slice(
                  0,
                  property.type === 'person' ? MAX_NAME_LENGTH : MAX_TEXT_LENGTH
                )
            )
          )
          .filter(Boolean);
        const deduped = [...new Set(items)].slice(
          0,
          property.type === 'person' ? 50 : 20
        );

        return deduped.length > 0 ? deduped : null;
      }
      case 'multi-select':
      case 'select':
      case 'status': {
        const isSingle =
          property.type === 'select' || property.type === 'status';
        const names =
          typeof value === 'object'
            ? value
            : isSingle
              ? [text]
              : text.split(',');
        const ids = optionIds(property, isSingle ? names.slice(0, 1) : names);

        return ids.length > 0 ? ids : null;
      }
      case 'number': {
        if (typeof value === 'number') return value;

        const trimmed = text.trim();
        const compact = GROUPED.test(trimmed)
          ? trimmed.replaceAll(',', '')
          : trimmed;

        return NUMBER.test(compact) && Number.isFinite(Number(compact))
          ? Number(compact)
          : null;
      }
      case 'text':
      case 'url': {
        return storable(text.slice(0, MAX_TEXT_LENGTH)) || null;
      }
      default: {
        return null;
      }
    }
  };

  const single = clip.length === 1 && clip[0].length === 1;
  const height = single ? target.bottom - target.top + 1 : clip.length;
  let maxClipRowLength = 0;
  for (const row of clip) {
    if (row.length > maxClipRowLength) maxClipRowLength = row.length;
  }
  const width = single ? target.right - target.left + 1 : maxClipRowLength;
  const plan: PastePlan = { added: [], options, rows: [] };

  for (let rowOffset = 0; rowOffset < height; rowOffset += 1) {
    const existing = rows[target.top + rowOffset];
    const change: DatabaseRowValues = { rowId: existing?.id ?? newId() };
    const cells: Record<string, Cell | null> = {};

    for (let columnOffset = 0; columnOffset < width; columnOffset += 1) {
      const property = properties[target.left + columnOffset];
      const value = single
        ? clip[0][0]
        : (clip[rowOffset][columnOffset] ?? null);

      if (!property) break;
      if (property.type === 'title') {
        const title =
          storable(valueText(value).slice(0, MAX_TITLE_LENGTH)) || null;

        if (!existing || (existing.title || null) !== title) {
          change.title = title;
        }
        continue;
      }
      if (isReadOnlyPropertyType(property.type)) continue;

      const cell = toCell(property, value);

      if (
        existing
          ? JSON.stringify(existing.cells[property.id] ?? null) !==
            JSON.stringify(cell)
          : cell !== null
      ) {
        cells[property.id] = cell;
      }
    }

    if (Object.keys(cells).length > 0) change.cells = cells;
    if (!existing) plan.added.push(change);
    else if (change.title !== undefined || change.cells) plan.rows.push(change);
  }

  return plan;
}
