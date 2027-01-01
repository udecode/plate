import { SafeZipReader } from '../../../internal/edge-zip';
import { isRecord, isReserved } from '../../../internal/engine-kit';
import {
  formatScaledDecimal,
  parseDecimalToScaled,
  type FormulaScalar,
} from '../records/scalars';
import { parseCsvSource } from './csv';
import {
  collectTable,
  normalizeExcelFloatString,
  parseStrictIsoDateString,
} from './inference';
import {
  checkLimit,
  failureOf,
  refuse,
  resolveTableIoLimits,
  type ResolvedTableIoLimits,
  type TableIoInferredColumn,
  type TableIoLimits,
  type TableIoParseResult,
  type TableIoParsedTable,
  type TableStreamEvent,
} from './tables';

/** Structured payload carrying `id`, `name`, `options`, `type` for the edge-safe engine. */
export type AirtableFieldSpecLike = Readonly<{
  id?: string;
  name: string;
  options?: Readonly<Record<string, unknown>>;
  type?: string;
}>;

/** Structured payload carrying `createdTime`, `fields`, `id` for the edge-safe engine. */
export type AirtableRecordLike = Readonly<{
  createdTime?: string;
  fields?: Readonly<Record<string, unknown>>;
  id?: string;
}>;

/** Structured payload carrying `fields`, `id`, `name`, `primaryFieldId`, `records` for the edge-safe engine. */
export type AirtableTableExportLike = Readonly<{
  fields?: readonly AirtableFieldSpecLike[];
  id?: string;
  name?: string;
  primaryFieldId?: string;
  records?: readonly AirtableRecordLike[];
}>;

/** Structured payload carrying `fields`, `records`, `recordsById`, `tableName`, `tables`, and more for the edge-safe engine. */
export type AirtableBaseExportLike = Readonly<{
  fields?: readonly AirtableFieldSpecLike[];
  records?: readonly AirtableRecordLike[];
  recordsById?: Readonly<
    Record<string, Readonly<Record<string, AirtableRecordLike>>>
  >;
  tableName?: string;
  tables?: readonly AirtableTableExportLike[];
  tablesById?: Readonly<Record<string, AirtableTableExportLike>>;
}>;

/** Structured payload carrying `limits`, `tableName` for the edge-safe engine. */
export type ParseAirtableOptions = Readonly<{
  limits?: TableIoLimits;
  tableName?: string;
}>;

// Airtable Base Parser (Meta+Records JSON, eDiscovery JSON, multi-CSV ZIP)

type FieldType = Pick<
  TableIoInferredColumn,
  'currencySymbol' | 'formatHint' | 'kind' | 'linkedTableId' | 'readOnly'
>;
/** The types that are not plain text. Airtable computes the read-only ones. */
const FIELD_TYPES: Readonly<Record<string, FieldType>> = {
  autoNumber: { formatHint: 'integer', kind: 'number', readOnly: true },
  checkbox: { formatHint: 'plain', kind: 'boolean' },
  count: { formatHint: 'integer', kind: 'number', readOnly: true },
  createdTime: { formatHint: 'date', kind: 'date', readOnly: true },
  currency: { formatHint: 'currency', kind: 'number' },
  date: { formatHint: 'date', kind: 'date' },
  dateTime: { formatHint: 'date', kind: 'date' },
  duration: { formatHint: 'plain', kind: 'number' },
  email: { formatHint: 'email', kind: 'text' },
  formula: { formatHint: 'plain', kind: 'text', readOnly: true },
  lastModifiedTime: { formatHint: 'date', kind: 'date', readOnly: true },
  multipleSelects: { formatHint: 'select', kind: 'select' },
  number: { formatHint: 'plain', kind: 'number' },
  percent: { formatHint: 'percent', kind: 'number' },
  rating: { formatHint: 'plain', kind: 'number' },
  rollup: { formatHint: 'plain', kind: 'text', readOnly: true },
  singleSelect: { formatHint: 'select', kind: 'select' },
  url: { formatHint: 'url', kind: 'text' },
};

const nameOf = (value: unknown): string | undefined =>
  isRecord(value) && typeof value.name === 'string' ? value.name : undefined;

function fieldTypeOf(
  type: string,
  options: Readonly<Record<string, unknown>> = {}
): FieldType & Pick<TableIoInferredColumn, 'selectOptions'> {
  const field: FieldType = Object.hasOwn(FIELD_TYPES, type)
    ? FIELD_TYPES[type]
    : { formatHint: 'plain', kind: 'text' };
  const { choices, linkedTableId, precision, symbol } = options;
  if (type === 'currency') {
    const isKnown = symbol === '€' || symbol === '£';
    return { ...field, currencySymbol: isKnown ? symbol : '$' };
  }
  if (type === 'multipleRecordLinks' && typeof linkedTableId === 'string') {
    return { ...field, ...(linkedTableId && { linkedTableId }) };
  }
  if (field.formatHint === 'select' && Array.isArray(choices)) {
    const selectOptions = choices.flatMap((choice) => nameOf(choice) ?? []);
    return { ...field, ...(selectOptions.length && { selectOptions }) };
  }
  const isWhole =
    precision === 0 && ['duration', 'number', 'rating'].includes(type);
  return isWhole ? { ...field, formatHint: 'integer' } : field;
}

/** What a cell shows, and its value for a merge when that is not the same text. */
function readCell(
  value: unknown,
  type: string | undefined
): Readonly<{ display: string; raw: FormulaScalar }> {
  const same = (text: string) => ({ display: text, raw: text });
  if (value === null || value === undefined) return { display: '', raw: null };
  if (typeof value === 'boolean') return { display: String(value), raw: value };
  if (typeof value === 'number' && Number.isFinite(value)) {
    const decimalOf = (number: number) => {
      const text = normalizeExcelFloatString(String(number));
      const scaled = parseDecimalToScaled(text);
      return {
        scaled,
        text: scaled === null ? text : formatScaledDecimal(scaled),
      };
    };
    const { scaled, text } = decimalOf(value);
    if (scaled === null) return same(text);
    return {
      display: type === 'percent' ? `${decimalOf(value * 100).text}%` : text,
      raw: { kind: 'decimal', value: text },
    };
  }
  if (typeof value === 'string') {
    const isDate = type === 'date' || type === 'dateTime';
    return same((isDate && parseStrictIsoDateString(value)) || value);
  }
  if (Array.isArray(value)) {
    const items = value.flatMap((item) => {
      const isPlain = /^(?:boolean|number|string)$/.test(typeof item);
      return (isPlain ? String(item) : nameOf(item)) || [];
    });
    return { display: items.join(', '), raw: items };
  }
  if (!isRecord(value)) return same('');
  const text = [value.email, value.name, value.url].find(
    (part) => typeof part === 'string'
  );
  if (typeof text === 'string') return same(text);
  try {
    return same(JSON.stringify(value) ?? '');
  } catch {
    return same('');
  }
}

async function readCsvArchive(
  bytes: Uint8Array,
  limits: ResolvedTableIoLimits
): Promise<TableIoParseResult> {
  const reader = new SafeZipReader(bytes, limits);
  const tables: TableIoParsedTable[] = [];
  const warnings: string[] = [];
  for (const entry of reader.entries) {
    // A file that is no table is read too, because this also checks its checksum.
    const data = await reader.read(entry);
    if (!/\.csv$/i.test(entry.name)) continue;
    if (/comments\.csv$|\/comments\.csv/i.test(entry.name)) {
      warnings.push(`Skipped Airtable metadata file: ${entry.name}.`);
      continue;
    }
    checkLimit('sheet', tables.length + 1, limits, 'Airtable ZIP');
    const tableName = entry.name.replaceAll(/^.*\/|\.csv$/gi, '');
    const parsed = parseCsvSource(data, { limits, tableName });
    if (!parsed.ok) return parsed;
    for (const table of parsed.tables) {
      tables.push({ ...table, format: 'airtable-zip' });
    }
    warnings.push(...parsed.warnings);
  }
  if (!tables.length) {
    throw refuse(
      'invalid-airtable',
      'Airtable ZIP archive contained no CSV tables.'
    );
  }
  return { ok: true, tables, warnings };
}

function readJson(
  input: string | Uint8Array,
  maxInputBytes: number
): AirtableBaseExportLike {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input;
  if (bytes.byteLength > maxInputBytes) {
    throw refuse(
      'invalid-airtable',
      `Airtable JSON exceeds maxInputBytes (${maxInputBytes}).`
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(
      typeof input === 'string' ? input : new TextDecoder().decode(input)
    );
  } catch {
    throw refuse('invalid-airtable', 'Invalid JSON in Airtable source.');
  }
  if (isRecord(value)) return value;
  throw refuse('invalid-airtable', 'Airtable JSON must be an object.');
}

/** The tables of an export, in each of the three shapes that Airtable tools write. */
function tablesOf(
  base: AirtableBaseExportLike,
  tableName = 'Airtable Table'
): readonly AirtableTableExportLike[] {
  if (Array.isArray(base.tables)) return base.tables;
  if (isRecord(base.tablesById)) {
    return Object.entries(base.tablesById).flatMap(([id, table]) => {
      if (isReserved(id) || !isRecord(table)) return [];
      const records = Array.isArray(table.records)
        ? table.records
        : Object.values(base.recordsById?.[id] ?? {});
      return { ...table, id: table.id ?? id, records };
    });
  }
  const { fields, records } = base;
  if (!Array.isArray(records) && !Array.isArray(fields)) return [];
  return [{ fields, name: base.tableName ?? tableName, records }];
}

function readTable(
  table: AirtableTableExportLike,
  index: number,
  limits: ResolvedTableIoLimits
): TableIoParsedTable {
  const name = table.name?.trim() || `Airtable Table ${index + 1}`;
  const records = Array.isArray(table.records) ? table.records : [];
  const source = `Airtable table "${name}"`;
  checkLimit('row', records.length, limits, source);

  const fields = new Map<string, AirtableFieldSpecLike>();
  for (const field of Array.isArray(table.fields) ? table.fields : []) {
    const isNew = nameOf(field)?.trim() && !fields.has(field.name);
    if (isNew) fields.set(field.name, field);
  }
  for (const record of records) {
    for (const key of Object.keys(record?.fields ?? {})) {
      if (!isReserved(key) && !fields.has(key)) fields.set(key, { name: key });
    }
  }
  const headers = [...fields.keys()];
  checkLimit('column', headers.length, limits, source);
  checkLimit('cell', records.length * headers.length, limits, source);

  const rawCells: Array<Readonly<Record<string, FormulaScalar>>> = [];
  const readRows = function* (): Generator<TableStreamEvent> {
    for (const record of records) {
      const values = record?.fields ?? {};
      const raw: Record<string, FormulaScalar> = Object.create(null);
      const cells = headers.map((header) => {
        raw[header] = null;
        if (!Object.hasOwn(values, header)) return undefined;
        const cell = readCell(values[header], fields.get(header)?.type);
        if (cell.display.length > limits.maxCellChars) {
          throw refuse(
            'cell-limit-exceeded',
            `Airtable cell value exceeds maxCellChars (${limits.maxCellChars}).`
          );
        }
        raw[header] = cell.raw;
        return cell.display;
      });
      rawCells.push(raw);
      yield { cells, kind: 'row' };
    }
  };
  const content = collectTable(readRows(), { headers });
  const inferredColumns = content.inferredColumns.map((column) => {
    const { options, type } = fields.get(column.header) ?? {};
    if (!type) return column;
    const { distinctCount, header, id, nonEmptyCount, sampleValues } = column;
    return {
      confidence: 1,
      distinctCount,
      header,
      id,
      nonEmptyCount,
      sampleValues,
      ...fieldTypeOf(type.trim(), options),
    };
  });
  const readOnlyCount = inferredColumns.filter((each) => each.readOnly).length;
  return {
    ...content,
    format: 'airtable-json',
    inferredColumns,
    name,
    rawCells,
    recordIds: records.map((record) =>
      typeof record?.id === 'string' ? record.id : undefined
    ),
    warnings: readOnlyCount
      ? [
          `${readOnlyCount} computed Airtable field(s) marked read-only and skipped by default.`,
        ]
      : [],
  };
}

const isZip = (bytes: Uint8Array) =>
  [0x50, 0x4b, 0x03, 0x04].every((byte, index) => bytes[index] === byte);

/** Parses and validates airtable source from `input`, `options` for the edge-safe engine. */
export async function parseAirtableSource(
  input: string | Uint8Array | AirtableBaseExportLike,
  options?: ParseAirtableOptions
): Promise<TableIoParseResult> {
  const limits = resolveTableIoLimits(options?.limits);
  try {
    if (input instanceof Uint8Array && isZip(input)) {
      return await readCsvArchive(input, limits);
    }
    const base =
      typeof input === 'string' || input instanceof Uint8Array
        ? readJson(input, limits.maxInputBytes)
        : input;
    const sources = tablesOf(base, options?.tableName);
    if (!sources.length) {
      throw refuse(
        'invalid-airtable',
        'No Airtable tables found in JSON payload.'
      );
    }
    checkLimit('sheet', sources.length, limits, 'Airtable base');
    const tables = sources.map((table, i) => readTable(table, i, limits));
    return { ok: true, tables, warnings: tables.flatMap((t) => t.warnings) };
  } catch (error) {
    return failureOf(error);
  }
}
