import {
  decodeTextBytes,
  readCsvRecords,
  sniffCsvDelimiter,
  type CsvDelimiter,
} from '../../../internal/edge-csv';
import { collectTable } from './inference';
import {
  failureOf,
  refuse,
  resolveTableIoLimits,
  type TableIoLimits,
  type TableIoParseResult,
  type TableStreamEvent,
} from './tables';

/** Structured payload carrying `delimiter`, `limits`, `tableName` for the edge-safe engine. */
export type ParseCsvOptions = Readonly<{
  delimiter?: ',' | ';' | '\t' | '|';
  limits?: TableIoLimits;
  tableName?: string;
}>;

function decodeCsv(input: string | Uint8Array, maxInputBytes: number) {
  const size =
    typeof input === 'string'
      ? new TextEncoder().encode(input).byteLength
      : input.byteLength;
  if (size > maxInputBytes) {
    throw refuse(
      'invalid-csv',
      `CSV input exceeds maxInputBytes (${maxInputBytes}).`
    );
  }
  return typeof input === 'string'
    ? { encoding: 'utf-8' as const, text: input.replace(/^\uFEFF/, '') }
    : decodeTextBytes(input);
}

/** Parses and validates csv source from `input`, `options` for the edge-safe engine. */
export function parseCsvSource(
  input: string | Uint8Array,
  options?: ParseCsvOptions
): TableIoParseResult {
  const limits = resolveTableIoLimits(options?.limits);
  try {
    const { encoding, text } = decodeCsv(input, limits.maxInputBytes);
    const delimiter: CsvDelimiter =
      options?.delimiter ?? sniffCsvDelimiter(text);
    const warnings: string[] = [];
    if (encoding === 'windows-1252') {
      warnings.push(
        'Input was not valid UTF-8 and was decoded using Windows-1252 fallback.'
      );
    }
    let [width, raggedCount] = [0, 0];
    const readRows = function* (): Generator<TableStreamEvent> {
      for (const cells of readCsvRecords(text, delimiter, limits)) {
        width ||= cells.length;
        const isBlank = cells.length === 1 && !cells[0].trim() && width > 1;
        if (isBlank) continue;
        if (cells.length !== width) raggedCount += 1;
        yield { cells, kind: 'row' };
      }
    };
    const content = collectTable(readRows(), {
      decimalComma: delimiter === ';',
    });
    if (!width) {
      throw refuse('invalid-csv', 'CSV input contains no header row.');
    }
    if (raggedCount) {
      warnings.push(
        `${raggedCount} row(s) had a different column count than the header row.`
      );
    }
    const name = options?.tableName?.trim() || 'Imported CSV';
    return {
      ok: true,
      tables: [
        { ...content, delimiter, encoding, format: 'csv', name, warnings },
      ],
      warnings,
    };
  } catch (error) {
    return failureOf(error);
  }
}
