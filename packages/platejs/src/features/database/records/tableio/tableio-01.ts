import type {
  BasesQuerySpec,
  DecimalValue,
  FormulaScalar,
} from '../records/records-01';
import type { RelationalScalarColumnDef } from '../records/records-08';
import type {
  RelationalTableInput,
  RelationalWorkspaceInput,
} from '../records/records-09';

/** Allowed table io format values ('airtable-json' | 'airtable-zip' | 'csv' | 'xlsx') in the edge-safe engine. */
export type TableIoFormat = 'airtable-json' | 'airtable-zip' | 'csv' | 'xlsx';

/** Structured payload carrying `maxCellChars`, `maxCells`, `maxColumns`, `maxCompressionRatio`, `maxEntries`, and more for the edge-safe engine. */
export type TableIoLimits = Readonly<{
  maxCellChars?: number;
  maxCells?: number;
  maxColumns?: number;
  maxCompressionRatio?: number;
  maxEntries?: number;
  maxEntryBytes?: number;
  maxExpandedBytes?: number;
  maxExportBytes?: number;
  maxInputBytes?: number;
  maxRows?: number;
  maxSheets?: number;
  maxWorkCount?: number;
  maxXmlDepth?: number;
  maxXmlNodes?: number;
  minRatioCheckBytes?: number;
}>;

/** Structured payload carrying `maxCellChars`, `maxCells`, `maxColumns`, `maxCompressionRatio`, `maxEntries`, and more for the edge-safe engine. */
export type ResolvedTableIoLimits = Readonly<{
  maxCellChars: number;
  maxCells: number;
  maxColumns: number;
  maxCompressionRatio: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxExpandedBytes: number;
  maxExportBytes: number;
  maxInputBytes: number;
  maxRows: number;
  maxSheets: number;
  maxWorkCount: number;
  maxXmlDepth: number;
  maxXmlNodes: number;
  minRatioCheckBytes: number;
}>;

/** Default tableio limits used when callers omit an override in the edge-safe engine. */
export const DEFAULT_TABLEIO_LIMITS: ResolvedTableIoLimits = {
  maxCellChars: 32_767,
  maxCells: 40_000,
  maxColumns: 100,
  maxCompressionRatio: 100,
  maxEntries: 128,
  maxEntryBytes: 5 * 1024 * 1024,
  maxExpandedBytes: 16 * 1024 * 1024,
  maxExportBytes: 8 * 1024 * 1024,
  maxInputBytes: 5 * 1024 * 1024,
  maxRows: 2000,
  maxSheets: 32,
  maxWorkCount: 200_000,
  maxXmlDepth: 64,
  maxXmlNodes: 200_000,
  minRatioCheckBytes: 65_536,
};

/** Allowed table io error code values ('tableio-budget-exceeded' | 'tableio-cell-limit-exceeded' | 'tableio-column-limit-exceeded' | 'tableio-export-too-large' | 'tableio-external-relationship' (22 variants)) in the edge-safe engine. */
export type TableIoErrorCode =
  | 'tableio-budget-exceeded'
  | 'tableio-cell-limit-exceeded'
  | 'tableio-column-limit-exceeded'
  | 'tableio-export-too-large'
  | 'tableio-external-relationship'
  | 'tableio-invalid-airtable'
  | 'tableio-invalid-csv'
  | 'tableio-invalid-merge'
  | 'tableio-invalid-workspace'
  | 'tableio-invalid-xlsx'
  | 'tableio-invalid-xml'
  | 'tableio-invalid-zip'
  | 'tableio-macro-blocked'
  | 'tableio-merge-blocked'
  | 'tableio-nested-archive'
  | 'tableio-path-traversal'
  | 'tableio-row-limit-exceeded'
  | 'tableio-sheet-limit-exceeded'
  | 'tableio-stale-base'
  | 'tableio-xml-xxe-blocked'
  | 'tableio-zip-bomb'
  | 'tableio-zip-encrypted';

/** Allowed table io column format hint values ('currency' | 'date' | 'email' | 'integer' | 'percent' (8 variants)) in the edge-safe engine. */
export type TableIoColumnFormatHint =
  | 'currency'
  | 'date'
  | 'email'
  | 'integer'
  | 'percent'
  | 'plain'
  | 'select'
  | 'url';

/** Structured payload carrying `confidence`, `currencySymbol`, `distinctCount`, `formatHint`, `header`, and more for the edge-safe engine. */
export type TableIoInferredColumn = Readonly<{
  confidence: number;
  currencySymbol?: '$' | '€' | '£';
  distinctCount: number;
  formatHint: TableIoColumnFormatHint;
  header: string;
  id: string;
  kind: RelationalScalarColumnDef['kind'];
  linkedTableId?: string;
  nonEmptyCount: number;
  readOnly?: boolean;
  sampleValues: readonly string[];
  selectOptions?: readonly string[];
}>;

/** Structured payload carrying `cellRef`, `dangerous`, `formula`, `sheetName` for the edge-safe engine. */
export type TableIoDetectedFormula = Readonly<{
  cellRef: string;
  dangerous: boolean;
  formula: string;
  sheetName: string;
}>;

/** Structured payload carrying `delimiter`, `detectedFormulas`, `encoding`, `format`, `headers`, and more for the edge-safe engine. */
export type TableIoParsedTable = Readonly<{
  delimiter?: string;
  detectedFormulas: readonly TableIoDetectedFormula[];
  encoding?: 'utf-8' | 'utf-16be' | 'utf-16le' | 'windows-1252';
  format: TableIoFormat;
  headers: readonly string[];
  inferredColumns: readonly TableIoInferredColumn[];
  name: string;
  rawCells?: ReadonlyArray<
    Readonly<Record<string, DecimalValue | FormulaScalar | readonly string[]>>
  >;
  recordIds?: ReadonlyArray<string | undefined>;
  rowMissingHeaders?: ReadonlyArray<ReadonlySet<string>>;
  rows: ReadonlyArray<Readonly<Record<string, string>>>;
  warnings: readonly string[];
}>;

/** Discriminated union of 2 table io parse result shapes in the edge-safe engine. */
export type TableIoParseResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      ok: true;
      tables: readonly TableIoParsedTable[];
      warnings: readonly string[];
    }>;

/** Structured payload carrying `formatHint`, `skip`, `sourceHeader`, `targetColumnId`, `targetKind`, and more for the edge-safe engine. */
export type TableIoColumnMapping = Readonly<{
  formatHint?: TableIoColumnFormatHint;
  skip?: boolean;
  sourceHeader: string;
  targetColumnId: string;
  targetKind: RelationalScalarColumnDef['kind'];
  targetLabel?: string;
}>;

/** Allowed table merge mode values ('append' | 'replace' | 'upsert') in the edge-safe engine. */
export type TableMergeMode = 'append' | 'replace' | 'upsert';

/** Allowed table merge empty cell policy values ('clear' | 'skip') in the edge-safe engine. */
export type TableMergeEmptyCellPolicy = 'clear' | 'skip';

/** Allowed table merge duplicate key policy values ('conflict' | 'first-wins' | 'last-wins') in the edge-safe engine. */
export type TableMergeDuplicateKeyPolicy =
  | 'conflict'
  | 'first-wins'
  | 'last-wins';

/** Structured payload carrying `coercionMode`, `columnMappings`, `createMissingColumns`, `duplicateSourceKeyPolicy`, `emptyCellPolicy`, and more for the edge-safe engine. */
export type TableMergePlanOptions = Readonly<{
  coercionMode?: 'coerce' | 'strict';
  columnMappings?: readonly TableIoColumnMapping[];
  createMissingColumns?: boolean;
  duplicateSourceKeyPolicy?: TableMergeDuplicateKeyPolicy;
  emptyCellPolicy?: TableMergeEmptyCellPolicy;
  generateRowId?: (sourceRowIndex: number) => string;
  idPrefix?: string;
  limits?: TableIoLimits;
  mode: TableMergeMode;
  primaryKeyColumnId?: string;
  primaryKeyMatch?: 'case-insensitive-trimmed' | 'exact';
  workspace?: RelationalWorkspaceInput;
}>;

/** Structured payload carrying `after`, `before`, `columnId` for the edge-safe engine. */
export type TableMergeCellChange = Readonly<{
  after: DecimalValue | FormulaScalar | readonly string[];
  before: DecimalValue | FormulaScalar | readonly string[] | undefined;
  columnId: string;
}>;

/** Allowed table merge row action values ('conflict' | 'create' | 'delete' | 'error' | 'skip' | 'update') in the edge-safe engine. */
export type TableMergeRowAction =
  | 'conflict'
  | 'create'
  | 'delete'
  | 'error'
  | 'skip'
  | 'update';

/** Structured payload carrying `action`, `changes`, `primaryKeyValue`, `reason`, `sourceRowIndex`, and more for the edge-safe engine. */
export type TableMergeRowDiff = Readonly<{
  action: TableMergeRowAction;
  changes: readonly TableMergeCellChange[];
  primaryKeyValue?: string;
  reason?: string;
  sourceRowIndex: number;
  targetRowId: string;
}>;

/** Structured payload carrying `conflicts`, `creates`, `deletes`, `errors`, `skips`, and more for the edge-safe engine. */
export type TableMergeDiffSummary = Readonly<{
  conflicts: number;
  creates: number;
  deletes: number;
  errors: number;
  skips: number;
  totalSourceRows: number;
  unchanged: number;
  updates: number;
}>;

/** Structured payload carrying `blockedReason`, `entries`, `mappings`, `mode`, `newColumns`, and more for the edge-safe engine. */
export type TableMergeDiffPlan = Readonly<{
  blockedReason?: string;
  entries: readonly TableMergeRowDiff[];
  mappings: readonly TableIoColumnMapping[];
  mode: TableMergeMode;
  newColumns: readonly RelationalScalarColumnDef[];
  primaryKeyColumnId?: string;
  summary: TableMergeDiffSummary;
  warnings: readonly string[];
}>;

/** Structured payload carrying `baseSha256`, `planSha256` for the edge-safe engine. */
export type TableMergePlanDigests = Readonly<{
  baseSha256: string;
  planSha256: string;
}>;

/** Structured payload carrying `allowBlocked`, `expectedBaseSha256`, `observedBaseSha256` for the edge-safe engine. */
export type ApplyTableMergeOptions = Readonly<{
  allowBlocked?: boolean;
  expectedBaseSha256?: string;
  observedBaseSha256?: string;
}>;

/** Discriminated union of 2 table merge apply result shapes in the edge-safe engine. */
export type TableMergeApplyResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      appliedLinks: Readonly<
        Record<string, Readonly<Record<string, readonly string[]>>>
      >;
      ok: true;
      table: RelationalTableInput;
    }>;

/** Structured payload carrying `data`, `name` for the edge-safe engine. */
export type ZipArchiveEntryInput = Readonly<{
  data: Uint8Array | string;
  name: string;
}>;

/** Structured payload carrying `compressedSize`, `compressionMethod`, `crc32`, `data`, `name`, and more for the edge-safe engine. */
export type SafeZipEntry = Readonly<{
  compressedSize: number;
  compressionMethod: 0 | 8;
  crc32: number;
  data: Uint8Array;
  name: string;
  uncompressedSize: number;
}>;

/** Discriminated union of 2 safe zip read result shapes in the edge-safe engine. */
export type SafeZipReadResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      entries: readonly SafeZipEntry[];
      ok: true;
      totalCompressedBytes: number;
      totalExpandedBytes: number;
    }>;

/** Structured payload carrying `onCloseTag`, `onOpenTag`, `onText` for the edge-safe engine. */
export type SafeXmlHandlers = Readonly<{
  onCloseTag?: (localName: string) => void;
  onOpenTag?: (
    localName: string,
    attrs: Readonly<Record<string, string>>,
    selfClosing: boolean
  ) => void;
  onText?: (text: string) => void;
}>;

/** Discriminated union of 2 safe xml scan result shapes in the edge-safe engine. */
export type SafeXmlScanResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      nodeCount: number;
      ok: true;
    }>;

/** Structured payload carrying `delimiter`, `limits`, `tableName` for the edge-safe engine. */
export type ParseCsvOptions = Readonly<{
  delimiter?: ',' | ';' | '\t' | '|';
  limits?: TableIoLimits;
  tableName?: string;
}>;

/** Structured payload carrying `limits`, `sheetIndex`, `sheetName` for the edge-safe engine. */
export type ParseXlsxOptions = Readonly<{
  limits?: TableIoLimits;
  sheetIndex?: number;
  sheetName?: string;
}>;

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

/** Structured payload carrying `decimalComma`, `existingIds` for the edge-safe engine. */
export type InferTableColumnsOptions = Readonly<{
  decimalComma?: boolean;
  existingIds?: ReadonlySet<string>;
}>;

/** Allowed styled xlsx column format values ('currency' | 'date' | 'integer' | 'number' | 'percent' | 'text') in the edge-safe engine. */
export type StyledXlsxColumnFormat =
  | 'currency'
  | 'date'
  | 'integer'
  | 'number'
  | 'percent'
  | 'text';

/** Structured payload carrying `autoFilter`, `columnFormats`, `formulaMode`, `freezeHeader`, `includeTotalsRow`, and more for the edge-safe engine. */
export type StyledXlsxExportOptions = Readonly<{
  autoFilter?: boolean;
  columnFormats?: Readonly<
    Record<string, Readonly<Record<string, StyledXlsxColumnFormat>>>
  >;
  formulaMode?: 'compiled-formulas' | 'values-only';
  freezeHeader?: boolean;
  includeTotalsRow?: boolean;
  limits?: TableIoLimits;
  maxExportBytes?: number;
  sanitizeStrings?: boolean;
  sheetFilters?: Readonly<Record<string, BasesQuerySpec>>;
  stringNeutralizationMode?: 'apostrophe' | 'quote-prefix';
  stylePreset?: 'clean' | 'executive';
  summarySheet?: Readonly<{
    notes?: readonly string[];
    title: string;
  }>;
  tableIds?: readonly string[];
  useSharedStrings?: boolean;
}>;

/** Structured payload carrying `columnCount`, `compiledFormulaCount`, `neutralizedCellCount`, `rowCount`, `sheetName`, and more for the edge-safe engine. */
export type StyledXlsxSheetStats = Readonly<{
  columnCount: number;
  compiledFormulaCount: number;
  neutralizedCellCount: number;
  rowCount: number;
  sheetName: string;
  tableId: string;
}>;

/** Discriminated union of 2 styled xlsx export result shapes in the edge-safe engine. */
export type StyledXlsxExportResult =
  | Readonly<{
      code: TableIoErrorCode;
      message: string;
      ok: false;
    }>
  | Readonly<{
      bytes: Uint8Array;
      ok: true;
      partNames: readonly string[];
      sheets: readonly StyledXlsxSheetStats[];
      warnings: readonly string[];
    }>;

export const BLOCKED_OBJECT_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const RESERVED_RELATIONAL_COLUMN_IDS = new Set([
  'false',
  'file',
  'formula',
  'note',
  'null',
  'this',
  'true',
  'values',
]);

export const CELL_REF_RE = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,4})$/;

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const NESTED_ARCHIVE_EXT_RE =
  /\.(?:docx|jar|od[fgpst]|pptx|xlam|xlsb|xlsm|xlsx|zip)$/i;

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

export const SAFE_EXCEL_FUNCTIONS = new Set([
  'ABS',
  'AND',
  'AVERAGE',
  'CEILING',
  'CONCAT',
  'COUNT',
  'COUNTA',
  'COUNTIF',
  'DAY',
  'DAYS',
  'FLOOR',
  'IF',
  'IFERROR',
  'IFNA',
  'LEFT',
  'LEN',
  'LOWER',
  'MAX',
  'MEDIAN',
  'MID',
  'MIN',
  'MONTH',
  'NOT',
  'OR',
  'PMT',
  'POWER',
  'RIGHT',
  'ROUND',
  'ROUNDDOWN',
  'ROUNDUP',
  'SQRT',
  'SUM',
  'SUMIF',
  'TRIM',
  'UPPER',
  'YEAR',
]);

const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0';

const WINDOWS_1252_80_9F =
  '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xed_b8_83_20 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export const UTF8_ENCODER = new TextEncoder();

export function nullProto<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** Runs resolve table io limits from `limits` within the edge-safe engine. */
export function resolveTableIoLimits(
  limits?: TableIoLimits
): ResolvedTableIoLimits {
  const clampInt = (
    val: number | undefined,
    fallback: number,
    min = 1
  ): number =>
    typeof val === 'number' && Number.isFinite(val) && val >= min
      ? Math.floor(val)
      : fallback;

  return {
    maxCellChars: clampInt(
      limits?.maxCellChars,
      DEFAULT_TABLEIO_LIMITS.maxCellChars
    ),
    maxCells: clampInt(limits?.maxCells, DEFAULT_TABLEIO_LIMITS.maxCells),
    maxColumns: clampInt(limits?.maxColumns, DEFAULT_TABLEIO_LIMITS.maxColumns),
    maxCompressionRatio: clampInt(
      limits?.maxCompressionRatio,
      DEFAULT_TABLEIO_LIMITS.maxCompressionRatio
    ),
    maxEntries: clampInt(limits?.maxEntries, DEFAULT_TABLEIO_LIMITS.maxEntries),
    maxEntryBytes: clampInt(
      limits?.maxEntryBytes,
      DEFAULT_TABLEIO_LIMITS.maxEntryBytes
    ),
    maxExpandedBytes: clampInt(
      limits?.maxExpandedBytes,
      DEFAULT_TABLEIO_LIMITS.maxExpandedBytes
    ),
    maxExportBytes: clampInt(
      limits?.maxExportBytes,
      DEFAULT_TABLEIO_LIMITS.maxExportBytes
    ),
    maxInputBytes: clampInt(
      limits?.maxInputBytes,
      DEFAULT_TABLEIO_LIMITS.maxInputBytes
    ),
    maxRows: clampInt(limits?.maxRows, DEFAULT_TABLEIO_LIMITS.maxRows),
    maxSheets: clampInt(limits?.maxSheets, DEFAULT_TABLEIO_LIMITS.maxSheets),
    maxWorkCount: clampInt(
      limits?.maxWorkCount,
      DEFAULT_TABLEIO_LIMITS.maxWorkCount
    ),
    maxXmlDepth: clampInt(
      limits?.maxXmlDepth,
      DEFAULT_TABLEIO_LIMITS.maxXmlDepth
    ),
    maxXmlNodes: clampInt(
      limits?.maxXmlNodes,
      DEFAULT_TABLEIO_LIMITS.maxXmlNodes
    ),
    minRatioCheckBytes: clampInt(
      limits?.minRatioCheckBytes,
      DEFAULT_TABLEIO_LIMITS.minRatioCheckBytes,
      0
    ),
  };
}

export function crc32(bytes: Uint8Array): number {
  let c = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    c = (CRC32_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xff_ff_ff_ff) >>> 0;
}

export function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  }
  return out;
}

function decodeWindows1252(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    if (b >= 0x80 && b <= 0x9f) {
      out += WINDOWS_1252_80_9F[b - 0x80];
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

export function decodeTextWithFallback(bytes: Uint8Array): {
  encoding: 'utf-8' | 'utf-16be' | 'utf-16le' | 'windows-1252';
  text: string;
  warning?: string;
} {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const body = bytes.subarray(2);
    const len = body.length - (body.length % 2);
    let out = '';
    for (let i = 0; i < len; i += 2) {
      out += String.fromCharCode(body[i] | (body[i + 1] << 8));
    }
    return { encoding: 'utf-16le', text: out };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = bytes.subarray(2);
    const len = body.length - (body.length % 2);
    let out = '';
    for (let i = 0; i < len; i += 2) {
      out += String.fromCharCode((body[i] << 8) | body[i + 1]);
    }
    return { encoding: 'utf-16be', text: out };
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(bytes);
    return {
      encoding: 'utf-8',
      text: text.startsWith('\uFEFF') ? text.slice(1) : text,
    };
  } catch {
    return {
      encoding: 'windows-1252',
      text: decodeWindows1252(bytes),
      warning:
        'Input was not valid UTF-8 and was decoded using Windows-1252 fallback.',
    };
  }
}

/** Returns whether the given input satisfies the valid table io column id check in the edge-safe engine. */
export function isValidTableIoColumnId(id: string): boolean {
  if (
    !id ||
    id.length > 64 ||
    id.includes('.') ||
    BLOCKED_OBJECT_KEYS.has(id) ||
    RESERVED_RELATIONAL_COLUMN_IDS.has(id.toLowerCase()) ||
    CELL_REF_RE.test(id) ||
    !IDENTIFIER_RE.test(id)
  ) {
    return false;
  }
  return true;
}

/** Runs make valid table io column id from `header`, `usedIds`, `fallbackIndex` within the edge-safe engine. */
export function makeValidTableIoColumnId(
  header: string,
  usedIds: Set<string>,
  fallbackIndex: number
): string {
  let slug = header
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  if (!slug || !/^[a-z_]/.test(slug)) {
    slug = `col_${slug || String(fallbackIndex + 1)}`;
  }
  if (!isValidTableIoColumnId(slug)) {
    slug = `col_${slug}`;
  }
  if (slug.length > 56) {
    slug = slug.slice(0, 56);
  }
  if (!isValidTableIoColumnId(slug)) {
    slug = `col_${String(fallbackIndex + 1)}`;
  }
  let candidate = slug;
  let suffix = 2;
  while (
    usedIds.has(candidate.toLowerCase()) ||
    !isValidTableIoColumnId(candidate)
  ) {
    candidate = `${slug}_${String(suffix)}`;
    suffix += 1;
  }
  usedIds.add(candidate.toLowerCase());
  return candidate;
}

export function makeOpaqueRowId(
  prefix: string,
  index: number,
  usedRowIds: Set<string>
): string {
  const safePrefix =
    prefix
      .replaceAll(/[^A-Za-z0-9_-]+/g, '_')
      .replaceAll(/^_+|_+$/g, '')
      .slice(0, 24) || 'row';
  let seq = index + 1;
  let candidate = `${safePrefix}_${String(seq)}`;
  while (usedRowIds.has(candidate) || BLOCKED_OBJECT_KEYS.has(candidate)) {
    seq += 1;
    candidate = `${safePrefix}_${String(seq)}`;
  }
  usedRowIds.add(candidate);
  return candidate;
}

export function assertSafeZipEntryName(
  name: string,
  seenLower: Set<string>
): { code: TableIoErrorCode; message: string } | null {
  if (!name || name.length > 512) {
    return { code: 'tableio-invalid-zip', message: 'Invalid ZIP entry name.' };
  }
  if (
    name.includes('\0') ||
    name.includes('\\') ||
    name.startsWith('/') ||
    WINDOWS_DRIVE_RE.test(name)
  ) {
    return {
      code: 'tableio-path-traversal',
      message: `Unsafe ZIP entry path: ${name.slice(0, 64)}`,
    };
  }
  for (let i = 0; i < name.length; i++) {
    const cc = name.charCodeAt(i);
    if (cc < 0x20 || cc === 0x7f) {
      return {
        code: 'tableio-path-traversal',
        message: 'ZIP entry name contains control characters.',
      };
    }
  }
  const segments = name.split('/');
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      return {
        code: 'tableio-path-traversal',
        message: `Path traversal segment rejected in ZIP entry: ${name.slice(0, 64)}`,
      };
    }
  }
  if (NESTED_ARCHIVE_EXT_RE.test(name)) {
    return {
      code: 'tableio-nested-archive',
      message: `Nested archive entry rejected: ${name.slice(0, 64)}`,
    };
  }
  const lower = name.toLowerCase();
  if (seenLower.has(lower)) {
    return {
      code: 'tableio-invalid-zip',
      message: `Duplicate ZIP entry rejected: ${name.slice(0, 64)}`,
    };
  }
  seenLower.add(lower);
  return null;
}
