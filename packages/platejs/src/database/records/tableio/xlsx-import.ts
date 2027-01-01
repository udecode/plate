import { XmlCursor, type XmlEvent } from '../../../internal/edge-xml';
import { SafeZipReader } from '../../../internal/edge-zip';
import { formatIsoDate } from '../records/dates';
import { columnIndexToExcelLetters } from './columns';
import { isSafeExcelFormula } from './excel-formulas';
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
  type TableIoLimits,
  type TableIoParseResult,
  type TableIoParsedTable,
  type TableStreamEvent,
} from './tables';

/** Structured payload carrying `limits`, `sheetIndex`, `sheetName` for the edge-safe engine. */
export type ParseXlsxOptions = Readonly<{
  limits?: TableIoLimits;
  sheetIndex?: number;
  sheetName?: string;
}>;

// OOXML `.xlsx` Parser (ECMA-376, safe ZIP + pull XML cursor)

const EXTERNAL_TARGET_RE = /^(?:[a-z][a-z0-9+.-]*:|\\\\)/i;
const MACRO_PART_RE = /vbaproject\.bin|^xl\/(?:macrosheets|dialogsheets)\//;
/** The days of Unix time at the day before 1900-01-01 and at 1904-01-01, where Excel starts to count. */
const EPOCH_1900 = -25_568;
const EPOCH_1904 = -24_107;
const MAX_EXCEL_COLUMNS = 16_384;

/** The path of a relationship target inside the archive, or null when it leaves the archive. */
function resolveTarget(baseDir: string, target: string): string | null {
  if (!target || /[\\\0]/.test(target)) return null;
  const path = target.startsWith('/') ? target : `${baseDir}/${target}`;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '..' && !parts.pop()) return null;
    if (part && part !== '.' && part !== '..') parts.push(part);
  }
  return parts.join('/') || null;
}

const isDateFormat = (code: string) => {
  const marks = code.replaceAll(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[dmy]/i.test(marks) && !/^[#0.,?%+\-E\s]+$/i.test(marks);
};
const isBuiltInDateFormat = (id: number) =>
  (id >= 14 && id <= 22) || (id >= 45 && id <= 47);

function dateOfSerial(serial: number, is1904: boolean): string | null {
  const days = Math.floor(serial);
  if (is1904) return formatIsoDate(days + EPOCH_1904);
  if (days < 1) return null;
  // Excel has a 1900-02-29, which is day 60.
  return formatIsoDate(days + EPOCH_1900 - (days > 60 ? 1 : 0));
}

function cellPosition(ref: string) {
  const [, letters, digits] = /^([A-Z]{1,3})(\d+)$/i.exec(ref.trim()) ?? [];
  if (!letters) return null;
  let column = 0;
  for (const letter of letters.toUpperCase()) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }
  const row = Number(digits);
  return row > 0 && column <= MAX_EXCEL_COLUMNS
    ? { column: column - 1, row: row - 1 }
    : null;
}

type OpenEvent = Extract<XmlEvent, { kind: 'open' }>;
/** The elements that start from here on, to the end of `parent`. The caller can read on inside each one. */
function* elementsOf(
  cursor: XmlCursor,
  parent?: string
): Generator<OpenEvent, void> {
  for (let event = cursor.next(); event; event = cursor.next()) {
    if (event.kind === 'open') yield event;
    else if (event.kind === 'close' && event.name === parent) return;
  }
}
/** The text from here to the end of `element`. */
function readText(cursor: XmlCursor, element: string): string {
  let text = '';
  for (let event = cursor.next(); event; event = cursor.next()) {
    if (event.kind === 'text') text += event.text;
    else if (event.kind === 'close' && event.name === element) break;
  }
  return text;
}
/** The text of all runs to the end of `element`, without the phonetic guides. */
function readRuns(cursor: XmlCursor, element: 'is' | 'si'): string {
  let text = '';
  for (const { name } of elementsOf(cursor, element)) {
    if (name === 'rPh') readText(cursor, name);
    else if (name === 't') text += readText(cursor, name);
  }
  return text;
}

/** Parses and validates xlsx source from `bytes`, `options` for the edge-safe engine. */
export async function parseXlsxSource(
  bytes: Uint8Array,
  options: ParseXlsxOptions = {}
): Promise<TableIoParseResult> {
  const limits = resolveTableIoLimits(options.limits);
  try {
    const reader = new SafeZipReader(bytes, limits);
    /** By path in lower case, because a relationship can spell it in another case. */
    const parts = new Map<string, Uint8Array>();
    for (const entry of reader.entries) {
      const path = entry.name.toLowerCase();
      if (MACRO_PART_RE.test(path)) {
        throw refuse(
          'macro-blocked',
          `Macro-enabled workbook part rejected: ${entry.name.slice(0, 64)}.`
        );
      }
      if (path.startsWith('xl/externallinks/')) {
        throw refuse(
          'external-relationship',
          'External workbook links are forbidden.'
        );
      }
      parts.set(path, await reader.read(entry));
    }
    const book = new Workbook(parts, limits);
    const sheets = book.sheets.filter(({ name }, index) =>
      options.sheetName === undefined
        ? index === (options.sheetIndex ?? index)
        : name === options.sheetName
    );
    if (!sheets.length) {
      throw refuse(
        'invalid-xlsx',
        'Requested worksheet was not found in workbook.'
      );
    }
    const tables = sheets.map((sheet) => book.readTable(sheet));
    return { ok: true, tables, warnings: tables.flatMap((t) => t.warnings) };
  } catch (error) {
    return failureOf(error);
  }
}

type Sheet = Readonly<{ id: string; name: string }>;
class Workbook {
  readonly sheets: readonly Sheet[];
  readonly #dateStyles = new Set<number>();
  readonly #is1904: boolean;
  readonly #limits: ResolvedTableIoLimits;
  readonly #parts: ReadonlyMap<string, Uint8Array>;
  readonly #strings: readonly string[];
  readonly #targets: ReadonlyMap<string, string>;

  constructor(
    parts: ReadonlyMap<string, Uint8Array>,
    limits: ResolvedTableIoLimits
  ) {
    this.#limits = limits;
    this.#parts = parts;
    // Nobody may point out of the archive, in the parts that this does not use either.
    for (const path of parts.keys()) {
      if (path.endsWith('.rels')) this.#relationships(path);
    }
    const path =
      [...this.#relationships('_rels/.rels').values()].find((target) =>
        /workbook\.xml$/i.test(target)
      ) ?? 'xl/workbook.xml';
    this.#targets = this.#relationships(
      path.replace(/[^/]+$/, (name) => `_rels/${name}.rels`)
    );
    const elements = [...elementsOf(this.#open(path))];
    this.#is1904 = elements.some(
      ({ attrs, name }) =>
        name === 'workbookPr' && /^(?:1|true)$/.test(attrs.date1904)
    );
    this.sheets = elements
      .filter(({ name }) => name === 'sheet')
      .map(({ attrs }, index) => ({
        id: attrs['r:id'] ?? attrs.id ?? '',
        name: attrs.name ?? `Sheet${index + 1}`,
      }));
    if (!this.sheets.length) {
      throw refuse('invalid-xlsx', 'Workbook contains no worksheets.');
    }
    checkLimit('sheet', this.sheets.length, limits, 'Workbook');
    this.#strings = this.#readStrings();
    this.#readStyles();
  }

  #open(path: string): XmlCursor {
    const part = this.#parts.get(path.toLowerCase());
    if (!part) {
      throw refuse('invalid-xlsx', `Missing required workbook part: ${path}.`);
    }
    let xml: string;
    try {
      xml = new TextDecoder('utf-8', { fatal: true }).decode(part);
    } catch {
      throw refuse('invalid-xlsx', `Invalid UTF-8 in workbook part: ${path}.`);
    }
    return new XmlCursor(xml, this.#limits);
  }
  /** A part that the workbook can do without. */
  #find(name: RegExp): XmlCursor | null {
    const path = [...this.#targets.values()].find((each) => name.test(each));
    return path && this.#parts.has(path.toLowerCase())
      ? this.#open(path)
      : null;
  }

  /** The path of each target, by the id of its relationship. */
  #relationships(path: string): ReadonlyMap<string, string> {
    const baseDir = path.replace(/\/?_rels\/[^/]+$/i, '');
    const targets = new Map<string, string>();
    for (const { attrs, name } of elementsOf(this.#open(path))) {
      if (name !== 'Relationship') continue;
      const target = (attrs.Target ?? '').trim();
      if (
        /^\s*external\s*$/i.test(attrs.TargetMode ?? '') ||
        EXTERNAL_TARGET_RE.test(target)
      ) {
        throw refuse(
          'external-relationship',
          `External relationship rejected in ${path}.`
        );
      }
      const resolved = resolveTarget(baseDir, target);
      if (!resolved) {
        throw refuse(
          'path-traversal',
          `Unsafe relationship target in ${path}.`
        );
      }
      if (attrs.Id) targets.set(attrs.Id.trim(), resolved);
    }
    return targets;
  }

  #readStrings(): readonly string[] {
    const cursor = this.#find(/sharedstrings\.xml$/i);
    const strings: string[] = [];
    if (!cursor) return strings;
    for (const { name } of elementsOf(cursor)) {
      if (name === 'si') strings.push(readRuns(cursor, name));
    }
    return strings;
  }

  #readStyles(): void {
    const cursor = this.#find(/styles\.xml$/i);
    if (!cursor) return;
    const dateFormats = new Set<number>();
    for (const { attrs, name } of elementsOf(cursor)) {
      if (name === 'numFmt' && isDateFormat(attrs.formatCode ?? '')) {
        dateFormats.add(Number.parseInt(attrs.numFmtId, 10));
      }
      if (name !== 'cellXfs') continue;
      let index = 0;
      for (const style of elementsOf(cursor, name)) {
        if (style.name !== 'xf') continue;
        const format = Number.parseInt(style.attrs.numFmtId ?? '0', 10);
        if (isBuiltInDateFormat(format) || dateFormats.has(format)) {
          this.#dateStyles.add(index);
        }
        index += 1;
      }
    }
  }

  readTable({ id, name }: Sheet): TableIoParsedTable {
    const path = this.#targets.get(id);
    if (!path) {
      throw refuse(
        'invalid-xlsx',
        `Worksheet relationship "${id}" missing for sheet "${name}".`
      );
    }
    const content = collectTable(this.#readSheet(this.#open(path), name));
    const formulaCount = content.detectedFormulas.length;
    const warnings: string[] = [];
    if (!content.headers.length) {
      warnings.push(`Worksheet "${name}" is empty.`);
    } else if (formulaCount) {
      warnings.push(
        `Worksheet "${name}" contains ${formulaCount} formula cell(s); cached values were imported without executing formulas.`
      );
    }
    return { ...content, format: 'xlsx', name, warnings };
  }

  *#readSheet(
    cursor: XmlCursor,
    sheetName: string
  ): Generator<TableStreamEvent, void> {
    const limits = this.#limits;
    const source = `Worksheet "${sheetName}"`;
    const grid = new Map<number, string[]>();
    let [cellCount, nextColumn, rowIndex, width] = [0, 0, -1, 0];
    for (const { attrs, name } of elementsOf(cursor)) {
      if (name === 'row') {
        const given = Number.parseInt(attrs.r ?? '', 10) - 1;
        rowIndex = given >= 0 ? given : rowIndex + 1;
        nextColumn = 0;
      }
      if (name !== 'c') continue;
      cellCount += 1;
      checkLimit('cell', cellCount, limits, source);
      const { column, row } = cellPosition(attrs.r ?? '') ?? {
        column: nextColumn,
        row: Math.max(0, rowIndex),
      };
      nextColumn = column + 1;
      checkLimit('column', nextColumn, limits, source);
      width = Math.max(width, nextColumn);

      let [formula, inline, value] = ['', '', ''];
      for (const child of elementsOf(cursor, 'c')) {
        if (child.name === 'f') formula = readText(cursor, 'f').trim();
        else if (child.name === 'is') inline = readRuns(cursor, 'is');
        else if (child.name === 'v') value = readText(cursor, 'v');
      }
      if (formula) {
        const cellRef =
          attrs.r || `${columnIndexToExcelLetters(column)}${row + 1}`;
        const dangerous = !isSafeExcelFormula(formula);
        yield {
          formula: { cellRef, dangerous, formula, sheetName },
          kind: 'formula',
        };
      }
      const text =
        attrs.t === 'inlineStr'
          ? inline
          : this.#textOf(value, attrs.t, Number.parseInt(attrs.s ?? '', 10));
      if (text.length > limits.maxCellChars) {
        throw refuse(
          'cell-limit-exceeded',
          `Cell value exceeds maxCellChars (${limits.maxCellChars}).`
        );
      }
      const cells = grid.get(row) ?? [];
      cells[column] = text;
      grid.set(row, cells);
      // The header row does not count.
      checkLimit('row', grid.size - 1, limits, source);
    }
    // A cell names its own row, so the rows can come in any order.
    const rows = [...grid].sort(([a], [b]) => a - b);
    for (const [index, [, cells]] of rows.entries()) {
      const isBlank = !cells.some((cell) => cell.trim());
      if (index && isBlank) continue;
      yield {
        cells: Array.from({ length: width }, (_, i) => cells[i]),
        kind: 'row',
      };
    }
  }

  /** What a cell shows, by the value that the file keeps for it. */
  #textOf(value: string, type: string | undefined, style: number): string {
    const raw = value.trim();
    switch (type) {
      case 'b': {
        return raw === '1' ? 'true' : 'false';
      }
      case 'd': {
        return parseStrictIsoDateString(raw) ?? raw;
      }
      case 'e':
      case 'str': {
        return value;
      }
      case 's': {
        return this.#strings[Number.parseInt(raw, 10)] ?? '';
      }
      default: {
        const serial = Number(raw);
        const isDate = this.#dateStyles.has(style) && Number.isFinite(serial);
        if (!raw) return '';
        return (
          (isDate && dateOfSerial(serial, this.#is1904)) ||
          normalizeExcelFloatString(raw)
        );
      }
    }
  }
}
