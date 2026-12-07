import {
  type DecimalValue,
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaScalar,
  isDecimalValue,
  parseDecimalToScaled,
} from '../records/records-01';
import type { RelationalScalarColumnDef } from '../records/records-08';
import type {
  RelationalColumnDef,
  RelationalRow,
  RelationalTableInput,
} from '../records/records-09';
import {
  type AirtableBaseExportLike,
  type AirtableFieldSpecLike,
  type AirtableTableExportLike,
  type ApplyTableMergeOptions,
  BLOCKED_OBJECT_KEYS,
  makeValidTableIoColumnId,
  nullProto,
  type ParseAirtableOptions,
  resolveTableIoLimits,
  type TableIoInferredColumn,
  type TableIoParsedTable,
  type TableIoParseResult,
  type TableMergeApplyResult,
  type TableMergeDiffPlan,
  type TableMergePlanDigests,
  type TableMergeRowDiff,
  toArrayBuffer,
  UTF8_ENCODER,
} from './tableio-01';
import { readSafeZipArchive } from './tableio-02';
import { parseBooleanString, parseFormattedNumberString } from './tableio-03';
import {
  inferTableColumns,
  parseCsvSource,
  parseStrictIsoDateString,
} from './tableio-04';
import { mapAirtableFieldType, serializeAirtableCell } from './tableio-05';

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
        return {
          code: 'tableio-sheet-limit-exceeded',
          message: `Airtable ZIP exceeds maxSheets (${String(limits.maxSheets)}).`,
          ok: false,
        };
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
      return {
        code: 'tableio-invalid-airtable',
        message: 'Airtable ZIP archive contained no CSV tables.',
        ok: false,
      };
    }
    return { ok: true, tables, warnings };
  }

  let payload: AirtableBaseExportLike;
  if (typeof input === 'string' || input instanceof Uint8Array) {
    const rawBytes =
      typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
    if (rawBytes.byteLength > limits.maxInputBytes) {
      return {
        code: 'tableio-invalid-airtable',
        message: `Airtable JSON exceeds maxInputBytes (${String(limits.maxInputBytes)}).`,
        ok: false,
      };
    }
    const text =
      typeof input === 'string'
        ? input
        : new TextDecoder('utf-8', { fatal: false }).decode(input);
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          code: 'tableio-invalid-airtable',
          message: 'Airtable JSON must be an object.',
          ok: false,
        };
      }
      payload = parsed;
    } catch {
      return {
        code: 'tableio-invalid-airtable',
        message: 'Invalid JSON in Airtable source.',
        ok: false,
      };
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
    return {
      code: 'tableio-invalid-airtable',
      message: 'No Airtable tables found in JSON payload.',
      ok: false,
    };
  }
  if (rawTables.length > limits.maxSheets) {
    return {
      code: 'tableio-sheet-limit-exceeded',
      message: `Airtable base exceeds maxSheets (${String(limits.maxSheets)}).`,
      ok: false,
    };
  }

  const parsedTables: TableIoParsedTable[] = [];
  const allWarnings: string[] = [];

  for (let ti = 0; ti < rawTables.length; ti++) {
    const rawTable = rawTables[ti];
    const tableName =
      rawTable.name?.trim() || `Airtable Table ${String(ti + 1)}`;
    const records = Array.isArray(rawTable.records) ? rawTable.records : [];
    if (records.length > limits.maxRows) {
      return {
        code: 'tableio-row-limit-exceeded',
        message: `Airtable table "${tableName}" exceeds maxRows (${String(limits.maxRows)}).`,
        ok: false,
      };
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
      return {
        code: 'tableio-column-limit-exceeded',
        message: `Airtable table "${tableName}" exceeds maxColumns (${String(limits.maxColumns)}).`,
        ok: false,
      };
    }
    if (records.length * headerOrder.length > limits.maxCells) {
      return {
        code: 'tableio-cell-limit-exceeded',
        message: `Airtable table "${tableName}" exceeds maxCells (${String(limits.maxCells)}).`,
        ok: false,
      };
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
          return {
            code: 'tableio-cell-limit-exceeded',
            message: `Airtable cell value exceeds maxCellChars (${String(limits.maxCellChars)}).`,
            ok: false,
          };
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

// Merge with CSV (Primary-Key Upsert + Dry-Run Diff + Digest + Apply)

export function coerceValueForColumn(
  displayVal: string,
  rawVal: DecimalValue | FormulaScalar | readonly string[] | undefined,
  kind: RelationalScalarColumnDef['kind'],
  decimalComma: boolean
):
  | Readonly<{ ok: false; reason: string }>
  | Readonly<{
      ok: true;
      value: DecimalValue | FormulaScalar | readonly string[];
    }> {
  const trimmed = displayVal.trim();
  if (
    trimmed === '' &&
    (rawVal === undefined || rawVal === null || rawVal === '')
  ) {
    return { ok: true, value: null };
  }

  if (kind === 'number') {
    if (isDecimalValue(rawVal)) return { ok: true, value: rawVal };
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      const scaled = parseDecimalToScaled(String(rawVal));
      if (scaled !== null) {
        return {
          ok: true,
          value: { kind: 'decimal', value: formatScaledDecimal(scaled) },
        };
      }
    }
    const parsed = parseFormattedNumberString(displayVal, decimalComma);
    if (!parsed) {
      return { ok: false, reason: 'Invalid numeric value.' };
    }
    return {
      ok: true,
      value: { kind: 'decimal', value: parsed.value },
    };
  }

  if (kind === 'boolean') {
    if (typeof rawVal === 'boolean') return { ok: true, value: rawVal };
    const b = parseBooleanString(displayVal);
    if (b === null) {
      return { ok: false, reason: 'Invalid boolean value.' };
    }
    return { ok: true, value: b };
  }

  if (kind === 'date') {
    const iso = parseStrictIsoDateString(displayVal);
    if (!iso) {
      return { ok: false, reason: 'Invalid ISO date value.' };
    }
    return { ok: true, value: iso };
  }

  if (kind === 'select') {
    if (Array.isArray(rawVal)) return { ok: true, value: rawVal };
    return { ok: true, value: trimmed };
  }

  return { ok: true, value: displayVal };
}

export function canonicalizeKeyValue(
  value: DecimalValue | FormulaScalar | readonly string[] | undefined,
  kind: RelationalScalarColumnDef['kind'],
  matchMode: 'case-insensitive-trimmed' | 'exact'
): string | null {
  if (value === null || value === undefined) return null;
  if (kind === 'number') {
    if (isDecimalValue(value)) {
      const scaled = parseDecimalToScaled(value.value);
      return scaled !== null ? `num:${scaled.toString()}` : null;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      const scaled = parseDecimalToScaled(String(value));
      return scaled !== null ? `num:${scaled.toString()}` : null;
    }
    if (typeof value === 'string') {
      const parsed = parseFormattedNumberString(value, false);
      return parsed ? `num:${parsed.scaled.toString()}` : null;
    }
    return null;
  }
  if (kind === 'date') {
    const str = typeof value === 'string' ? value : formatFormulaScalar(value);
    const iso = parseStrictIsoDateString(str);
    return iso ? `date:${iso}` : null;
  }
  if (kind === 'boolean') {
    if (typeof value === 'boolean') return `bool:${String(value)}`;
    if (typeof value === 'string') {
      const b = parseBooleanString(value);
      return b !== null ? `bool:${String(b)}` : null;
    }
    return null;
  }
  const str = formatFormulaScalar(value);
  const normalized =
    matchMode === 'case-insensitive-trimmed' ? str.trim().toLowerCase() : str;
  if (normalized.trim() === '') return null;
  return `str:${normalized}`;
}

export function cellValuesEqual(
  a: DecimalValue | FormulaScalar | readonly string[] | undefined,
  b: DecimalValue | FormulaScalar | readonly string[] | undefined
): boolean {
  if (
    (a === null || a === undefined || a === '') &&
    (b === null || b === undefined || b === '')
  ) {
    return true;
  }
  if (isDecimalValue(a) && isDecimalValue(b)) {
    const sa = parseDecimalToScaled(a.value);
    const sb = parseDecimalToScaled(b.value);
    return sa !== null && sb !== null ? sa === sb : a.value === b.value;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => item === b[idx]);
  }
  return a === b;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    const v = rec[k];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(k)}:${canonicalJson(v)}`);
  }
  return `{${pairs.join(',')}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = UTF8_ENCODER.encode(text);
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  const arr = new Uint8Array(digest);
  let hex = '';
  for (const byte of arr) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/** Computes deterministic table merge plan digest from `existingTable`, `plan` in the edge-safe engine. */
export async function computeTableMergePlanDigest(
  existingTable: RelationalTableInput,
  plan: TableMergeDiffPlan
): Promise<TableMergePlanDigests> {
  const baseSha256 = await sha256Hex(canonicalJson(existingTable));
  const planSha256 = await sha256Hex(
    canonicalJson({
      baseSha256,
      entries: plan.entries,
      mappings: plan.mappings,
      mode: plan.mode,
      newColumns: plan.newColumns,
      primaryKeyColumnId: plan.primaryKeyColumnId ?? null,
    })
  );
  return { baseSha256, planSha256 };
}

/** Runs apply table merge from `existingTable`, `plan`, `options` within the edge-safe engine. */
export function applyTableMerge(
  existingTable: RelationalTableInput,
  plan: TableMergeDiffPlan,
  options?: ApplyTableMergeOptions
): TableMergeApplyResult {
  if (
    options?.expectedBaseSha256 &&
    options.observedBaseSha256 &&
    options.expectedBaseSha256 !== options.observedBaseSha256
  ) {
    return {
      code: 'tableio-stale-base',
      message: 'Existing table changed since dry-run preview was generated.',
      ok: false,
    };
  }
  if (!options?.allowBlocked) {
    if (plan.blockedReason) {
      return {
        code: 'tableio-merge-blocked',
        message: plan.blockedReason,
        ok: false,
      };
    }
    if (plan.summary.conflicts > 0 || plan.summary.errors > 0) {
      return {
        code: 'tableio-merge-blocked',
        message: `Merge blocked by ${String(plan.summary.conflicts)} conflict(s) and ${String(plan.summary.errors)} error(s).`,
        ok: false,
      };
    }
  }

  const nextColumns: RelationalColumnDef[] = [
    ...existingTable.schema.columns,
    ...plan.newColumns,
  ];

  const deleteIds = new Set<string>();
  const updateMap = new Map<string, TableMergeRowDiff>();
  const createEntries: TableMergeRowDiff[] = [];

  for (const e of plan.entries) {
    if (e.action === 'delete') deleteIds.add(e.targetRowId);
    else if (e.action === 'update') updateMap.set(e.targetRowId, e);
    else if (e.action === 'create') createEntries.push(e);
  }

  const nextRows: RelationalRow[] = [];
  for (const row of existingTable.rows) {
    if (deleteIds.has(row.id)) continue;
    const upd = updateMap.get(row.id);
    if (!upd) {
      nextRows.push(row);
      continue;
    }
    const nextCells = nullProto<
      DecimalValue | FormulaScalar | readonly string[]
    >();
    for (const [k, v] of Object.entries(row.cells)) {
      if (!BLOCKED_OBJECT_KEYS.has(k)) {
        nextCells[k] = v;
      }
    }
    for (const ch of upd.changes) {
      nextCells[ch.columnId] = ch.after;
    }
    nextRows.push({
      cells: nextCells as RelationalRow['cells'],
      id: row.id,
    });
  }

  for (const cr of createEntries) {
    const cells = nullProto<DecimalValue | FormulaScalar | readonly string[]>();
    for (const ch of cr.changes) {
      cells[ch.columnId] = ch.after;
    }
    nextRows.push({
      cells: cells as RelationalRow['cells'],
      id: cr.targetRowId,
    });
  }

  const nextTable: RelationalTableInput = {
    rows: nextRows,
    schema: {
      ...existingTable.schema,
      columns: nextColumns,
    },
  };

  return {
    appliedLinks: nullProto<Readonly<Record<string, readonly string[]>>>(),
    ok: true,
    table: nextTable,
  };
}
