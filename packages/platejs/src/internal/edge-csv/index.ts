import { EdgeError } from '../engine-kit';

export type CsvFormulaLeadOptions = Readonly<{
  includePipe?: boolean;
  skipBidiAndZeroWidth?: boolean;
  skipUnicodeSpaces?: boolean;
  treatLeadingTabOrNewlineAsDangerous?: boolean;
}>;

/**
 * Pure ES2023+DOM OWASP CWE-1236 spreadsheet formula-lead detector shared
 * across database records, template CSV export, and workspace migrator.
 */
export function hasDangerousCsvFormulaLead(
  text: string,
  options: CsvFormulaLeadOptions = {}
): boolean {
  const {
    includePipe = false,
    skipBidiAndZeroWidth = false,
    skipUnicodeSpaces = false,
    treatLeadingTabOrNewlineAsDangerous = true,
  } = options;

  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (
      treatLeadingTabOrNewlineAsDangerous &&
      (code === 0x09 || code === 0x0a || code === 0x0d)
    ) {
      return true;
    }
    const isIgnorable =
      code <= 0x20 ||
      code === 0x00_a0 ||
      code === 0xfe_ff ||
      (skipUnicodeSpaces &&
        ((code >= 0x20_00 && code <= 0x20_0f) || code === 0x30_00)) ||
      (skipBidiAndZeroWidth &&
        ((code >= 0x20_0b && code <= 0x20_0f) ||
          (code >= 0x20_2a && code <= 0x20_2e)));
    if (isIgnorable) {
      idx += 1;
      continue;
    }
    const ch = text[idx];
    return (
      ch === '=' ||
      ch === '+' ||
      ch === '-' ||
      ch === '@' ||
      ch === '\uFF1D' ||
      ch === '\uFF0B' ||
      ch === '\uFF0D' ||
      ch === '\uFF20' ||
      (includePipe && (ch === '|' || ch === '\uFF5C'))
    );
  }
  return false;
}

/** RFC-4180 CSV cell quoting with optional extra delimiter triggers (`;` / `\t`). */
export function quoteCsvField(
  field: string,
  quoteSemicolonAndTab = false
): string {
  if (
    field.includes(',') ||
    field.includes('"') ||
    field.includes('\n') ||
    field.includes('\r') ||
    (quoteSemicolonAndTab && (field.includes(';') || field.includes('\t')))
  ) {
    return `"${field.replaceAll('"', '""')}"`;
  }
  return field;
}

export type CsvLimits = Readonly<{
  maxCellChars: number;
  maxCells: number;
  maxColumns: number;
  maxRows: number;
}>;
export type CsvDelimiter = ',' | ';' | '\t' | '|';
const DELIMITERS: readonly CsvDelimiter[] = [',', ';', '\t', '|'];
const SAMPLE_CHARS = 16_384;
const SAMPLE_ROWS = 20;

/**
 * Reads the records of RFC 4180 text one at a time, so a caller can stop early. `maxRows` does not count the header.
 * Throws an `EdgeError` at the first record that goes over a limit.
 */
export function* readCsvRecords(
  text: string,
  delimiter: CsvDelimiter,
  limits: CsvLimits
): Generator<string[], void> {
  const stop = new RegExp(`[${delimiter}\\r\\n]`, 'g');
  let [at, cells, rows] = [0, 0, 0];
  let row: string[] = [];
  while (at < text.length || row.length) {
    let field = '';
    if (text[at] === '"') {
      let isOpen = true;
      at += 1;
      while (isOpen) {
        const end = text.indexOf('"', at);
        if (end === -1) {
          throw new EdgeError(
            'invalid-csv',
            'Unterminated quoted field in CSV input.'
          );
        }
        field += text.slice(at, end);
        at = end + 1;
        isOpen = text[at] === '"';
        if (isOpen) {
          field += '"';
          at += 1;
        }
      }
    }
    stop.lastIndex = at;
    const end = stop.exec(text)?.index ?? text.length;
    field += text.slice(at, end);
    at = end + (text.startsWith('\r\n', end) ? 2 : 1);
    const isLast = text[end] !== delimiter;
    row.push(field);
    cells += 1;
    if (
      field.length > limits.maxCellChars ||
      row.length > limits.maxColumns ||
      cells > limits.maxCells
    ) {
      throw new EdgeError(
        !isLast && row.length >= limits.maxColumns
          ? 'column-limit-exceeded'
          : 'cell-limit-exceeded',
        'CSV exceeded column, cell, or cell-length limits.'
      );
    }
    if (!isLast) continue;
    const isBlankEnd = row.length === 1 && !field && at >= text.length;
    if (!isBlankEnd) {
      rows += 1;
      if (rows > limits.maxRows + 1) {
        throw new EdgeError(
          'row-limit-exceeded',
          `CSV row count exceeds maxRows (${limits.maxRows}).`
        );
      }
      yield row;
    }
    row = [];
  }
}

/** The delimiter that splits the first records into the most columns, and all of them alike. */
export function sniffCsvDelimiter(text: string): CsvDelimiter {
  const sample = text.slice(0, SAMPLE_CHARS);
  const limits = { maxCellChars: 32_767, maxCells: 4096, maxColumns: 128 };
  let [best, most]: [CsvDelimiter, number] = [',', 1];
  for (const delimiter of DELIMITERS) {
    const sizes: number[] = [];
    try {
      const records = readCsvRecords(sample, delimiter, {
        ...limits,
        maxRows: SAMPLE_CHARS,
      });
      for (const record of records) {
        if (record.length > 1 || record[0].trim()) sizes.push(record.length);
        if (sizes.length > SAMPLE_ROWS) break;
      }
    } catch (error) {
      if (!(error instanceof EdgeError)) throw error;
      // Only the end of a sample can cut through a field in quotes.
      if (sample.length === text.length) continue;
    }
    // The last record of a sample can be half of one.
    if (sample.length < text.length && sizes.length > 1) sizes.pop();
    const [size = 1] = sizes;
    if (size > most && sizes.every((each) => each === size)) {
      [best, most] = [delimiter, size];
    }
  }
  return best;
}

export type TextEncodingName =
  | 'utf-16be'
  | 'utf-16le'
  | 'utf-8'
  | 'windows-1252';
/** What Windows-1252 has in the place of the control characters from 0x80. */
const WINDOWS_1252 =
  '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';
/** Reads a text file by its byte order mark, then as UTF-8, and as Windows-1252 when it is no UTF-8. */
export function decodeTextBytes(
  bytes: Uint8Array
): Readonly<{ encoding: TextEncodingName; text: string }> {
  const mark = (bytes[0] << 8) | bytes[1];
  if (mark === 0xff_fe || mark === 0xfe_ff) {
    const isLittle = mark === 0xff_fe;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    let text = '';
    for (let at = 2; at + 1 < bytes.length; at += 2) {
      text += String.fromCharCode(view.getUint16(at, isLittle));
    }
    return { encoding: isLittle ? 'utf-16le' : 'utf-16be', text };
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return { encoding: 'utf-8', text: decoder.decode(bytes) };
  } catch {
    let text = '';
    for (const byte of bytes) {
      text += WINDOWS_1252[byte - 0x80] ?? String.fromCharCode(byte);
    }
    return { encoding: 'windows-1252', text };
  }
}
