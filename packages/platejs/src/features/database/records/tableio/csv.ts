import { UTF8_ENCODER, decodeTextWithFallback, nullProto } from './encoding';
import { inferTableColumns } from './inference';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoErrorCode,
  type TableIoLimits,
  type TableIoParseResult,
  type TableIoParsedTable,
} from './tables';

/** Structured payload carrying `delimiter`, `limits`, `tableName` for the edge-safe engine. */
export type ParseCsvOptions = Readonly<{
  delimiter?: ',' | ';' | '\t' | '|';
  limits?: TableIoLimits;
  tableName?: string;
}>;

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
        return tableIoFailure(
          'tableio-cell-limit-exceeded',
          'CSV exceeded cell or column limits.'
        );
      }
      // Skip completely trailing empty line.
      if (!(row.length === 1 && row[0] === '' && i >= text.length - 1)) {
        records.push(row);
        if (records.length > maxRows + 1) {
          return tableIoFailure(
            'tableio-row-limit-exceeded',
            `CSV row count exceeds maxRows (${String(maxRows)}).`
          );
        }
      }
      row = [];
      continue;
    }
    field += ch;
  }

  if (inQuotes) {
    return tableIoFailure(
      'tableio-invalid-csv',
      'Unterminated quoted field in CSV input.'
    );
  }

  if (field.length > 0 || row.length > 0) {
    if (!pushField()) {
      return tableIoFailure(
        'tableio-cell-limit-exceeded',
        'CSV exceeded cell or column limits.'
      );
    }
    records.push(row);
    if (records.length > maxRows + 1) {
      return tableIoFailure(
        'tableio-row-limit-exceeded',
        `CSV row count exceeds maxRows (${String(maxRows)}).`
      );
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
      return tableIoFailure(
        'tableio-invalid-csv',
        `CSV input exceeds maxInputBytes (${String(limits.maxInputBytes)}).`
      );
    }
    text = input.startsWith('\uFEFF') ? input.slice(1) : input;
  } else {
    if (input.byteLength > limits.maxInputBytes) {
      return tableIoFailure(
        'tableio-invalid-csv',
        `CSV input exceeds maxInputBytes (${String(limits.maxInputBytes)}).`
      );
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
    return tableIoFailure(
      'tableio-invalid-csv',
      'CSV input contains no header row.'
    );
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
