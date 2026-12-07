import type { RelationalScalarColumnDef } from '../records/records-08';
import type { RelationalTableSchema } from '../records/records-09';
import { formatIsoDate, parseIsoDate } from '../records/records-12';
import {
  decodeTextWithFallback,
  type InferTableColumnsOptions,
  isValidTableIoColumnId,
  makeValidTableIoColumnId,
  nullProto,
  type ParseCsvOptions,
  resolveTableIoLimits,
  type TableIoColumnFormatHint,
  type TableIoColumnMapping,
  type TableIoErrorCode,
  type TableIoInferredColumn,
  type TableIoParsedTable,
  type TableIoParseResult,
  UTF8_ENCODER,
} from './tableio-01';
import {
  EMAIL_RE,
  ISO_DATE_STRICT_RE,
  parseBooleanString,
  parseFormattedNumberString,
  URL_RE,
} from './tableio-03';

export function parseStrictIsoDateString(raw: string): string | null {
  const trimmed = raw.trim();
  const m = ISO_DATE_STRICT_RE.exec(trimmed);
  if (!m) return null;
  const datePart = `${m[1]}-${m[2]}-${m[3]}`;
  const dayNum = parseIsoDate(datePart);
  if (dayNum === null) return null;
  return formatIsoDate(dayNum);
}

/** Runs infer table columns from `headers`, `rows`, `options` within the edge-safe engine. */
export function inferTableColumns(
  headers: readonly string[],
  rows: ReadonlyArray<Readonly<Record<string, string>>>,
  options?: InferTableColumnsOptions
): readonly TableIoInferredColumn[] {
  const usedIds = new Set<string>(
    options?.existingIds
      ? [...options.existingIds].map((id) => id.toLowerCase())
      : []
  );
  const decimalComma = options?.decimalComma === true;

  return headers.map((header, idx) => {
    const id = makeValidTableIoColumnId(header, usedIds, idx);
    const nonEmpty: string[] = [];
    const distinct = new Set<string>();

    for (const row of rows) {
      const val = Object.hasOwn(row, header) ? (row[header] ?? '').trim() : '';
      if (!val) continue;
      nonEmpty.push(val);
      if (distinct.size < 64) distinct.add(val);
    }

    const sampleValues = nonEmpty.slice(0, 3);
    const nonEmptyCount = nonEmpty.length;
    const distinctCount = distinct.size;

    if (nonEmptyCount === 0) {
      return {
        confidence: 0.5,
        distinctCount: 0,
        formatHint: 'plain',
        header,
        id,
        kind: 'text',
        nonEmptyCount: 0,
        sampleValues: [],
      };
    }

    let boolHits = 0;
    let numHits = 0;
    let intHits = 0;
    let currencyHits = 0;
    let percentHits = 0;
    let dateHits = 0;
    let emailHits = 0;
    let urlHits = 0;
    let currencySymbol: '$' | '€' | '£' | undefined;

    for (const val of nonEmpty) {
      if (parseBooleanString(val) !== null) boolHits += 1;
      const num = parseFormattedNumberString(val, decimalComma);
      if (num !== null) {
        numHits += 1;
        if (num.isInteger) intHits += 1;
        if (num.currencySymbol) {
          currencyHits += 1;
          currencySymbol ??= num.currencySymbol;
        }
        if (num.isPercent) percentHits += 1;
      }
      if (parseStrictIsoDateString(val) !== null) dateHits += 1;
      if (EMAIL_RE.test(val)) emailHits += 1;
      if (URL_RE.test(val)) urlHits += 1;
    }

    const ratio = (hits: number) => hits / nonEmptyCount;

    if (boolHits === nonEmptyCount) {
      return {
        confidence: 1,
        distinctCount,
        formatHint: 'plain',
        header,
        id,
        kind: 'boolean',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(numHits) >= 0.9) {
      let formatHint: TableIoColumnFormatHint = 'plain';
      if (currencyHits > 0 && ratio(currencyHits) >= 0.5) {
        formatHint = 'currency';
      } else if (percentHits > 0 && ratio(percentHits) >= 0.5) {
        formatHint = 'percent';
      } else if (intHits === numHits) {
        formatHint = 'integer';
      }
      return {
        confidence: Number(ratio(numHits).toFixed(2)),
        ...(currencySymbol ? { currencySymbol } : {}),
        distinctCount,
        formatHint,
        header,
        id,
        kind: 'number',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(dateHits) >= 0.9) {
      return {
        confidence: Number(ratio(dateHits).toFixed(2)),
        distinctCount,
        formatHint: 'date',
        header,
        id,
        kind: 'date',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(emailHits) >= 0.9) {
      return {
        confidence: Number(ratio(emailHits).toFixed(2)),
        distinctCount,
        formatHint: 'email',
        header,
        id,
        kind: 'text',
        nonEmptyCount,
        sampleValues,
      };
    }

    if (ratio(urlHits) >= 0.9) {
      return {
        confidence: Number(ratio(urlHits).toFixed(2)),
        distinctCount,
        formatHint: 'url',
        header,
        id,
        kind: 'text',
        nonEmptyCount,
        sampleValues,
      };
    }

    const maxDistinctLen = [...distinct].reduce(
      (max, v) => Math.max(max, v.length),
      0
    );
    if (
      nonEmptyCount >= 3 &&
      distinctCount >= 2 &&
      distinctCount <= 12 &&
      distinctCount / nonEmptyCount <= 0.6 &&
      maxDistinctLen <= 48
    ) {
      return {
        confidence: 0.85,
        distinctCount,
        formatHint: 'select',
        header,
        id,
        kind: 'select',
        nonEmptyCount,
        sampleValues,
        selectOptions: [...distinct].sort(),
      };
    }

    return {
      confidence: 1,
      distinctCount,
      formatHint: 'plain',
      header,
      id,
      kind: 'text',
      nonEmptyCount,
      sampleValues,
    };
  });
}

/** Runs suggest column mappings from `inferred`, `existingSchema` within the edge-safe engine. */
export function suggestColumnMappings(
  inferred: readonly TableIoInferredColumn[],
  existingSchema?: RelationalTableSchema
): readonly TableIoColumnMapping[] {
  const existingScalarCols = (existingSchema?.columns ?? []).filter(
    (col): col is RelationalScalarColumnDef =>
      col.kind === 'boolean' ||
      col.kind === 'date' ||
      col.kind === 'number' ||
      col.kind === 'select' ||
      col.kind === 'text'
  );
  const computedIds = new Set(
    (existingSchema?.columns ?? [])
      .filter(
        (col) =>
          col.kind === 'formula' ||
          col.kind === 'lookup' ||
          col.kind === 'rollup' ||
          col.kind === 'relation'
      )
      .map((col) => col.id.toLowerCase())
  );
  const existingAllIds = new Set(
    (existingSchema?.columns ?? []).map((col) => col.id.toLowerCase())
  );

  const byId = new Map<string, RelationalScalarColumnDef>();
  const byName = new Map<string, RelationalScalarColumnDef>();
  const bySlug = new Map<string, RelationalScalarColumnDef>();

  for (const col of existingScalarCols) {
    byId.set(col.id.toLowerCase(), col);
    byName.set(col.name.trim().toLowerCase(), col);
    const slug = col.name
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, '_');
    if (slug) bySlug.set(slug, col);
  }

  const assignedTargets = new Set<string>();
  const usedNewIds = new Set<string>(existingAllIds);

  return inferred.map((col, idx) => {
    if (col.readOnly) {
      return {
        formatHint: col.formatHint,
        skip: true,
        sourceHeader: col.header,
        targetColumnId: col.id,
        targetKind: col.kind,
        targetLabel: col.header,
      };
    }

    const headerKey = col.header.trim().toLowerCase();
    const headerSlug = headerKey.replaceAll(/[^a-z0-9]+/g, '_');
    const matched =
      byId.get(col.id.toLowerCase()) ??
      byId.get(headerKey) ??
      byName.get(headerKey) ??
      bySlug.get(headerSlug);

    if (matched && !assignedTargets.has(matched.id.toLowerCase())) {
      assignedTargets.add(matched.id.toLowerCase());
      return {
        formatHint: col.formatHint,
        skip: false,
        sourceHeader: col.header,
        targetColumnId: matched.id,
        targetKind: matched.kind,
        targetLabel: matched.name,
      };
    }

    let targetId = col.id;
    if (
      computedIds.has(targetId.toLowerCase()) ||
      assignedTargets.has(targetId.toLowerCase()) ||
      usedNewIds.has(targetId.toLowerCase()) ||
      !isValidTableIoColumnId(targetId)
    ) {
      targetId = makeValidTableIoColumnId(col.header, usedNewIds, idx);
    } else {
      usedNewIds.add(targetId.toLowerCase());
    }
    assignedTargets.add(targetId.toLowerCase());

    return {
      formatHint: col.formatHint,
      skip: false,
      sourceHeader: col.header,
      targetColumnId: targetId,
      targetKind: col.kind,
      targetLabel: col.header,
    };
  });
}

// CSV Parser (RFC 4180 + encoding + strict delimiter sniff)

function parseCsvRecordsRaw(
  text: string,
  delimiter: string,
  maxRows: number,
  maxColumns: number,
  maxCells: number,
  maxCellChars: number
):
  | Readonly<{ code: TableIoErrorCode; message: string; ok: false }>
  | Readonly<{ ok: true; records: string[][] }> {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let cellCount = 0;

  const pushField = (): boolean => {
    if (field.length > maxCellChars) {
      return false;
    }
    row.push(field);
    field = '';
    cellCount += 1;
    return row.length <= maxColumns && cellCount <= maxCells;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      if (!pushField()) {
        return {
          code:
            row.length >= maxColumns
              ? 'tableio-column-limit-exceeded'
              : 'tableio-cell-limit-exceeded',
          message: 'CSV exceeded column, cell, or cell-length limits.',
          ok: false,
        };
      }
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      if (!pushField()) {
        return {
          code: 'tableio-cell-limit-exceeded',
          message: 'CSV exceeded cell or column limits.',
          ok: false,
        };
      }
      // Skip completely trailing empty line.
      if (!(row.length === 1 && row[0] === '' && i >= text.length - 1)) {
        records.push(row);
        if (records.length > maxRows + 1) {
          return {
            code: 'tableio-row-limit-exceeded',
            message: `CSV row count exceeds maxRows (${String(maxRows)}).`,
            ok: false,
          };
        }
      }
      row = [];
      continue;
    }
    field += ch;
  }

  if (inQuotes) {
    return {
      code: 'tableio-invalid-csv',
      message: 'Unterminated quoted field in CSV input.',
      ok: false,
    };
  }

  if (field.length > 0 || row.length > 0) {
    if (!pushField()) {
      return {
        code: 'tableio-cell-limit-exceeded',
        message: 'CSV exceeded cell or column limits.',
        ok: false,
      };
    }
    records.push(row);
    if (records.length > maxRows + 1) {
      return {
        code: 'tableio-row-limit-exceeded',
        message: `CSV row count exceeds maxRows (${String(maxRows)}).`,
        ok: false,
      };
    }
  }

  return { ok: true, records };
}

function sniffCsvDelimiter(text: string): ',' | ';' | '\t' | '|' {
  const candidates: ReadonlyArray<',' | ';' | '\t' | '|'> = [
    ',',
    ';',
    '\t',
    '|',
  ];
  const sampleText = text.slice(0, 16_384);
  let best: ',' | ';' | '\t' | '|' = ',';
  let bestCols = 1;

  for (const delim of candidates) {
    const parsed = parseCsvRecordsRaw(sampleText, delim, 20, 128, 4096, 32_767);
    if (!parsed.ok || parsed.records.length === 0) continue;
    const nonEmpty = parsed.records.filter(
      (r) => !(r.length === 1 && r[0].trim() === '')
    );
    if (nonEmpty.length === 0) continue;
    const colCount = nonEmpty[0].length;
    if (colCount <= 1) continue;
    const allConsistent = nonEmpty.every((r) => r.length === colCount);
    if (allConsistent && colCount > bestCols) {
      bestCols = colCount;
      best = delim;
    }
  }
  return best;
}

export function deduplicateHeaders(rawHeaders: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, idx) => {
    const base = raw.trim() || `Column ${String(idx + 1)}`;
    const lower = base.toLowerCase();
    const count = seen.get(lower) ?? 0;
    seen.set(lower, count + 1);
    return count === 0 ? base : `${base} (${String(count + 1)})`;
  });
}

/** Parses and validates csv source from `input`, `options` for the edge-safe engine. */
export function parseCsvSource(
  input: string | Uint8Array,
  options?: ParseCsvOptions
): TableIoParseResult {
  const limits = resolveTableIoLimits(options?.limits);
  const warnings: string[] = [];
  let text: string;
  let encoding: 'utf-8' | 'utf-16be' | 'utf-16le' | 'windows-1252' = 'utf-8';

  if (typeof input === 'string') {
    const byteLen = UTF8_ENCODER.encode(input).byteLength;
    if (byteLen > limits.maxInputBytes) {
      return {
        code: 'tableio-invalid-csv',
        message: `CSV input exceeds maxInputBytes (${String(limits.maxInputBytes)}).`,
        ok: false,
      };
    }
    text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  } else {
    if (input.byteLength > limits.maxInputBytes) {
      return {
        code: 'tableio-invalid-csv',
        message: `CSV input exceeds maxInputBytes (${String(limits.maxInputBytes)}).`,
        ok: false,
      };
    }
    const decoded = decodeTextWithFallback(input);
    ({ encoding, text } = decoded);
    if (decoded.warning) warnings.push(decoded.warning);
  }

  const delimiter = options?.delimiter ?? sniffCsvDelimiter(text);
  const parsed = parseCsvRecordsRaw(
    text,
    delimiter,
    limits.maxRows,
    limits.maxColumns,
    limits.maxCells,
    limits.maxCellChars
  );
  if (!parsed.ok) return parsed;

  if (parsed.records.length === 0) {
    return {
      code: 'tableio-invalid-csv',
      message: 'CSV input contains no header row.',
      ok: false,
    };
  }

  const rawHeaderRow = parsed.records[0];
  const headers = deduplicateHeaders(rawHeaderRow);
  const rows: Array<Record<string, string>> = [];
  const rowMissingHeaders: Array<Set<string>> = [];
  let raggedCount = 0;

  for (let r = 1; r < parsed.records.length; r++) {
    const rec = parsed.records[r];
    if (rec.length === 1 && rec[0].trim() === '' && headers.length > 1) {
      continue;
    }
    if (rec.length !== headers.length) raggedCount += 1;
    const obj = nullProto<string>();
    const missing = new Set<string>();
    for (let c = 0; c < headers.length; c++) {
      const h = headers[c];
      if (c >= rec.length) {
        missing.add(h);
        obj[h] = '';
      } else {
        obj[h] = rec[c];
      }
    }
    rows.push(obj);
    rowMissingHeaders.push(missing);
  }

  if (raggedCount > 0) {
    warnings.push(
      `${String(raggedCount)} row(s) had a different column count than the header row.`
    );
  }

  const inferredColumns = inferTableColumns(headers, rows, {
    decimalComma: delimiter === ';',
  });

  const table: TableIoParsedTable = {
    delimiter,
    detectedFormulas: [],
    encoding,
    format: 'csv',
    headers,
    inferredColumns,
    name: options?.tableName?.trim() || 'Imported CSV',
    rowMissingHeaders,
    rows,
    warnings,
  };

  return { ok: true, tables: [table], warnings };
}

// OOXML `.xlsx` Parser (ECMA-376, safe ZIP + callback XML scanner)

export const EXTERNAL_URI_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\\\\)/i;

export function resolveArchiveRelativePath(
  baseDir: string,
  target: string
): string | null {
  if (!target || target.includes('\\') || target.includes('\0')) return null;
  if (EXTERNAL_URI_SCHEME_RE.test(target)) return null;
  const cleaned = target.startsWith('/')
    ? target.slice(1)
    : baseDir
      ? `${baseDir}/${target}`
      : target;
  const parts: string[] = [];
  for (const seg of cleaned.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function parseExcelColumnLetters(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    const code = letters.charCodeAt(i) - 64;
    if (code < 1 || code > 26) return -1;
    col = col * 26 + code;
  }
  return col - 1;
}

export function columnIndexToExcelLetters(colIndex: number): string {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function parseExcelCellRef(
  ref: string
): { col: number; row: number } | null {
  const m = /^([A-Za-z]{1,3})(\d+)$/.exec(ref.trim());
  if (!m) return null;
  const col = parseExcelColumnLetters(m[1].toUpperCase());
  const row = Number.parseInt(m[2], 10) - 1;
  if (col < 0 || col > 16_383 || row < 0) return null;
  return { col, row };
}

export function excelSerialToIsoDate(
  serial: number,
  date1904: boolean
): string | null {
  if (!Number.isFinite(serial)) return null;
  const wholeDays = Math.floor(serial);
  if (date1904) {
    // 1904-01-01 is Unix day -24107
    const unixDay = wholeDays - 24_107;
    return formatIsoDate(unixDay);
  }
  // Excel 1900 epoch with Lotus 1-2-3 leap-year bug (serial 60 = bogus 1900-02-29)
  if (wholeDays < 1) return null;
  const adjusted = wholeDays > 60 ? wholeDays - 1 : wholeDays;
  // Serial 1 = 1900-01-01 = Unix day -25567
  const unixDay = adjusted - 25_568;
  return formatIsoDate(unixDay);
}

export function isBuiltInDateNumFmt(numFmtId: number): boolean {
  return (
    (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47)
  );
}

export function isCustomDateFormatCode(formatCode: string): boolean {
  const stripped = formatCode
    .replaceAll(/"[^"]*"/g, '')
    .replaceAll(/\[[^\]]*\]/g, '')
    .replaceAll(/\\./g, '');
  return /[dmy]/i.test(stripped) && !/^[#0.,?%+\-E\s]+$/i.test(stripped);
}

export function normalizeExcelFloatString(raw: string): string {
  const trimmed = raw.trim();
  if (
    /^-?\d+(?:\.\d+)?$/.test(trimmed) &&
    trimmed.replace('-', '').replace('.', '').length <= 15
  ) {
    return trimmed;
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return trimmed;
  const rounded = Number(n.toPrecision(15));
  return String(rounded);
}
