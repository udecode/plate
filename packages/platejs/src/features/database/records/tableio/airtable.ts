import type { RelationalScalarColumnDef } from '../records/relations';
import {
  formatScaledDecimal,
  parseDecimalToScaled,
  type DecimalValue,
  type FormulaScalar,
} from '../records/scalars';
import { BLOCKED_OBJECT_KEYS, makeValidTableIoColumnId } from './columns';
import { parseCsvSource } from './csv';
import { UTF8_ENCODER, nullProto } from './encoding';
import {
  inferTableColumns,
  normalizeExcelFloatString,
  parseStrictIsoDateString,
} from './inference';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoColumnFormatHint,
  type TableIoInferredColumn,
  type TableIoLimits,
  type TableIoParseResult,
  type TableIoParsedTable,
} from './tables';
import { readSafeZipArchive } from './zip';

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

function mapAirtableFieldType(field: AirtableFieldSpecLike): {
  currencySymbol?: '$' | '€' | '£';
  formatHint: TableIoColumnFormatHint;
  kind: RelationalScalarColumnDef['kind'];
  linkedTableId?: string;
  readOnly?: boolean;
  selectOptions?: readonly string[];
} {
  const t = (field.type ?? '').trim();
  const opts = field.options ?? {};

  if (
    t === 'formula' ||
    t === 'rollup' ||
    t === 'count' ||
    t === 'autoNumber' ||
    t === 'createdTime' ||
    t === 'lastModifiedTime'
  ) {
    return {
      formatHint:
        t === 'createdTime' || t === 'lastModifiedTime'
          ? 'date'
          : t === 'count' || t === 'autoNumber'
            ? 'integer'
            : 'plain',
      kind:
        t === 'createdTime' || t === 'lastModifiedTime'
          ? 'date'
          : t === 'count' || t === 'autoNumber'
            ? 'number'
            : 'text',
      readOnly: true,
    };
  }
  if (t === 'checkbox') {
    return { formatHint: 'plain', kind: 'boolean' };
  }
  if (t === 'currency') {
    const sym =
      opts.symbol === '€' || opts.symbol === '£' || opts.symbol === '$'
        ? opts.symbol
        : '$';
    return { currencySymbol: sym, formatHint: 'currency', kind: 'number' };
  }
  if (t === 'percent') {
    return { formatHint: 'percent', kind: 'number' };
  }
  if (t === 'number' || t === 'rating' || t === 'duration') {
    return {
      formatHint: opts.precision === 0 ? 'integer' : 'plain',
      kind: 'number',
    };
  }
  if (t === 'date' || t === 'dateTime') {
    return { formatHint: 'date', kind: 'date' };
  }
  if (t === 'singleSelect' || t === 'multipleSelects') {
    const choices = Array.isArray(opts.choices)
      ? opts.choices
          .map((c) =>
            c &&
            typeof c === 'object' &&
            typeof (c as { name?: unknown }).name === 'string'
              ? (c as { name: string }).name
              : null
          )
          .filter((x): x is string => x !== null)
      : undefined;
    return {
      formatHint: 'select',
      kind: 'select',
      ...(choices && choices.length > 0 ? { selectOptions: choices } : {}),
    };
  }
  if (t === 'email') {
    return { formatHint: 'email', kind: 'text' };
  }
  if (t === 'url') {
    return { formatHint: 'url', kind: 'text' };
  }
  if (t === 'multipleRecordLinks') {
    const linkedTableId =
      typeof opts.linkedTableId === 'string' ? opts.linkedTableId : undefined;
    return {
      formatHint: 'plain',
      kind: 'text',
      ...(linkedTableId ? { linkedTableId } : {}),
    };
  }
  return { formatHint: 'plain', kind: 'text' };
}

function serializeAirtableCell(
  value: unknown,
  fieldType?: string
): {
  display: string;
  raw: DecimalValue | FormulaScalar | readonly string[];
} {
  if (value === null || value === undefined) {
    return { display: '', raw: null };
  }
  if (typeof value === 'boolean') {
    return { display: value ? 'true' : 'false', raw: value };
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const normalized = normalizeExcelFloatString(String(value));
    const scaled = parseDecimalToScaled(normalized);
    if (scaled !== null) {
      const dec: DecimalValue = {
        kind: 'decimal',
        value: formatScaledDecimal(scaled),
      };
      if (fieldType === 'percent') {
        const pctScaled = parseDecimalToScaled(
          normalizeExcelFloatString(String(value * 100))
        );
        return {
          display:
            pctScaled !== null
              ? `${formatScaledDecimal(pctScaled)}%`
              : `${normalized}%`,
          raw: dec,
        };
      }
      return { display: dec.value, raw: dec };
    }
    return { display: normalized, raw: normalized };
  }
  if (typeof value === 'string') {
    if (fieldType === 'date' || fieldType === 'dateTime') {
      const iso = parseStrictIsoDateString(value);
      if (iso) return { display: iso, raw: iso };
    }
    return { display: value, raw: value };
  }
  if (Array.isArray(value)) {
    const items = value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (typeof item === 'number' || typeof item === 'boolean') {
          return String(item);
        }
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as { name?: unknown }).name === 'string'
        ) {
          return (item as { name: string }).name;
        }
        return '';
      })
      .filter((s) => s.length > 0);
    return { display: items.join(', '), raw: items };
  }
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec.email === 'string') {
      return { display: rec.email, raw: rec.email };
    }
    if (typeof rec.name === 'string') {
      return { display: rec.name, raw: rec.name };
    }
    if (typeof rec.url === 'string') return { display: rec.url, raw: rec.url };
    try {
      const serialized = JSON.stringify(rec) ?? '';
      return { display: serialized, raw: serialized };
    } catch {
      return { display: '', raw: '' };
    }
  }
  if (
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'symbol'
  ) {
    const text = String(value);
    return { display: text, raw: text };
  }
  return { display: '', raw: '' };
}

/** Parses and validates airtable source from `input`, `options` for the edge-safe engine. */
export async function parseAirtableSource(
  input: string | Uint8Array | AirtableBaseExportLike,
  options?: ParseAirtableOptions
): Promise<TableIoParseResult> {
  const limits = resolveTableIoLimits(options?.limits);

  // Detect ZIP magic PK\x03\x04 for Airtable multi-CSV ZIP export.
  if (
    input instanceof Uint8Array &&
    input.byteLength >= 4 &&
    input[0] === 0x50 &&
    input[1] === 0x4b &&
    input[2] === 0x03 &&
    input[3] === 0x04
  ) {
    const zip = await readSafeZipArchive(input, limits);
    if (!zip.ok) return zip;
    const tables: TableIoParsedTable[] = [];
    const warnings: string[] = [];

    for (const entry of zip.entries) {
      const lower = entry.name.toLowerCase();
      if (!lower.endsWith('.csv')) continue;
      if (lower.endsWith('comments.csv') || lower.includes('/comments.csv')) {
        warnings.push(`Skipped Airtable metadata file: ${entry.name}.`);
        continue;
      }
      if (tables.length >= limits.maxSheets) {
        return tableIoFailure(
          'tableio-sheet-limit-exceeded',
          `Airtable ZIP exceeds maxSheets (${String(limits.maxSheets)}).`
        );
      }
      const baseName =
        entry.name
          .split('/')
          .at(-1)
          ?.replace(/\.csv$/i, '') ?? 'Airtable Table';
      const csvParsed = parseCsvSource(entry.data, {
        limits,
        tableName: baseName,
      });
      if (!csvParsed.ok) return csvParsed;
      for (const t of csvParsed.tables) {
        tables.push({ ...t, format: 'airtable-zip' });
      }
      warnings.push(...csvParsed.warnings);
    }

    if (tables.length === 0) {
      return tableIoFailure(
        'tableio-invalid-airtable',
        'Airtable ZIP archive contained no CSV tables.'
      );
    }
    return { ok: true, tables, warnings };
  }

  let payload: AirtableBaseExportLike;
  if (typeof input === 'string' || input instanceof Uint8Array) {
    const rawBytes =
      typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
    if (rawBytes.byteLength > limits.maxInputBytes) {
      return tableIoFailure(
        'tableio-invalid-airtable',
        `Airtable JSON exceeds maxInputBytes (${String(limits.maxInputBytes)}).`
      );
    }
    const text =
      typeof input === 'string'
        ? input
        : new TextDecoder('utf-8', { fatal: false }).decode(input);
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return tableIoFailure(
          'tableio-invalid-airtable',
          'Airtable JSON must be an object.'
        );
      }
      payload = parsed;
    } catch {
      return tableIoFailure(
        'tableio-invalid-airtable',
        'Invalid JSON in Airtable source.'
      );
    }
  } else {
    payload = input;
  }

  const rawTables: AirtableTableExportLike[] = [];
  if (Array.isArray(payload.tables)) {
    rawTables.push(...payload.tables);
  } else if (payload.tablesById && typeof payload.tablesById === 'object') {
    for (const [tId, tDef] of Object.entries(payload.tablesById)) {
      if (BLOCKED_OBJECT_KEYS.has(tId) || !tDef || typeof tDef !== 'object') {
        continue;
      }
      const byIdRecs = payload.recordsById?.[tId];
      const records = Array.isArray(tDef.records)
        ? tDef.records
        : byIdRecs && typeof byIdRecs === 'object'
          ? Object.values(byIdRecs)
          : [];
      rawTables.push({ ...tDef, id: tDef.id ?? tId, records });
    }
  } else if (Array.isArray(payload.records) || Array.isArray(payload.fields)) {
    rawTables.push({
      fields: payload.fields,
      name: payload.tableName ?? options?.tableName ?? 'Airtable Table',
      records: payload.records,
    });
  }

  if (rawTables.length === 0) {
    return tableIoFailure(
      'tableio-invalid-airtable',
      'No Airtable tables found in JSON payload.'
    );
  }
  if (rawTables.length > limits.maxSheets) {
    return tableIoFailure(
      'tableio-sheet-limit-exceeded',
      `Airtable base exceeds maxSheets (${String(limits.maxSheets)}).`
    );
  }

  const parsedTables: TableIoParsedTable[] = [];
  const allWarnings: string[] = [];

  for (let ti = 0; ti < rawTables.length; ti++) {
    const rawTable = rawTables[ti];
    const tableName =
      rawTable.name?.trim() || `Airtable Table ${String(ti + 1)}`;
    const records = Array.isArray(rawTable.records) ? rawTable.records : [];
    if (records.length > limits.maxRows) {
      return tableIoFailure(
        'tableio-row-limit-exceeded',
        `Airtable table "${tableName}" exceeds maxRows (${String(limits.maxRows)}).`
      );
    }

    const fieldDefs = new Map<string, AirtableFieldSpecLike>();
    const headerOrder: string[] = [];
    if (Array.isArray(rawTable.fields)) {
      for (const f of rawTable.fields) {
        if (!f || typeof f.name !== 'string' || !f.name.trim()) continue;
        if (!fieldDefs.has(f.name)) {
          fieldDefs.set(f.name, f);
          headerOrder.push(f.name);
        }
      }
    }
    for (const rec of records) {
      if (!rec?.fields || typeof rec.fields !== 'object') continue;
      for (const key of Object.keys(rec.fields)) {
        if (BLOCKED_OBJECT_KEYS.has(key)) continue;
        if (!fieldDefs.has(key)) {
          fieldDefs.set(key, { name: key });
          headerOrder.push(key);
        }
      }
    }

    if (headerOrder.length > limits.maxColumns) {
      return tableIoFailure(
        'tableio-column-limit-exceeded',
        `Airtable table "${tableName}" exceeds maxColumns (${String(limits.maxColumns)}).`
      );
    }
    if (records.length * headerOrder.length > limits.maxCells) {
      return tableIoFailure(
        'tableio-cell-limit-exceeded',
        `Airtable table "${tableName}" exceeds maxCells (${String(limits.maxCells)}).`
      );
    }

    const rows: Array<Record<string, string>> = [];
    const rawCellsList: Array<
      Record<string, DecimalValue | FormulaScalar | readonly string[]>
    > = [];
    const recordIds: Array<string | undefined> = [];
    const rowMissingHeaders: Array<Set<string>> = [];

    for (const rec of records) {
      const displayRow = nullProto<string>();
      const rawRow = nullProto<
        DecimalValue | FormulaScalar | readonly string[]
      >();
      const missing = new Set<string>();
      const recFields = rec?.fields ?? {};
      recordIds.push(typeof rec?.id === 'string' ? rec.id : undefined);

      for (const h of headerOrder) {
        if (!Object.hasOwn(recFields, h)) {
          missing.add(h);
          displayRow[h] = '';
          rawRow[h] = null;
          continue;
        }
        const fSpec = fieldDefs.get(h);
        const serialized = serializeAirtableCell(recFields[h], fSpec?.type);
        if (serialized.display.length > limits.maxCellChars) {
          return tableIoFailure(
            'tableio-cell-limit-exceeded',
            `Airtable cell value exceeds maxCellChars (${String(limits.maxCellChars)}).`
          );
        }
        displayRow[h] = serialized.display;
        rawRow[h] = serialized.raw;
      }
      rows.push(displayRow);
      rawCellsList.push(rawRow);
      rowMissingHeaders.push(missing);
    }

    const fallbackInferred = inferTableColumns(headerOrder, rows);
    const usedIds = new Set<string>();
    const inferredColumns: TableIoInferredColumn[] = headerOrder.map(
      (header, idx) => {
        const fSpec = fieldDefs.get(header);
        const base = fallbackInferred[idx];
        const id = makeValidTableIoColumnId(header, usedIds, idx);
        if (!fSpec?.type) {
          return { ...base, id };
        }
        const mapped = mapAirtableFieldType(fSpec);
        return {
          confidence: 1,
          ...(mapped.currencySymbol
            ? { currencySymbol: mapped.currencySymbol }
            : {}),
          distinctCount: base.distinctCount,
          formatHint: mapped.formatHint,
          header,
          id,
          kind: mapped.kind,
          ...(mapped.linkedTableId
            ? { linkedTableId: mapped.linkedTableId }
            : {}),
          nonEmptyCount: base.nonEmptyCount,
          ...(mapped.readOnly ? { readOnly: true } : {}),
          sampleValues: base.sampleValues,
          ...(mapped.selectOptions
            ? { selectOptions: mapped.selectOptions }
            : {}),
        };
      }
    );

    const tableWarnings: string[] = [];
    const roCount = inferredColumns.filter((c) => c.readOnly).length;
    if (roCount > 0) {
      tableWarnings.push(
        `${String(roCount)} computed Airtable field(s) marked read-only and skipped by default.`
      );
    }
    allWarnings.push(...tableWarnings);

    parsedTables.push({
      detectedFormulas: [],
      format: 'airtable-json',
      headers: headerOrder,
      inferredColumns,
      name: tableName,
      rawCells: rawCellsList,
      recordIds,
      rowMissingHeaders,
      rows,
      warnings: tableWarnings,
    });
  }

  return { ok: true, tables: parsedTables, warnings: allWarnings };
}
