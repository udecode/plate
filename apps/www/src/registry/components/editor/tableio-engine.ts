import type {
  BasesQuerySpec,
  DecimalValue,
  FormulaAstNode,
  FormulaLimits,
  FormulaScalar,
  RecordFieldValue,
  RelationalColumnDef,
  RelationalEvaluatedRow,
  RelationalEvaluation,
  RelationalRow,
  RelationalScalarColumnDef,
  RelationalTableEvaluation,
  RelationalTableInput,
  RelationalTableSchema,
  RelationalWorkspaceInput,
} from './records-engine';
import {
  evaluateBasesQuery,
  evaluateRelationalWorkspace,
  formatFormulaScalar,
  formatIsoDate,
  formatScaledDecimal,
  isDecimalValue,
  isFormulaError,
  isValidRelationalWorkspaceInput,
  parseDecimalToScaled,
  parseFormula,
  parseIsoDate,
  scalarToScaled,
} from './records-engine';

export type TableIoFormat = 'airtable-json' | 'airtable-zip' | 'csv' | 'xlsx';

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

export type TableIoColumnFormatHint =
  | 'currency'
  | 'date'
  | 'email'
  | 'integer'
  | 'percent'
  | 'plain'
  | 'select'
  | 'url';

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

export type TableIoDetectedFormula = Readonly<{
  cellRef: string;
  dangerous: boolean;
  formula: string;
  sheetName: string;
}>;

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

export type TableIoColumnMapping = Readonly<{
  formatHint?: TableIoColumnFormatHint;
  skip?: boolean;
  sourceHeader: string;
  targetColumnId: string;
  targetKind: RelationalScalarColumnDef['kind'];
  targetLabel?: string;
}>;

export type TableMergeMode = 'append' | 'replace' | 'upsert';
export type TableMergeEmptyCellPolicy = 'clear' | 'skip';
export type TableMergeDuplicateKeyPolicy =
  | 'conflict'
  | 'first-wins'
  | 'last-wins';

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

export type TableMergeCellChange = Readonly<{
  after: DecimalValue | FormulaScalar | readonly string[];
  before: DecimalValue | FormulaScalar | readonly string[] | undefined;
  columnId: string;
}>;

export type TableMergeRowAction =
  | 'conflict'
  | 'create'
  | 'delete'
  | 'error'
  | 'skip'
  | 'update';

export type TableMergeRowDiff = Readonly<{
  action: TableMergeRowAction;
  changes: readonly TableMergeCellChange[];
  primaryKeyValue?: string;
  reason?: string;
  sourceRowIndex: number;
  targetRowId: string;
}>;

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

export type TableMergePlanDigests = Readonly<{
  baseSha256: string;
  planSha256: string;
}>;

export type ApplyTableMergeOptions = Readonly<{
  allowBlocked?: boolean;
  expectedBaseSha256?: string;
  observedBaseSha256?: string;
}>;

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

export type ZipArchiveEntryInput = Readonly<{
  data: Uint8Array | string;
  name: string;
}>;

export type SafeZipEntry = Readonly<{
  compressedSize: number;
  compressionMethod: 0 | 8;
  crc32: number;
  data: Uint8Array;
  name: string;
  uncompressedSize: number;
}>;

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

export type SafeXmlHandlers = Readonly<{
  onCloseTag?: (localName: string) => void;
  onOpenTag?: (
    localName: string,
    attrs: Readonly<Record<string, string>>,
    selfClosing: boolean
  ) => void;
  onText?: (text: string) => void;
}>;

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

export type ParseCsvOptions = Readonly<{
  delimiter?: ',' | ';' | '\t' | '|';
  limits?: TableIoLimits;
  tableName?: string;
}>;

export type ParseXlsxOptions = Readonly<{
  limits?: TableIoLimits;
  sheetIndex?: number;
  sheetName?: string;
}>;

export type AirtableFieldSpecLike = Readonly<{
  id?: string;
  name: string;
  options?: Readonly<Record<string, unknown>>;
  type?: string;
}>;

export type AirtableRecordLike = Readonly<{
  createdTime?: string;
  fields?: Readonly<Record<string, unknown>>;
  id?: string;
}>;

export type AirtableTableExportLike = Readonly<{
  fields?: readonly AirtableFieldSpecLike[];
  id?: string;
  name?: string;
  primaryFieldId?: string;
  records?: readonly AirtableRecordLike[];
}>;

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

export type ParseAirtableOptions = Readonly<{
  limits?: TableIoLimits;
  tableName?: string;
}>;

export type InferTableColumnsOptions = Readonly<{
  decimalComma?: boolean;
  existingIds?: ReadonlySet<string>;
}>;

export type StyledXlsxColumnFormat =
  | 'currency'
  | 'date'
  | 'integer'
  | 'number'
  | 'percent'
  | 'text';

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

export type StyledXlsxSheetStats = Readonly<{
  columnCount: number;
  compiledFormulaCount: number;
  neutralizedCellCount: number;
  rowCount: number;
  sheetName: string;
  tableId: string;
}>;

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

const BLOCKED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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

const CELL_REF_RE = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,4})$/;
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const NESTED_ARCHIVE_EXT_RE =
  /\.(?:docx|jar|od[fgpst]|pptx|xlam|xlsb|xlsm|xlsx|zip)$/i;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

const SAFE_EXCEL_FUNCTIONS = new Set([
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

const UTF8_ENCODER = new TextEncoder();

function nullProto<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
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

function crc32(bytes: Uint8Array): number {
  let c = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    c = (CRC32_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xff_ff_ff_ff) >>> 0;
}

function decodeCp437(bytes: Uint8Array): string {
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

function decodeTextWithFallback(bytes: Uint8Array): {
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

function makeOpaqueRowId(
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

function assertSafeZipEntryName(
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

async function inflateDeflateRawBounded(
  compressed: Uint8Array,
  limits: ResolvedTableIoLimits,
  totalExpandedBefore: number,
  totalCompressedSoFar: number
): Promise<
  | Readonly<{ code: TableIoErrorCode; message: string; ok: false }>
  | Readonly<{ data: Uint8Array; ok: true }>
> {
  if (typeof DecompressionStream !== 'function') {
    return {
      code: 'tableio-invalid-zip',
      message: 'Web DecompressionStream is unavailable in this runtime.',
      ok: false,
    };
  }

  const SLICE_SIZE = 4096;
  let offset = 0;
  const sourceStream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= compressed.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + SLICE_SIZE, compressed.byteLength);
      const chunk = new Uint8Array(end - offset);
      chunk.set(compressed.subarray(offset, end));
      offset = end;
      controller.enqueue(chunk);
    },
  });

  const ds = new DecompressionStream('deflate-raw');
  const piped = sourceStream.pipeThrough(
    ds as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
  );
  const reader = piped.getReader();

  const chunks: Uint8Array[] = [];
  let entryBytes = 0;
  const compressedDenom = Math.max(1, compressed.byteLength);
  const totalCompressedDenom = Math.max(1, totalCompressedSoFar);

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      entryBytes += value.byteLength;
      const totalExpanded = totalExpandedBefore + entryBytes;

      if (entryBytes > limits.maxEntryBytes) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `ZIP entry expanded beyond maxEntryBytes (${String(limits.maxEntryBytes)}).`,
          ok: false,
        };
      }
      if (totalExpanded > limits.maxExpandedBytes) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `ZIP archive expanded beyond maxExpandedBytes (${String(limits.maxExpandedBytes)}).`,
          ok: false,
        };
      }
      if (
        entryBytes >= limits.minRatioCheckBytes &&
        entryBytes > compressedDenom * limits.maxCompressionRatio
      ) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `ZIP entry compression ratio exceeded ${String(limits.maxCompressionRatio)}:1.`,
          ok: false,
        };
      }
      if (
        totalExpanded >= limits.minRatioCheckBytes &&
        totalExpanded > totalCompressedDenom * limits.maxCompressionRatio
      ) {
        await reader.cancel().catch(() => {});
        return {
          code: 'tableio-zip-bomb',
          message: `Aggregate ZIP compression ratio exceeded ${String(limits.maxCompressionRatio)}:1.`,
          ok: false,
        };
      }

      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return {
      code: 'tableio-invalid-zip',
      message: 'Failed to decompress DEFLATE ZIP entry.',
      ok: false,
    };
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(entryBytes);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return { data: out, ok: true };
}

export async function readSafeZipArchive(
  bytes: Uint8Array,
  limitsInput?: TableIoLimits
): Promise<SafeZipReadResult> {
  const limits = resolveTableIoLimits(limitsInput);
  if (bytes.byteLength > limits.maxInputBytes) {
    return {
      code: 'tableio-zip-bomb',
      message: `Input archive exceeds maxInputBytes (${String(limits.maxInputBytes)}).`,
      ok: false,
    };
  }
  if (bytes.byteLength < 22) {
    return {
      code: 'tableio-invalid-zip',
      message: 'Input is too small to be a valid ZIP archive.',
      ok: false,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate EOCD scanning backwards while ensuring exact trailing extent.
  const minEocdOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === 0x06_05_4b_50) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    return {
      code: 'tableio-invalid-zip',
      message: 'Missing or invalid ZIP End of Central Directory record.',
      ok: false,
    };
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntries = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (
    diskNum === 0xff_ff ||
    cdDisk === 0xff_ff ||
    diskEntries === 0xff_ff ||
    totalEntries === 0xff_ff ||
    cdSize === 0xff_ff_ff_ff ||
    cdOffset === 0xff_ff_ff_ff
  ) {
    return {
      code: 'tableio-invalid-zip',
      message: 'ZIP64 archives are not supported.',
      ok: false,
    };
  }
  if (diskNum !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    return {
      code: 'tableio-invalid-zip',
      message: 'Multi-disk ZIP archives are not supported.',
      ok: false,
    };
  }
  if (totalEntries > limits.maxEntries) {
    return {
      code: 'tableio-zip-bomb',
      message: `ZIP entry count (${String(totalEntries)}) exceeds maxEntries (${String(limits.maxEntries)}).`,
      ok: false,
    };
  }
  if (cdOffset + cdSize > eocdOffset) {
    return {
      code: 'tableio-invalid-zip',
      message: 'ZIP Central Directory extends past EOCD.',
      ok: false,
    };
  }

  type ParsedCdEntry = Readonly<{
    cdCompressedSize: number;
    cdCrc32: number;
    cdFlags: number;
    cdMethod: 0 | 8;
    cdUncompressedSize: number;
    dataEnd: number;
    dataStart: number;
    localOffset: number;
    name: string;
  }>;

  const parsedEntries: ParsedCdEntry[] = [];
  const seenLower = new Set<string>();
  let cdCursor = cdOffset;
  let declaredTotalExpanded = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cdCursor + 46 > cdOffset + cdSize) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Truncated ZIP Central Directory entry.',
        ok: false,
      };
    }
    if (view.getUint32(cdCursor, true) !== 0x02_01_4b_50) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Invalid ZIP Central Directory signature.',
        ok: false,
      };
    }
    const cdFlags = view.getUint16(cdCursor + 8, true);
    const cdMethod = view.getUint16(cdCursor + 10, true);
    const cdCrc32 = view.getUint32(cdCursor + 16, true);
    const cdCompressedSize = view.getUint32(cdCursor + 20, true);
    const cdUncompressedSize = view.getUint32(cdCursor + 24, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const externalAttr = view.getUint32(cdCursor + 38, true);
    const localOffset = view.getUint32(cdCursor + 42, true);

    const recordEnd = cdCursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdOffset + cdSize) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Truncated ZIP Central Directory metadata.',
        ok: false,
      };
    }

    if ((cdFlags & 0x20_41) !== 0) {
      return {
        code: 'tableio-zip-encrypted',
        message: 'Encrypted ZIP entries are not allowed.',
        ok: false,
      };
    }
    if (((externalAttr >>> 16) & 0o17_0000) === 0o12_0000) {
      return {
        code: 'tableio-path-traversal',
        message: 'Symbolic link ZIP entries are not allowed.',
        ok: false,
      };
    }
    if (cdMethod !== 0 && cdMethod !== 8) {
      return {
        code: 'tableio-invalid-zip',
        message: `Unsupported ZIP compression method: ${String(cdMethod)}.`,
        ok: false,
      };
    }
    if (
      cdCompressedSize === 0xff_ff_ff_ff ||
      cdUncompressedSize === 0xff_ff_ff_ff ||
      localOffset === 0xff_ff_ff_ff
    ) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP64 entry sizes are not supported.',
        ok: false,
      };
    }

    // Check CD extra field for ZIP64 tag 0x0001.
    const extraStart = cdCursor + 46 + nameLen;
    let exPos = extraStart;
    const extraEnd = extraStart + extraLen;
    while (exPos + 4 <= extraEnd) {
      const headerId = view.getUint16(exPos, true);
      const dataSize = view.getUint16(exPos + 2, true);
      if (headerId === 0x00_01) {
        return {
          code: 'tableio-invalid-zip',
          message: 'ZIP64 extra field is not supported.',
          ok: false,
        };
      }
      exPos += 4 + dataSize;
    }

    const nameBytes = bytes.subarray(cdCursor + 46, cdCursor + 46 + nameLen);
    let name: string;
    if ((cdFlags & 0x08_00) !== 0) {
      try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
      } catch {
        return {
          code: 'tableio-invalid-zip',
          message: 'Invalid UTF-8 ZIP entry filename.',
          ok: false,
        };
      }
    } else {
      name = decodeCp437(nameBytes);
    }

    const nameErr = assertSafeZipEntryName(name, seenLower);
    if (nameErr) {
      return { ...nameErr, ok: false };
    }

    if (cdUncompressedSize > limits.maxEntryBytes) {
      return {
        code: 'tableio-zip-bomb',
        message: `ZIP entry "${name.slice(0, 64)}" exceeds maxEntryBytes.`,
        ok: false,
      };
    }
    declaredTotalExpanded += cdUncompressedSize;
    if (declaredTotalExpanded > limits.maxExpandedBytes) {
      return {
        code: 'tableio-zip-bomb',
        message: 'ZIP declared total expanded bytes exceed maxExpandedBytes.',
        ok: false,
      };
    }
    if (
      cdUncompressedSize >= limits.minRatioCheckBytes &&
      cdUncompressedSize >
        Math.max(1, cdCompressedSize) * limits.maxCompressionRatio
    ) {
      return {
        code: 'tableio-zip-bomb',
        message: `ZIP entry "${name.slice(0, 64)}" exceeds maxCompressionRatio.`,
        ok: false,
      };
    }

    // Validate Local File Header.
    if (localOffset + 30 > cdOffset) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP Local File Header lies out of bounds.',
        ok: false,
      };
    }
    if (view.getUint32(localOffset, true) !== 0x04_03_4b_50) {
      return {
        code: 'tableio-invalid-zip',
        message: 'Invalid ZIP Local File Header signature.',
        ok: false,
      };
    }
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc32 = view.getUint32(localOffset + 14, true);
    const localCompressedSize = view.getUint32(localOffset + 18, true);
    const localUncompressedSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);

    if (
      localMethod !== cdMethod ||
      (localFlags & 0x20_41) !== 0 ||
      localNameLen !== nameLen
    ) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP Local File Header does not match Central Directory.',
        ok: false,
      };
    }

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + cdCompressedSize;
    if (dataEnd > cdOffset) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP entry payload extends into Central Directory.',
        ok: false,
      };
    }

    // Verify local filename matches CD filename byte-for-byte.
    for (let k = 0; k < nameLen; k++) {
      if (bytes[localOffset + 30 + k] !== nameBytes[k]) {
        return {
          code: 'tableio-invalid-zip',
          message: 'ZIP Local File Header filename mismatch.',
          ok: false,
        };
      }
    }

    const hasDataDescriptor = (localFlags & 0x00_08) !== 0;
    if (hasDataDescriptor) {
      if (
        (localCrc32 !== 0 && localCrc32 !== cdCrc32) ||
        (localCompressedSize !== 0 &&
          localCompressedSize !== cdCompressedSize) ||
        (localUncompressedSize !== 0 &&
          localUncompressedSize !== cdUncompressedSize)
      ) {
        return {
          code: 'tableio-invalid-zip',
          message: 'ZIP bit-3 Local File Header metadata mismatch.',
          ok: false,
        };
      }
    } else if (
      localCrc32 !== cdCrc32 ||
      localCompressedSize !== cdCompressedSize ||
      localUncompressedSize !== cdUncompressedSize
    ) {
      return {
        code: 'tableio-invalid-zip',
        message: 'ZIP Local File Header size/CRC mismatch.',
        ok: false,
      };
    }

    parsedEntries.push({
      cdCompressedSize,
      cdCrc32,
      cdFlags,
      cdMethod,
      cdUncompressedSize,
      dataEnd,
      dataStart,
      localOffset,
      name,
    });
    cdCursor = recordEnd;
  }

  // Reject overlapping local entry ranges (chameleon/overlapping ZIP bombs).
  const sortedRanges = [...parsedEntries].sort(
    (a, b) => a.localOffset - b.localOffset
  );
  for (let i = 1; i < sortedRanges.length; i++) {
    if (sortedRanges[i].localOffset < sortedRanges[i - 1].dataEnd) {
      return {
        code: 'tableio-zip-bomb',
        message: 'Overlapping ZIP entry byte ranges rejected.',
        ok: false,
      };
    }
  }

  const outEntries: SafeZipEntry[] = [];
  let totalExpandedBytes = 0;
  let totalCompressedBytes = 0;

  for (const entry of parsedEntries) {
    // Skip directory entries cleanly.
    if (entry.name.endsWith('/')) continue;

    const compressedSlice = bytes.subarray(entry.dataStart, entry.dataEnd);
    totalCompressedBytes += compressedSlice.byteLength;

    let data: Uint8Array;
    if (entry.cdMethod === 0) {
      if (entry.cdCompressedSize !== entry.cdUncompressedSize) {
        return {
          code: 'tableio-invalid-zip',
          message: 'STORE ZIP entry compressed/uncompressed size mismatch.',
          ok: false,
        };
      }
      if (
        totalExpandedBytes + compressedSlice.byteLength >
        limits.maxExpandedBytes
      ) {
        return {
          code: 'tableio-zip-bomb',
          message: 'ZIP archive expanded bytes exceed maxExpandedBytes.',
          ok: false,
        };
      }
      data = new Uint8Array(compressedSlice.byteLength);
      data.set(compressedSlice);
    } else {
      const inflated = await inflateDeflateRawBounded(
        compressedSlice,
        limits,
        totalExpandedBytes,
        totalCompressedBytes
      );
      if (!inflated.ok) return inflated;
      ({ data } = inflated);
    }

    if (data.byteLength !== entry.cdUncompressedSize) {
      return {
        code: 'tableio-invalid-zip',
        message: `ZIP entry "${entry.name.slice(0, 64)}" expanded size does not match Central Directory.`,
        ok: false,
      };
    }
    if (crc32(data) !== entry.cdCrc32) {
      return {
        code: 'tableio-invalid-zip',
        message: `ZIP entry "${entry.name.slice(0, 64)}" failed CRC-32 check.`,
        ok: false,
      };
    }

    totalExpandedBytes += data.byteLength;
    outEntries.push({
      compressedSize: entry.cdCompressedSize,
      compressionMethod: entry.cdMethod,
      crc32: entry.cdCrc32,
      data,
      name: entry.name,
      uncompressedSize: entry.cdUncompressedSize,
    });
  }

  return {
    entries: outEntries,
    ok: true,
    totalCompressedBytes,
    totalExpandedBytes,
  };
}

export function buildTableIoZipArchive(
  entries: readonly ZipArchiveEntryInput[]
): Uint8Array {
  const prepared = entries.map((entry) => {
    const nameBytes = UTF8_ENCODER.encode(entry.name);
    const dataBytes =
      typeof entry.data === 'string'
        ? UTF8_ENCODER.encode(entry.data)
        : entry.data;
    return {
      crc: crc32(dataBytes),
      dataBytes,
      nameBytes,
      offset: 0,
    };
  });

  let localTotal = 0;
  let cdTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    cdTotal += 46 + item.nameBytes.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  // Fixed deterministic DOS timestamp: 1980-01-01 00:00:00
  const DOS_TIME = 0x00_00;
  const DOS_DATE = 0x00_21;
  const UTF8_FLAG = 0x08_00;
  const STORE_METHOD = 0;

  let cursor = 0;
  for (const item of prepared) {
    view.setUint32(cursor, 0x04_03_4b_50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, UTF8_FLAG, true);
    view.setUint16(cursor + 8, STORE_METHOD, true);
    view.setUint16(cursor + 10, DOS_TIME, true);
    view.setUint16(cursor + 12, DOS_DATE, true);
    view.setUint32(cursor + 14, item.crc, true);
    view.setUint32(cursor + 18, item.dataBytes.length, true);
    view.setUint32(cursor + 22, item.dataBytes.length, true);
    view.setUint16(cursor + 26, item.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true);
    out.set(item.nameBytes, cursor + 30);
    out.set(item.dataBytes, cursor + 30 + item.nameBytes.length);
    cursor += 30 + item.nameBytes.length + item.dataBytes.length;
  }

  const cdStart = cursor;
  for (const item of prepared) {
    view.setUint32(cursor, 0x02_01_4b_50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, UTF8_FLAG, true);
    view.setUint16(cursor + 10, STORE_METHOD, true);
    view.setUint16(cursor + 12, DOS_TIME, true);
    view.setUint16(cursor + 14, DOS_DATE, true);
    view.setUint32(cursor + 16, item.crc, true);
    view.setUint32(cursor + 20, item.dataBytes.length, true);
    view.setUint32(cursor + 24, item.dataBytes.length, true);
    view.setUint16(cursor + 28, item.nameBytes.length, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, item.offset, true);
    out.set(item.nameBytes, cursor + 46);
    cursor += 46 + item.nameBytes.length;
  }

  view.setUint32(cursor, 0x06_05_4b_50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, cdTotal, true);
  view.setUint32(cursor + 16, cdStart, true);
  view.setUint16(cursor + 20, 0, true);

  return out;
}

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7_ff) ||
    (cp >= 0xe0_00 && cp <= 0xff_fd) ||
    (cp >= 0x1_00_00 && cp <= 0x10_ff_ff)
  );
}

function stripIllegalXmlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc_00 && code <= 0xdf_ff) {
      continue;
    }
    if (isValidXml10CodePoint(code)) {
      out += value[i];
    }
  }
  return out;
}

function escapeXml(value: string): string {
  const clean = stripIllegalXmlChars(value);
  return clean
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function decodeXmlEntities(text: string): string | null {
  if (!text.includes('&')) return text;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const amp = text.indexOf('&', i);
    if (amp === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, amp);
    const semi = text.indexOf(';', amp + 1);
    if (semi === -1 || semi - amp > 12) return null;
    const entity = text.slice(amp + 1, semi);
    if (entity === 'amp') out += '&';
    else if (entity === 'lt') out += '<';
    else if (entity === 'gt') out += '>';
    else if (entity === 'quot') out += '"';
    else if (entity === 'apos') out += "'";
    else if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else if (entity.startsWith('#')) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(cp) || !isValidXml10CodePoint(cp)) return null;
      out += String.fromCodePoint(cp);
    } else {
      return null;
    }
    i = semi + 1;
  }
  return out;
}

function getLocalXmlName(rawName: string): string {
  const colon = rawName.indexOf(':');
  return colon !== -1 ? rawName.slice(colon + 1) : rawName;
}

export function scanSafeXml(
  xml: string,
  handlers: SafeXmlHandlers,
  limitsInput?: TableIoLimits
): SafeXmlScanResult {
  const limits = resolveTableIoLimits(limitsInput);
  if (xml.includes('\0')) {
    return {
      code: 'tableio-invalid-xml',
      message: 'XML contains NUL byte.',
      ok: false,
    };
  }
  if (/<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST)\b/i.test(xml)) {
    return {
      code: 'tableio-xml-xxe-blocked',
      message: 'XML DTD/ENTITY declarations are forbidden.',
      ok: false,
    };
  }

  const stack: string[] = [];
  let nodeCount = 0;
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      const tail = xml.slice(pos);
      if (tail.length > 0 && stack.length > 0) {
        const decoded = decodeXmlEntities(tail);
        if (decoded === null) {
          return {
            code: 'tableio-invalid-xml',
            message: 'Invalid XML entity reference.',
            ok: false,
          };
        }
        handlers.onText?.(decoded);
      }
      break;
    }

    if (lt > pos && stack.length > 0) {
      const rawText = xml.slice(pos, lt);
      const decoded = decodeXmlEntities(rawText);
      if (decoded === null) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Invalid XML entity reference.',
          ok: false,
        };
      }
      handlers.onText?.(decoded);
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML comment.',
          ok: false,
        };
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML CDATA section.',
          ok: false,
        };
      }
      if (stack.length > 0) {
        handlers.onText?.(xml.slice(lt + 9, end));
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML processing instruction.',
          ok: false,
        };
      }
      const piBody = xml.slice(lt + 2, end).trimStart();
      if (!/^xml(?:\s|$)/i.test(piBody)) {
        return {
          code: 'tableio-xml-xxe-blocked',
          message: 'Non-xml processing instruction rejected.',
          ok: false,
        };
      }
      pos = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      return {
        code: 'tableio-xml-xxe-blocked',
        message: 'XML declaration block rejected.',
        ok: false,
      };
    }

    // Closing tag.
    if (xml[lt + 1] === '/') {
      const gt = xml.indexOf('>', lt + 2);
      if (gt === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated closing XML tag.',
          ok: false,
        };
      }
      const rawClose = xml.slice(lt + 2, gt).trim();
      const localClose = getLocalXmlName(rawClose);
      const expected = stack.pop();
      if (!expected || expected !== localClose) {
        return {
          code: 'tableio-invalid-xml',
          message: `Mismatched XML closing tag: </${localClose}>.`,
          ok: false,
        };
      }
      handlers.onCloseTag?.(localClose);
      pos = gt + 1;
      continue;
    }

    // Opening or self-closing tag.
    let cursor = lt + 1;
    while (cursor < len && !/[\s/>]/.test(xml[cursor])) {
      cursor += 1;
    }
    const rawTagName = xml.slice(lt + 1, cursor);
    if (!rawTagName) {
      return {
        code: 'tableio-invalid-xml',
        message: 'Empty XML tag name.',
        ok: false,
      };
    }
    const localName = getLocalXmlName(rawTagName);
    const attrs = nullProto<string>();
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      if (cursor >= len) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML opening tag.',
          ok: false,
        };
      }
      if (xml[cursor] === '>') {
        cursor += 1;
        break;
      }
      if (xml[cursor] === '/' && xml[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        break;
      }
      const attrStart = cursor;
      while (cursor < len && !/[\s=/>]/.test(xml[cursor])) cursor += 1;
      const rawAttrName = xml.slice(attrStart, cursor);
      if (!rawAttrName) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Malformed XML attribute.',
          ok: false,
        };
      }
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      if (xml[cursor] !== '=') {
        return {
          code: 'tableio-invalid-xml',
          message: 'Missing = in XML attribute.',
          ok: false,
        };
      }
      cursor += 1;
      while (cursor < len && /\s/.test(xml[cursor])) cursor += 1;
      const quote = xml[cursor];
      if (quote !== '"' && quote !== "'") {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unquoted XML attribute value.',
          ok: false,
        };
      }
      cursor += 1;
      const valEnd = xml.indexOf(quote, cursor);
      if (valEnd === -1) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Unterminated XML attribute value.',
          ok: false,
        };
      }
      const decodedVal = decodeXmlEntities(xml.slice(cursor, valEnd));
      if (decodedVal === null) {
        return {
          code: 'tableio-invalid-xml',
          message: 'Invalid entity in XML attribute.',
          ok: false,
        };
      }
      const attrLocal = getLocalXmlName(rawAttrName);
      if (!BLOCKED_OBJECT_KEYS.has(attrLocal)) {
        attrs[attrLocal] = decodedVal;
      }
      if (rawAttrName !== attrLocal && !BLOCKED_OBJECT_KEYS.has(rawAttrName)) {
        attrs[rawAttrName] = decodedVal;
      }
      cursor = valEnd + 1;
    }

    nodeCount += 1;
    if (nodeCount > limits.maxXmlNodes) {
      return {
        code: 'tableio-invalid-xml',
        message: `XML node count exceeds maxXmlNodes (${String(limits.maxXmlNodes)}).`,
        ok: false,
      };
    }

    if (!selfClosing) {
      stack.push(localName);
      if (stack.length > limits.maxXmlDepth) {
        return {
          code: 'tableio-invalid-xml',
          message: `XML depth exceeds maxXmlDepth (${String(limits.maxXmlDepth)}).`,
          ok: false,
        };
      }
    }

    handlers.onOpenTag?.(localName, attrs, selfClosing);
    if (selfClosing) {
      handlers.onCloseTag?.(localName);
    }
    pos = cursor;
  }

  if (stack.length > 0) {
    return {
      code: 'tableio-invalid-xml',
      message: `Unclosed XML element: <${stack.at(-1) ?? ''}>.`,
      ok: false,
    };
  }

  return { nodeCount, ok: true };
}

const DANGEROUS_LEAD_CHARS = new Set([
  '+',
  '-',
  '=',
  '@',
  '|',
  '−',
  '＋',
  '－',
  '＝',
  '＠',
  '｜',
  '﹢',
  '﹣',
  '﹦',
  '﹫',
]);

const LEADING_IGNORABLE_RE = /^[\p{Cc}\p{Cf}\p{Zs}\s]+/u;
const DANGEROUS_DDE_PATTERN_RE = /(?:cmd\s*\||dde\s*\(|!a0\b)/i;

export function hasDangerousExcelLead(value: string): boolean {
  if (!value) return false;
  const segments = value.split(/[\r\n\u2028\u2029]/);
  for (const segment of segments) {
    if (!segment) continue;
    const stripped = segment.replace(LEADING_IGNORABLE_RE, '');
    if (stripped.length > 0 && DANGEROUS_LEAD_CHARS.has(stripped[0])) {
      return true;
    }
    if (DANGEROUS_DDE_PATTERN_RE.test(stripped)) {
      return true;
    }
  }
  return false;
}

export function sanitizeExcelCellText(value: string): string {
  const clean = stripIllegalXmlChars(value);
  if (hasDangerousExcelLead(clean)) {
    return `'${clean}`;
  }
  return clean;
}

type ExcelFormulaToken =
  | Readonly<{ kind: 'bool'; value: boolean }>
  | Readonly<{ kind: 'ident'; value: string }>
  | Readonly<{ kind: 'num'; value: string }>
  | Readonly<{ kind: 'op'; value: string }>
  | Readonly<{ kind: 'punct'; value: string }>
  | Readonly<{ kind: 'quotedSheet'; value: string }>
  | Readonly<{ kind: 'str'; value: string }>;

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const cc = value.charCodeAt(i);
    if (cc <= 0x1f || cc === 0x7f) return true;
  }
  return false;
}

function tokenizeExcelFormula(raw: string): ExcelFormulaToken[] | null {
  const src = raw.trim();
  if (
    !src ||
    src.length > 1024 ||
    /[|[\]\\]/.test(src) ||
    src.includes('://') ||
    hasAsciiControlChar(src)
  ) {
    return null;
  }
  const body = src.startsWith('=') ? src.slice(1).trim() : src;
  if (!body) return null;

  const tokens: ExcelFormulaToken[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      let s = '';
      i += 1;
      let closed = false;
      while (i < body.length) {
        if (body[i] === '"') {
          if (body[i + 1] === '"') {
            s += '"';
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        s += body[i];
        i += 1;
      }
      if (!closed) return null;
      tokens.push({ kind: 'str', value: s });
      continue;
    }
    if (ch === "'") {
      let s = '';
      i += 1;
      let closed = false;
      while (i < body.length) {
        if (body[i] === "'") {
          if (body[i + 1] === "'") {
            s += "'";
            i += 2;
            continue;
          }
          closed = true;
          i += 1;
          break;
        }
        s += body[i];
        i += 1;
      }
      if (!closed || body[i] !== '!') return null;
      i += 1;
      tokens.push({ kind: 'quotedSheet', value: s });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(body[i + 1] ?? ''))) {
      let end = i;
      while (end < body.length && /[0-9.]/.test(body[end])) end += 1;
      if (body[end] === 'e' || body[end] === 'E') {
        end += 1;
        if (body[end] === '+' || body[end] === '-') end += 1;
        const expStart = end;
        while (end < body.length && /[0-9]/.test(body[end])) end += 1;
        if (end === expStart) return null;
      }
      tokens.push({ kind: 'num', value: body.slice(i, end) });
      i = end;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i;
      while (end < body.length && /[A-Za-z0-9_$.]/.test(body[end])) end += 1;
      const ident = body.slice(i, end);
      const upper = ident.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({ kind: 'bool', value: upper === 'TRUE' });
      } else {
        tokens.push({ kind: 'ident', value: ident });
      }
      i = end;
      continue;
    }
    const two = body.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/^&=<>%'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    if ('(),:!'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

export function isSafeExcelFormula(
  formula: string,
  visibleSheetNames?: ReadonlySet<string>
): boolean {
  const tokens = tokenizeExcelFormula(formula);
  if (!tokens || tokens.length === 0) return false;

  let pos = 0;
  let depth = 0;

  const peek = (): ExcelFormulaToken | undefined => tokens[pos];
  const consume = (): ExcelFormulaToken | undefined => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };
  const matchesNext = (
    kind: ExcelFormulaToken['kind'],
    value: string
  ): boolean => {
    const next = peek();
    return next?.kind === kind && next.value === value;
  };

  const parseComparison = (): boolean => {
    if (!parseConcat()) return false;
    while (true) {
      const next = peek();
      if (
        !next ||
        next.kind !== 'op' ||
        !['<', '<=', '<>', '=', '>', '>='].includes(next.value)
      ) {
        break;
      }
      consume();
      if (!parseConcat()) return false;
    }
    return true;
  };

  const parseConcat = (): boolean => {
    if (!parseAdditive()) return false;
    while (matchesNext('op', '&')) {
      consume();
      if (!parseAdditive()) return false;
    }
    return true;
  };

  const parseAdditive = (): boolean => {
    if (!parseMultiplicative()) return false;
    while (matchesNext('op', '+') || matchesNext('op', '-')) {
      consume();
      if (!parseMultiplicative()) return false;
    }
    return true;
  };

  const parseMultiplicative = (): boolean => {
    if (!parsePower()) return false;
    while (matchesNext('op', '*') || matchesNext('op', '/')) {
      consume();
      if (!parsePower()) return false;
    }
    return true;
  };

  const parsePower = (): boolean => {
    if (!parseUnary()) return false;
    while (matchesNext('op', '^')) {
      consume();
      if (!parseUnary()) return false;
    }
    return true;
  };

  const parseUnary = (): boolean => {
    while (matchesNext('op', '+') || matchesNext('op', '-')) {
      consume();
    }
    if (!parsePrimary()) return false;
    while (matchesNext('op', '%')) {
      consume();
    }
    return true;
  };

  const parseRefAfterSheet = (sheetName: string): boolean => {
    if (visibleSheetNames && !visibleSheetNames.has(sheetName)) {
      return false;
    }
    const firstRef = consume();
    if (
      !firstRef ||
      firstRef.kind !== 'ident' ||
      !CELL_REF_RE.test(firstRef.value)
    ) {
      return false;
    }
    if (matchesNext('punct', ':')) {
      consume();
      const secondRef = consume();
      if (
        !secondRef ||
        secondRef.kind !== 'ident' ||
        !CELL_REF_RE.test(secondRef.value)
      ) {
        return false;
      }
    }
    return true;
  };

  const parsePrimary = (): boolean => {
    depth += 1;
    if (depth > 32) return false;
    const t = peek();
    if (!t) return false;

    if (t.kind === 'num' || t.kind === 'str' || t.kind === 'bool') {
      consume();
      depth -= 1;
      return true;
    }

    if (t.kind === 'punct' && t.value === '(') {
      consume();
      if (!parseComparison()) return false;
      const close = consume();
      depth -= 1;
      return close?.kind === 'punct' && close.value === ')';
    }

    if (t.kind === 'quotedSheet') {
      consume();
      const ok = parseRefAfterSheet(t.value);
      depth -= 1;
      return ok;
    }

    if (t.kind === 'ident') {
      consume();
      // Function call: must be strictly allowlisted.
      if (matchesNext('punct', '(')) {
        const fnName = t.value.toUpperCase();
        if (!SAFE_EXCEL_FUNCTIONS.has(fnName)) {
          depth -= 1;
          return false;
        }
        consume();
        if (matchesNext('punct', ')')) {
          consume();
          depth -= 1;
          return true;
        }
        let argCount = 0;
        while (true) {
          argCount += 1;
          if (argCount > 32 || !parseComparison()) {
            depth -= 1;
            return false;
          }
          if (matchesNext('punct', ',')) {
            consume();
            continue;
          }
          break;
        }
        const close = consume();
        depth -= 1;
        return close?.kind === 'punct' && close.value === ')';
      }

      // Unquoted Sheet!Ref
      if (matchesNext('punct', '!')) {
        consume();
        const ok = parseRefAfterSheet(t.value);
        depth -= 1;
        return ok;
      }

      // Local cell or range ref (A1 or A1:B5)
      if (!CELL_REF_RE.test(t.value)) {
        depth -= 1;
        return false;
      }
      if (matchesNext('punct', ':')) {
        consume();
        const second = consume();
        depth -= 1;
        return second?.kind === 'ident' && CELL_REF_RE.test(second.value);
      }
      depth -= 1;
      return true;
    }

    depth -= 1;
    return false;
  };

  return parseComparison() && pos === tokens.length;
}

// Column-to-property inference & exact decimal/date parsing

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
const ISO_DATE_STRICT_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const LEADING_ZERO_ID_RE = /^0\d+$/;

function parseFormattedNumberString(
  raw: string,
  decimalComma = false
): {
  currencySymbol?: '$' | '€' | '£';
  isInteger: boolean;
  isPercent: boolean;
  scaled: bigint;
  value: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (LEADING_ZERO_ID_RE.test(trimmed)) return null;

  let s = trimmed;
  let negative = false;
  if (s.startsWith('(') && s.endsWith(')') && s.length >= 3) {
    negative = true;
    s = s.slice(1, -1).trim();
  }

  let currencySymbol: '$' | '€' | '£' | undefined;
  let isPercent = false;

  if (s.startsWith('-$') || s.startsWith('-€') || s.startsWith('-£')) {
    negative = !negative;
    currencySymbol = s[1] as '$' | '€' | '£';
    s = s.slice(2).trim();
  } else if (s.startsWith('$') || s.startsWith('€') || s.startsWith('£')) {
    currencySymbol = s[0] as '$' | '€' | '£';
    s = s.slice(1).trim();
  } else if (s.endsWith('%')) {
    isPercent = true;
    s = s.slice(0, -1).trim();
  }

  if (s.startsWith('+')) {
    s = s.slice(1).trim();
  } else if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  }

  if (!s) return null;

  // Reject bare digit strings > 15 digits (credit cards, tracking IDs) when unformatted.
  const digitsOnly = s.replaceAll(/[.,\s_]/g, '');
  if (!/^\d+$/.test(digitsOnly)) return null;
  if (
    !currencySymbol &&
    !isPercent &&
    !s.includes('.') &&
    !s.includes(',') &&
    digitsOnly.length > 15
  ) {
    return null;
  }

  let normalized = s.replaceAll(/\s/g, '');
  if (decimalComma) {
    if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(normalized)) {
      normalized = normalized.replaceAll('.', '').replace(',', '.');
    } else if (/^\d+,\d+$/.test(normalized)) {
      normalized = normalized.replace(',', '.');
    } else if (normalized.includes(',')) {
      return null;
    }
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(normalized)) {
    normalized = normalized.replaceAll(',', '');
  } else if (normalized.includes(',')) {
    return null;
  }

  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const signed = negative ? `-${normalized}` : normalized;
  const scaled = parseDecimalToScaled(signed);
  if (scaled === null) return null;

  const isInteger = !normalized.includes('.');
  return {
    currencySymbol,
    isInteger,
    isPercent,
    scaled,
    value: formatScaledDecimal(scaled),
  };
}

function parseBooleanString(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === 'checked') return true;
  if (lower === 'false' || lower === 'no' || lower === 'unchecked') {
    return false;
  }
  return null;
}

function parseStrictIsoDateString(raw: string): string | null {
  const trimmed = raw.trim();
  const m = ISO_DATE_STRICT_RE.exec(trimmed);
  if (!m) return null;
  const datePart = `${m[1]}-${m[2]}-${m[3]}`;
  const dayNum = parseIsoDate(datePart);
  if (dayNum === null) return null;
  return formatIsoDate(dayNum);
}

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

function deduplicateHeaders(rawHeaders: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, idx) => {
    const base = raw.trim() || `Column ${String(idx + 1)}`;
    const lower = base.toLowerCase();
    const count = seen.get(lower) ?? 0;
    seen.set(lower, count + 1);
    return count === 0 ? base : `${base} (${String(count + 1)})`;
  });
}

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

const EXTERNAL_URI_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\\\\)/i;

function resolveArchiveRelativePath(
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

function columnIndexToExcelLetters(colIndex: number): string {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseExcelCellRef(ref: string): { col: number; row: number } | null {
  const m = /^([A-Za-z]{1,3})(\d+)$/.exec(ref.trim());
  if (!m) return null;
  const col = parseExcelColumnLetters(m[1].toUpperCase());
  const row = Number.parseInt(m[2], 10) - 1;
  if (col < 0 || col > 16_383 || row < 0) return null;
  return { col, row };
}

function excelSerialToIsoDate(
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

function isBuiltInDateNumFmt(numFmtId: number): boolean {
  return (
    (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47)
  );
}

function isCustomDateFormatCode(formatCode: string): boolean {
  const stripped = formatCode
    .replaceAll(/"[^"]*"/g, '')
    .replaceAll(/\[[^\]]*\]/g, '')
    .replaceAll(/\\./g, '');
  return /[dmy]/i.test(stripped) && !/^[#0.,?%+\-E\s]+$/i.test(stripped);
}

function normalizeExcelFloatString(raw: string): string {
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

export async function parseXlsxSource(
  bytes: Uint8Array,
  options?: ParseXlsxOptions
): Promise<TableIoParseResult> {
  const limits = resolveTableIoLimits(options?.limits);
  const zip = await readSafeZipArchive(bytes, limits);
  if (!zip.ok) return zip;

  const entryMap = new Map<string, SafeZipEntry>();
  for (const entry of zip.entries) {
    const lower = entry.name.toLowerCase();
    if (
      lower.includes('vbaproject.bin') ||
      lower.startsWith('xl/macrosheets/') ||
      lower.startsWith('xl/dialogsheets/')
    ) {
      return {
        code: 'tableio-macro-blocked',
        message: `Macro-enabled workbook part rejected: ${entry.name.slice(0, 64)}.`,
        ok: false,
      };
    }
    if (lower.startsWith('xl/externallinks/')) {
      return {
        code: 'tableio-external-relationship',
        message: 'External workbook links are forbidden.',
        ok: false,
      };
    }
    entryMap.set(lower, entry);
  }

  const readEntryUtf8 = (
    path: string
  ):
    | { ok: false; code: TableIoErrorCode; message: string }
    | { ok: true; text: string } => {
    const e = entryMap.get(path.toLowerCase());
    if (!e) {
      return {
        code: 'tableio-invalid-xlsx',
        message: `Missing required workbook part: ${path}.`,
        ok: false,
      };
    }
    try {
      return {
        ok: true,
        text: new TextDecoder('utf-8', { fatal: true }).decode(e.data),
      };
    } catch {
      return {
        code: 'tableio-invalid-xlsx',
        message: `Invalid UTF-8 in workbook part: ${path}.`,
        ok: false,
      };
    }
  };

  // Validate ALL .rels files in the archive for TargetMode="External" or external URIs.
  const parseRelsFile = (
    relsPath: string,
    baseDir: string
  ):
    | Readonly<{ code: TableIoErrorCode; message: string; ok: false }>
    | Readonly<{ byId: Map<string, string>; ok: true }> => {
    const content = readEntryUtf8(relsPath);
    if (!content.ok) return content;
    const byId = new Map<string, string>();
    let relError: { code: TableIoErrorCode; message: string } | null = null;
    const scan = scanSafeXml(
      content.text,
      {
        onOpenTag(localName, attrs) {
          if (relError || localName !== 'Relationship') return;
          const targetMode = (attrs.TargetMode ?? '').trim().toLowerCase();
          const target = (attrs.Target ?? '').trim();
          const id = (attrs.Id ?? '').trim();
          if (
            targetMode === 'external' ||
            EXTERNAL_URI_SCHEME_RE.test(target)
          ) {
            relError = {
              code: 'tableio-external-relationship',
              message: `External relationship rejected in ${relsPath}.`,
            };
            return;
          }
          const resolved = resolveArchiveRelativePath(baseDir, target);
          if (!resolved) {
            relError = {
              code: 'tableio-path-traversal',
              message: `Unsafe relationship target in ${relsPath}.`,
            };
            return;
          }
          if (id) byId.set(id, resolved);
        },
      },
      limits
    );
    if (!scan.ok) return scan;
    if (relError) {
      return {
        ...(relError as { code: TableIoErrorCode; message: string }),
        ok: false,
      };
    }
    return { byId, ok: true };
  };

  // Scan every .rels part in the archive.
  for (const entry of zip.entries) {
    if (entry.name.toLowerCase().endsWith('.rels')) {
      const parent = entry.name.replace(/\/?_rels\/[^/]+$/i, '');
      const check = parseRelsFile(entry.name, parent);
      if (!check.ok) return check;
    }
  }

  const rootRels = parseRelsFile('_rels/.rels', '');
  if (!rootRels.ok) return rootRels;
  const workbookPath =
    [...rootRels.byId.values()].find((p) =>
      p.toLowerCase().endsWith('workbook.xml')
    ) ?? 'xl/workbook.xml';
  const workbookDir = workbookPath.includes('/')
    ? workbookPath.slice(0, workbookPath.lastIndexOf('/'))
    : '';
  const workbookFileName = workbookPath.includes('/')
    ? workbookPath.slice(workbookPath.lastIndexOf('/') + 1)
    : workbookPath;
  const workbookRelsPath = workbookDir
    ? `${workbookDir}/_rels/${workbookFileName}.rels`
    : `_rels/${workbookFileName}.rels`;

  const wbRels = parseRelsFile(workbookRelsPath, workbookDir);
  if (!wbRels.ok) return wbRels;

  const wbXml = readEntryUtf8(workbookPath);
  if (!wbXml.ok) return wbXml;

  let date1904 = false;
  const sheetsMeta: Array<{ name: string; rId: string; state: string }> = [];
  const wbScan = scanSafeXml(
    wbXml.text,
    {
      onOpenTag(localName, attrs) {
        if (localName === 'workbookPr') {
          if (attrs.date1904 === '1' || attrs.date1904 === 'true') {
            date1904 = true;
          }
        } else if (localName === 'sheet') {
          const name = attrs.name ?? `Sheet${String(sheetsMeta.length + 1)}`;
          const rId = attrs['r:id'] ?? attrs.id ?? '';
          const state = attrs.state ?? 'visible';
          sheetsMeta.push({ name, rId, state });
        }
      },
    },
    limits
  );
  if (!wbScan.ok) return wbScan;
  if (sheetsMeta.length === 0) {
    return {
      code: 'tableio-invalid-xlsx',
      message: 'Workbook contains no worksheets.',
      ok: false,
    };
  }
  if (sheetsMeta.length > limits.maxSheets) {
    return {
      code: 'tableio-sheet-limit-exceeded',
      message: `Workbook sheet count (${String(sheetsMeta.length)}) exceeds maxSheets (${String(limits.maxSheets)}).`,
      ok: false,
    };
  }

  // Optional sharedStrings.xml (ignore <rPh> phonetic runs).
  const sharedStrings: string[] = [];
  const ssPath = [...wbRels.byId.values()].find((p) =>
    p.toLowerCase().endsWith('sharedstrings.xml')
  );
  if (ssPath && entryMap.has(ssPath.toLowerCase())) {
    const ssXml = readEntryUtf8(ssPath);
    if (!ssXml.ok) return ssXml;
    let inSi = false;
    let inT = false;
    let rPhDepth = 0;
    let buf = '';
    const ssScan = scanSafeXml(
      ssXml.text,
      {
        onCloseTag(localName) {
          if (localName === 'rPh' && rPhDepth > 0) {
            rPhDepth -= 1;
          } else if (localName === 't') {
            inT = false;
          } else if (localName === 'si' && inSi) {
            inSi = false;
            sharedStrings.push(buf);
            buf = '';
          }
        },
        onOpenTag(localName) {
          if (localName === 'si') {
            inSi = true;
            buf = '';
          } else if (localName === 'rPh') {
            rPhDepth += 1;
          } else if (localName === 't' && inSi && rPhDepth === 0) {
            inT = true;
          }
        },
        onText(text) {
          if (inSi && inT && rPhDepth === 0) {
            buf += text;
          }
        },
      },
      limits
    );
    if (!ssScan.ok) return ssScan;
  }

  // Optional styles.xml (for date number format detection).
  const dateStyleIndices = new Set<number>();
  const stylesPath = [...wbRels.byId.values()].find((p) =>
    p.toLowerCase().endsWith('styles.xml')
  );
  if (stylesPath && entryMap.has(stylesPath.toLowerCase())) {
    const stXml = readEntryUtf8(stylesPath);
    if (!stXml.ok) return stXml;
    const customDateFmtIds = new Set<number>();
    let inCellXfs = false;
    let xfIndex = 0;
    const stScan = scanSafeXml(
      stXml.text,
      {
        onCloseTag(localName) {
          if (localName === 'cellXfs') inCellXfs = false;
        },
        onOpenTag(localName, attrs) {
          if (localName === 'numFmt') {
            const id = Number.parseInt(attrs.numFmtId ?? '', 10);
            const code = attrs.formatCode ?? '';
            if (Number.isFinite(id) && isCustomDateFormatCode(code)) {
              customDateFmtIds.add(id);
            }
          } else if (localName === 'cellXfs') {
            inCellXfs = true;
            xfIndex = 0;
          } else if (localName === 'xf' && inCellXfs) {
            const numFmtId = Number.parseInt(attrs.numFmtId ?? '0', 10);
            if (
              isBuiltInDateNumFmt(numFmtId) ||
              customDateFmtIds.has(numFmtId)
            ) {
              dateStyleIndices.add(xfIndex);
            }
            xfIndex += 1;
          }
        },
      },
      limits
    );
    if (!stScan.ok) return stScan;
  }

  const targetSheets = sheetsMeta.filter((s, idx) => {
    if (options?.sheetName !== undefined) return s.name === options.sheetName;
    if (options?.sheetIndex !== undefined) return idx === options.sheetIndex;
    return true;
  });

  if (targetSheets.length === 0) {
    return {
      code: 'tableio-invalid-xlsx',
      message: 'Requested worksheet was not found in workbook.',
      ok: false,
    };
  }

  const parsedTables: TableIoParsedTable[] = [];
  const allWarnings: string[] = [];

  for (const sheet of targetSheets) {
    const sheetPath = wbRels.byId.get(sheet.rId);
    if (!sheetPath) {
      return {
        code: 'tableio-invalid-xlsx',
        message: `Worksheet relationship "${sheet.rId}" missing for sheet "${sheet.name}".`,
        ok: false,
      };
    }
    const sheetXml = readEntryUtf8(sheetPath);
    if (!sheetXml.ok) return sheetXml;

    const rowGrid = new Map<number, Map<number, string>>();
    const detectedFormulas: TableIoDetectedFormula[] = [];
    const sheetWarnings: string[] = [];

    let currentRowIdx = -1;
    let nextColIdx = 0;
    let inCell = false;
    let cellType = '';
    let cellStyleIdx = -1;
    let cellRefStr = '';
    let cellColIdx = 0;
    let cellRowIdx = 0;
    let inV = false;
    let inIs = false;
    let inT = false;
    let inF = false;
    let vBuf = '';
    let isBuf = '';
    let fBuf = '';
    let cellCount = 0;
    let maxColSeen = -1;
    let limitError: { code: TableIoErrorCode; message: string } | null = null;

    const sheetScan = scanSafeXml(
      sheetXml.text,
      {
        onCloseTag(localName) {
          if (limitError) return;
          if (localName === 'v') {
            inV = false;
          } else if (localName === 't') {
            inT = false;
          } else if (localName === 'is') {
            inIs = false;
          } else if (localName === 'f') {
            inF = false;
          } else if (localName === 'c' && inCell) {
            inCell = false;
            if (fBuf.trim()) {
              const trimmedF = fBuf.trim();
              detectedFormulas.push({
                cellRef:
                  cellRefStr ||
                  `${columnIndexToExcelLetters(cellColIdx)}${String(cellRowIdx + 1)}`,
                dangerous: !isSafeExcelFormula(trimmedF),
                formula: trimmedF,
                sheetName: sheet.name,
              });
            }

            let valStr = '';
            if (cellType === 's') {
              const ssIdx = Number.parseInt(vBuf.trim(), 10);
              valStr =
                Number.isFinite(ssIdx) &&
                ssIdx >= 0 &&
                ssIdx < sharedStrings.length
                  ? sharedStrings[ssIdx]
                  : '';
            } else if (cellType === 'inlineStr') {
              valStr = isBuf;
            } else if (cellType === 'b') {
              valStr = vBuf.trim() === '1' ? 'true' : 'false';
            } else if (cellType === 'd') {
              valStr = parseStrictIsoDateString(vBuf) ?? vBuf.trim();
            } else if (cellType === 'str' || cellType === 'e') {
              valStr = vBuf;
            } else if (vBuf.trim() !== '') {
              // Numeric or date serial cell.
              const numVal = Number(vBuf.trim());
              if (
                cellStyleIdx >= 0 &&
                dateStyleIndices.has(cellStyleIdx) &&
                Number.isFinite(numVal)
              ) {
                valStr =
                  excelSerialToIsoDate(numVal, date1904) ??
                  normalizeExcelFloatString(vBuf);
              } else {
                valStr = normalizeExcelFloatString(vBuf);
              }
            }

            if (valStr.length > limits.maxCellChars) {
              limitError = {
                code: 'tableio-cell-limit-exceeded',
                message: `Cell value exceeds maxCellChars (${String(limits.maxCellChars)}).`,
              };
              return;
            }

            let rowMap = rowGrid.get(cellRowIdx);
            if (!rowMap) {
              if (rowGrid.size >= limits.maxRows + 1) {
                limitError = {
                  code: 'tableio-row-limit-exceeded',
                  message: `Worksheet "${sheet.name}" exceeds maxRows (${String(limits.maxRows)}).`,
                };
                return;
              }
              rowMap = new Map<number, string>();
              rowGrid.set(cellRowIdx, rowMap);
            }
            rowMap.set(cellColIdx, valStr);
            if (cellColIdx > maxColSeen) maxColSeen = cellColIdx;
          }
        },
        onOpenTag(localName, attrs) {
          if (limitError) return;
          if (localName === 'row') {
            const explicitRow = attrs.r ? Number.parseInt(attrs.r, 10) - 1 : -1;
            currentRowIdx =
              Number.isFinite(explicitRow) && explicitRow >= 0
                ? explicitRow
                : currentRowIdx + 1;
            nextColIdx = 0;
            if (rowGrid.size > limits.maxRows + 1) {
              limitError = {
                code: 'tableio-row-limit-exceeded',
                message: `Worksheet "${sheet.name}" exceeds maxRows (${String(limits.maxRows)}).`,
              };
            }
          } else if (localName === 'c') {
            cellCount += 1;
            if (cellCount > limits.maxCells) {
              limitError = {
                code: 'tableio-cell-limit-exceeded',
                message: `Worksheet "${sheet.name}" exceeds maxCells (${String(limits.maxCells)}).`,
              };
              return;
            }
            inCell = true;
            cellType = attrs.t ?? '';
            cellStyleIdx = attrs.s ? Number.parseInt(attrs.s, 10) : -1;
            cellRefStr = attrs.r ?? '';
            const parsedRef = cellRefStr ? parseExcelCellRef(cellRefStr) : null;
            if (parsedRef) {
              cellRowIdx = parsedRef.row;
              cellColIdx = parsedRef.col;
              nextColIdx = parsedRef.col + 1;
            } else {
              cellRowIdx = Math.max(0, currentRowIdx);
              cellColIdx = nextColIdx;
              nextColIdx += 1;
            }
            if (cellColIdx >= limits.maxColumns) {
              limitError = {
                code: 'tableio-column-limit-exceeded',
                message: `Worksheet "${sheet.name}" exceeds maxColumns (${String(limits.maxColumns)}).`,
              };
              return;
            }
            vBuf = '';
            isBuf = '';
            fBuf = '';
            inV = false;
            inIs = false;
            inT = false;
            inF = false;
          } else if (localName === 'v' && inCell) {
            inV = true;
          } else if (localName === 'is' && inCell) {
            inIs = true;
          } else if (localName === 't' && inCell && inIs) {
            inT = true;
          } else if (localName === 'f' && inCell) {
            inF = true;
          }
        },
        onText(text) {
          if (limitError || !inCell) return;
          if (inV) vBuf += text;
          else if (inIs && inT) isBuf += text;
          else if (inF) fBuf += text;
        },
      },
      limits
    );
    if (!sheetScan.ok) return sheetScan;
    if (limitError) {
      return {
        ...(limitError as { code: TableIoErrorCode; message: string }),
        ok: false,
      };
    }

    const sortedRowIndices = [...rowGrid.keys()].sort((a, b) => a - b);
    if (sortedRowIndices.length === 0 || maxColSeen < 0) {
      sheetWarnings.push(`Worksheet "${sheet.name}" is empty.`);
      allWarnings.push(...sheetWarnings);
      parsedTables.push({
        detectedFormulas,
        format: 'xlsx',
        headers: [],
        inferredColumns: [],
        name: sheet.name,
        rows: [],
        warnings: sheetWarnings,
      });
      continue;
    }

    const colCount = maxColSeen + 1;
    const headerRowMap = rowGrid.get(sortedRowIndices[0]);
    const rawHeaders: string[] = [];
    for (let c = 0; c < colCount; c++) {
      rawHeaders.push(headerRowMap?.get(c) ?? '');
    }
    const headers = deduplicateHeaders(rawHeaders);

    const rows: Array<Record<string, string>> = [];
    const rowMissingHeaders: Array<Set<string>> = [];

    for (let ri = 1; ri < sortedRowIndices.length; ri++) {
      const rMap = rowGrid.get(sortedRowIndices[ri]);
      if (!rMap) continue;
      const rowObj = nullProto<string>();
      const missing = new Set<string>();
      let hasNonEmpty = false;
      for (let c = 0; c < headers.length; c++) {
        const h = headers[c];
        const val = rMap.get(c);
        if (val === undefined) {
          missing.add(h);
          rowObj[h] = '';
        } else {
          rowObj[h] = val;
          if (val.trim() !== '') hasNonEmpty = true;
        }
      }
      if (!hasNonEmpty) continue;
      rows.push(rowObj);
      rowMissingHeaders.push(missing);
    }

    if (detectedFormulas.length > 0) {
      sheetWarnings.push(
        `Worksheet "${sheet.name}" contains ${String(detectedFormulas.length)} formula cell(s); cached values were imported without executing formulas.`
      );
    }

    const inferredColumns = inferTableColumns(headers, rows);
    allWarnings.push(...sheetWarnings);
    parsedTables.push({
      detectedFormulas,
      format: 'xlsx',
      headers,
      inferredColumns,
      name: sheet.name,
      rowMissingHeaders,
      rows,
      warnings: sheetWarnings,
    });
  }

  return { ok: true, tables: parsedTables, warnings: allWarnings };
}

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

function coerceValueForColumn(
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

function canonicalizeKeyValue(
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

function cellValuesEqual(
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

export function planTableMerge(
  existingTable: RelationalTableInput,
  sourceTable: TableIoParsedTable,
  options: TableMergePlanOptions
): TableMergeDiffPlan {
  const limits = resolveTableIoLimits(options.limits);
  const { mode } = options;
  const emptyCellPolicy = options.emptyCellPolicy ?? 'skip';
  const dupPolicy = options.duplicateSourceKeyPolicy ?? 'conflict';
  const matchMode = options.primaryKeyMatch ?? 'case-insensitive-trimmed';
  const createMissingColumns = options.createMissingColumns ?? true;
  const coercionMode = options.coercionMode ?? 'coerce';
  const decimalComma = sourceTable.delimiter === ';';
  const warnings: string[] = [...sourceTable.warnings];

  const mappings =
    options.columnMappings ??
    suggestColumnMappings(sourceTable.inferredColumns, existingTable.schema);

  const existingColMap = new Map<string, RelationalColumnDef>();
  for (const col of existingTable.schema.columns) {
    existingColMap.set(col.id, col);
  }

  const activeMappings: TableIoColumnMapping[] = [];
  const newColumns: RelationalScalarColumnDef[] = [];
  const seenTargets = new Set<string>();
  let blockedReason: string | undefined;

  for (const m of mappings) {
    if (m.skip) continue;
    if (!isValidTableIoColumnId(m.targetColumnId)) {
      blockedReason ??= `Invalid target column ID: ${m.targetColumnId}`;
      continue;
    }
    if (seenTargets.has(m.targetColumnId.toLowerCase())) {
      blockedReason ??= `Duplicate target column mapping: ${m.targetColumnId}`;
      continue;
    }
    seenTargets.add(m.targetColumnId.toLowerCase());

    const existingCol = existingColMap.get(m.targetColumnId);
    if (existingCol) {
      if (
        existingCol.kind === 'formula' ||
        existingCol.kind === 'lookup' ||
        existingCol.kind === 'rollup' ||
        existingCol.kind === 'relation'
      ) {
        blockedReason ??= `Cannot map import column into computed/relation column: ${existingCol.id}`;
        continue;
      }
      activeMappings.push({ ...m, targetKind: existingCol.kind });
    } else {
      if (!createMissingColumns) {
        blockedReason ??= `Schema creation disabled; unknown target column: ${m.targetColumnId}`;
        continue;
      }
      newColumns.push({
        id: m.targetColumnId,
        kind: m.targetKind,
        name: m.targetLabel?.trim() || m.sourceHeader,
      });
      activeMappings.push(m);
    }
  }

  const pkColId = options.primaryKeyColumnId;
  const pkMapping = pkColId
    ? activeMappings.find((m) => m.targetColumnId === pkColId)
    : undefined;
  const pkExistingCol = pkColId ? existingColMap.get(pkColId) : undefined;
  const pkKind: RelationalScalarColumnDef['kind'] =
    pkMapping?.targetKind ??
    (pkExistingCol &&
    (pkExistingCol.kind === 'boolean' ||
      pkExistingCol.kind === 'date' ||
      pkExistingCol.kind === 'number' ||
      pkExistingCol.kind === 'select' ||
      pkExistingCol.kind === 'text')
      ? pkExistingCol.kind
      : 'text');

  if (mode === 'upsert' && (!pkColId || !pkMapping)) {
    blockedReason ??= 'Upsert mode requires a mapped primaryKeyColumnId.';
  }

  // Index existing rows by canonical primary key, detecting duplicate existing keys.
  const existingByKey = new Map<string, RelationalRow[]>();
  if (pkColId) {
    for (const row of existingTable.rows) {
      const val = Object.hasOwn(row.cells, pkColId)
        ? row.cells[pkColId]
        : undefined;
      const canon = canonicalizeKeyValue(val, pkKind, matchMode);
      if (canon === null) continue;
      const bucket = existingByKey.get(canon);
      if (bucket) bucket.push(row);
      else existingByKey.set(canon, [row]);
    }
  }

  const usedRowIds = new Set<string>(existingTable.rows.map((r) => r.id));
  const seenSourceKeys = new Map<string, number>();
  const matchedExistingIds = new Set<string>();
  const entries: TableMergeRowDiff[] = [];

  for (let i = 0; i < sourceTable.rows.length; i++) {
    const srcRow = sourceTable.rows[i];
    const rawRow = sourceTable.rawCells?.[i];
    const missingSet = sourceTable.rowMissingHeaders?.[i];

    const coercedCells = nullProto<
      DecimalValue | FormulaScalar | readonly string[]
    >();
    const presentTargets = new Set<string>();
    const rowErrors: string[] = [];

    for (const m of activeMappings) {
      const isMissing = missingSet?.has(m.sourceHeader) === true;
      const disp = Object.hasOwn(srcRow, m.sourceHeader)
        ? srcRow[m.sourceHeader]
        : '';
      const rawVal =
        rawRow && Object.hasOwn(rawRow, m.sourceHeader)
          ? rawRow[m.sourceHeader]
          : undefined;

      if (isMissing) continue;

      const isBlank =
        disp.trim() === '' &&
        (rawVal === undefined || rawVal === null || rawVal === '');
      if (isBlank) {
        if (emptyCellPolicy === 'clear') {
          coercedCells[m.targetColumnId] = null;
          presentTargets.add(m.targetColumnId);
        }
        continue;
      }

      const coerced = coerceValueForColumn(
        disp,
        rawVal,
        m.targetKind,
        decimalComma
      );
      if (!coerced.ok) {
        if (coercionMode !== 'strict') {
          warnings.push(
            `Row ${String(i + 1)} column "${m.targetColumnId}": ${coerced.reason}`
          );
        }
        rowErrors.push(`${m.targetColumnId}: ${coerced.reason}`);
      } else {
        coercedCells[m.targetColumnId] = coerced.value;
        presentTargets.add(m.targetColumnId);
      }
    }

    if (rowErrors.length > 0) {
      entries.push({
        action: 'error',
        changes: [],
        reason: rowErrors.join('; '),
        sourceRowIndex: i,
        targetRowId: makeOpaqueRowId(
          options.idPrefix ?? existingTable.schema.id,
          i,
          usedRowIds
        ),
      });
      continue;
    }

    if (mode === 'append' || (mode === 'replace' && !pkMapping)) {
      const newId = makeOpaqueRowId(
        options.idPrefix ?? existingTable.schema.id,
        i,
        usedRowIds
      );
      const changes: TableMergeCellChange[] = [...presentTargets].map(
        (colId) => ({
          after: coercedCells[colId],
          before: undefined,
          columnId: colId,
        })
      );
      entries.push({
        action: 'create',
        changes,
        sourceRowIndex: i,
        targetRowId: newId,
      });
      continue;
    }

    // Primary-key matching for 'upsert' (and keyed 'replace').
    const pkVal = pkColId ? coercedCells[pkColId] : undefined;
    const canonKey = canonicalizeKeyValue(pkVal, pkKind, matchMode);
    const pkDisplay =
      pkVal === null || pkVal === undefined ? '' : formatFormulaScalar(pkVal);

    if (canonKey === null) {
      entries.push({
        action: 'conflict',
        changes: [],
        primaryKeyValue: '',
        reason: 'Missing or empty primary key value.',
        sourceRowIndex: i,
        targetRowId: '',
      });
      continue;
    }

    const prevSourceIdx = seenSourceKeys.get(canonKey);
    if (prevSourceIdx !== undefined) {
      if (dupPolicy === 'conflict') {
        entries.push({
          action: 'conflict',
          changes: [],
          primaryKeyValue: pkDisplay,
          reason: `Duplicate primary key in source (first seen at row ${String(prevSourceIdx + 1)}).`,
          sourceRowIndex: i,
          targetRowId: '',
        });
        continue;
      }
      if (dupPolicy === 'first-wins') {
        entries.push({
          action: 'skip',
          changes: [],
          primaryKeyValue: pkDisplay,
          reason: 'Duplicate source key skipped (first-wins).',
          sourceRowIndex: i,
          targetRowId: '',
        });
        continue;
      }
      // last-wins: mark previous entry as skip
      const prevEntryIdx = entries.findIndex(
        (e) => e.sourceRowIndex === prevSourceIdx
      );
      if (prevEntryIdx !== -1) {
        const prev = entries[prevEntryIdx];
        entries[prevEntryIdx] = {
          ...prev,
          action: 'skip',
          changes: [],
          reason: 'Superseded by later source row (last-wins).',
        };
      }
    }
    seenSourceKeys.set(canonKey, i);

    const existingMatches = existingByKey.get(canonKey) ?? [];
    if (existingMatches.length > 1) {
      entries.push({
        action: 'conflict',
        changes: [],
        primaryKeyValue: pkDisplay,
        reason: `Ambiguous primary key matches ${String(existingMatches.length)} existing rows.`,
        sourceRowIndex: i,
        targetRowId: existingMatches[0].id,
      });
      continue;
    }

    if (existingMatches.length === 1) {
      const targetRow = existingMatches[0];
      matchedExistingIds.add(targetRow.id);
      const changes: TableMergeCellChange[] = [];

      for (const colId of presentTargets) {
        const beforeVal = Object.hasOwn(targetRow.cells, colId)
          ? targetRow.cells[colId]
          : undefined;
        const afterVal = coercedCells[colId];
        if (!cellValuesEqual(beforeVal, afterVal)) {
          changes.push({
            after: afterVal,
            before: beforeVal,
            columnId: colId,
          });
        }
      }

      entries.push({
        action: changes.length > 0 ? 'update' : 'skip',
        changes,
        primaryKeyValue: pkDisplay,
        ...(changes.length === 0
          ? { reason: 'No mapped cell values changed.' }
          : {}),
        sourceRowIndex: i,
        targetRowId: targetRow.id,
      });
    } else {
      let newId: string;
      if (options.generateRowId) {
        let candidate = options.generateRowId(i);
        while (!candidate || usedRowIds.has(candidate)) {
          candidate = options.generateRowId(i);
        }
        usedRowIds.add(candidate);
        newId = candidate;
      } else {
        newId = makeOpaqueRowId(
          options.idPrefix ?? existingTable.schema.id,
          i,
          usedRowIds
        );
      }
      const changes: TableMergeCellChange[] = [...presentTargets].map(
        (colId) => ({
          after: coercedCells[colId],
          before: undefined,
          columnId: colId,
        })
      );
      entries.push({
        action: 'create',
        changes,
        primaryKeyValue: pkDisplay,
        sourceRowIndex: i,
        targetRowId: newId,
      });
    }
  }

  // Explicit delete entries for unmatched existing rows in 'replace' mode.
  if (mode === 'replace') {
    for (const row of existingTable.rows) {
      if (!matchedExistingIds.has(row.id)) {
        const pkVal =
          pkColId && Object.hasOwn(row.cells, pkColId)
            ? row.cells[pkColId]
            : undefined;
        const pkDisplay =
          pkVal === null || pkVal === undefined
            ? undefined
            : isDecimalValue(pkVal)
              ? pkVal.value
              : Array.isArray(pkVal)
                ? pkVal.join(', ')
                : String(pkVal);
        entries.push({
          action: 'delete',
          changes: [],
          ...(pkDisplay !== undefined ? { primaryKeyValue: pkDisplay } : {}),
          reason: 'Unmatched existing row removed by replace mode.',
          sourceRowIndex: -1,
          targetRowId: row.id,
        });
      }
    }
  }

  let conflicts = 0;
  let creates = 0;
  let deletes = 0;
  let errors = 0;
  let skips = 0;
  let unchanged = 0;
  let updates = 0;

  for (const e of entries) {
    if (e.action === 'conflict') conflicts += 1;
    else if (e.action === 'create') creates += 1;
    else if (e.action === 'delete') deletes += 1;
    else if (e.action === 'error') errors += 1;
    else if (e.action === 'update') updates += 1;
    else if (e.action === 'skip') {
      skips += 1;
      if (e.reason === 'No mapped cell values changed.') unchanged += 1;
    }
  }

  const finalRowCount = existingTable.rows.length + creates - deletes;
  if (finalRowCount > limits.maxRows) {
    blockedReason ??= `Post-merge row count (${String(finalRowCount)}) exceeds maxRows (${String(limits.maxRows)}).`;
  }
  const finalColCount = existingTable.schema.columns.length + newColumns.length;
  if (finalColCount > limits.maxColumns) {
    blockedReason ??= `Post-merge column count (${String(finalColCount)}) exceeds maxColumns (${String(limits.maxColumns)}).`;
  }

  const plan: TableMergeDiffPlan = {
    ...(blockedReason ? { blockedReason } : {}),
    entries,
    mappings: activeMappings,
    mode,
    newColumns,
    ...(pkColId ? { primaryKeyColumnId: pkColId } : {}),
    summary: {
      conflicts,
      creates,
      deletes,
      errors,
      skips,
      totalSourceRows: sourceTable.rows.length,
      unchanged,
      updates,
    },
    warnings,
  };

  // Validate post-merge workspace structure against records-engine laws.
  if (!plan.blockedReason && conflicts === 0 && errors === 0) {
    const previewApplied = applyTableMerge(existingTable, plan);
    if (previewApplied.ok) {
      const wsToCheck: RelationalWorkspaceInput = options.workspace
        ? {
            ...options.workspace,
            tables: options.workspace.tables.map((t) =>
              t.schema.id === existingTable.schema.id ? previewApplied.table : t
            ),
          }
        : { tables: [previewApplied.table] };
      if (!isValidRelationalWorkspaceInput(wsToCheck)) {
        return {
          ...plan,
          blockedReason:
            'Post-merge table violates relational workspace schema constraints.',
        };
      }
    }
  }

  return plan;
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

// Multi-Sheet Styled `.xlsx` Exporter (ECMA-376, zero-oracle safe)

const SHEET_INVALID_CHARS_RE = /[:\\/?*[\]]/g;

function truncateSurrogateSafe(str: string, maxUnits: number): string {
  if (str.length <= maxUnits) return str;
  let end = maxUnits;
  const last = str.charCodeAt(end - 1);
  if (last >= 0xd8_00 && last <= 0xdb_ff) {
    end -= 1;
  }
  return str.slice(0, end);
}

function sanitizeSheetNames(rawNames: readonly string[]): string[] {
  const usedLower = new Set<string>();
  return rawNames.map((raw, idx) => {
    let base = stripIllegalXmlChars(raw)
      .replaceAll(SHEET_INVALID_CHARS_RE, ' ')
      .replaceAll(/^'+|'+$/g, '')
      .trim();
    if (!base) base = `Sheet${String(idx + 1)}`;
    base = truncateSurrogateSafe(base, 31).trim() || `Sheet${String(idx + 1)}`;

    let candidate = base;
    let suffix = 2;
    while (usedLower.has(candidate.toLowerCase())) {
      const tag = ` (${String(suffix)})`;
      candidate = `${truncateSurrogateSafe(base, 31 - tag.length).trim()}${tag}`;
      suffix += 1;
    }
    usedLower.add(candidate.toLowerCase());
    return candidate;
  });
}

function resolveRelationDisplay(
  targetRowIds: readonly string[],
  targetTableEval: RelationalTableEvaluation | undefined
): string {
  if (!targetTableEval) return targetRowIds.join(', ');
  const primaryCol =
    targetTableEval.primaryColumn ??
    targetTableEval.columns[0]?.id ??
    undefined;
  const rowMap = new Map<string, RelationalEvaluatedRow>();
  for (const r of targetTableEval.rows) rowMap.set(r.id, r);

  return targetRowIds
    .map((id) => {
      const r = rowMap.get(id);
      if (!r || !primaryCol) return id;
      const val = r.values[primaryCol];
      if (val === undefined || val === null || isFormulaError(val)) return id;
      return formatFormulaScalar(val);
    })
    .join(', ');
}

function compilePlateFormulaToExcelA1(
  formula: string,
  rowIndexOneBased: number,
  colLetterById: ReadonlyMap<string, string>,
  visibleSheetNames: ReadonlySet<string>
): string | null {
  const parsed = parseFormula(formula);
  if (!parsed.ok) return null;

  const emit = (node: FormulaAstNode): string | null => {
    switch (node.kind) {
      case 'decimal': {
        return node.value;
      }
      case 'boolean': {
        return node.value ? 'TRUE' : 'FALSE';
      }
      case 'string': {
        return `"${node.value.replaceAll('"', '""')}"`;
      }
      case 'null': {
        return '""';
      }
      case 'identifier': {
        const letter = colLetterById.get(node.name);
        if (!letter) return null;
        return `${letter}${String(rowIndexOneBased)}`;
      }
      case 'member': {
        // Support `this.properties.<col>` or `this.<col>`
        const parts: string[] = [];
        let cur: FormulaAstNode = node;
        while (cur.kind === 'member') {
          parts.unshift(cur.property);
          cur = cur.object;
        }
        if (cur.kind !== 'identifier') return null;
        parts.unshift(cur.name);
        const colName =
          parts.length === 3 && parts[0] === 'this' && parts[1] === 'properties'
            ? parts[2]
            : parts.length === 2 && parts[0] === 'this'
              ? parts[1]
              : null;
        if (!colName) return null;
        const letter = colLetterById.get(colName);
        if (!letter) return null;
        return `${letter}${String(rowIndexOneBased)}`;
      }
      case 'unary': {
        const inner = emit(node.operand);
        if (!inner) return null;
        if (node.op === '!') return `NOT(${inner})`;
        return `(${node.op}${inner})`;
      }
      case 'binary': {
        const left = emit(node.left);
        const right = emit(node.right);
        if (!left || !right) return null;
        if (node.op === '&&') return `AND(${left},${right})`;
        if (node.op === '||') return `OR(${left},${right})`;
        const opMap: Record<string, string> = {
          '!=': '<>',
          '==': '=',
        };
        const excelOp = opMap[node.op] ?? node.op;
        if (
          !['+', '-', '*', '/', '=', '<>', '<', '<=', '>', '>='].includes(
            excelOp
          )
        ) {
          return null;
        }
        return `(${left}${excelOp}${right})`;
      }
      case 'call': {
        const fn = node.name.toUpperCase();
        const mappedFn = fn === 'AVG' ? 'AVERAGE' : fn;
        if (!SAFE_EXCEL_FUNCTIONS.has(mappedFn)) return null;
        const args: string[] = [];
        for (const arg of node.args) {
          const e = emit(arg);
          if (!e) return null;
          args.push(e);
        }
        return `${mappedFn}(${args.join(',')})`;
      }
      default: {
        return null;
      }
    }
  };

  const compiled = emit(parsed.ast);
  if (!compiled) return null;
  if (!isSafeExcelFormula(compiled, visibleSheetNames)) return null;
  return compiled;
}

// Style indices in xl/styles.xml:
// 0: default text
// 1: bold header fill (executive slate / clean subtle)
// 2: zebra row text
// 3: currency ($#,##0.00)
// 4: percent (0.00%)
// 5: integer (#,##0)
// 6: decimal (#,##0.00)
// 7: ISO date (yyyy-mm-dd)
// 8: totals footer (bold + top thin / bottom double border)
// 9: quotePrefix="1" default text (neutralized string cell!)
// 10: quotePrefix="1" zebra text (neutralized string cell on zebra row!)
function buildStylesXml(stylePreset: 'clean' | 'executive'): string {
  const headerBg = stylePreset === 'executive' ? 'FF1E293B' : 'FFF1F5F9';
  const headerFg = stylePreset === 'executive' ? 'FFFFFFFF' : 'FF0F172A';
  const zebraBg = stylePreset === 'executive' ? 'FFF8FAFC' : 'FFFAFAFA';
  const totalsBg = 'FFF1F5F9';

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="5">' +
    '<numFmt numFmtId="164" formatCode="$#,##0.00"/>' +
    '<numFmt numFmtId="165" formatCode="0.00%"/>' +
    '<numFmt numFmtId="166" formatCode="#,##0"/>' +
    '<numFmt numFmtId="167" formatCode="#,##0.00"/>' +
    '<numFmt numFmtId="168" formatCode="yyyy-mm-dd"/>' +
    '</numFmts>' +
    '<fonts count="3">' +
    '<font><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
    `<font><b/><sz val="11"/><color rgb="${headerFg}"/><name val="Calibri"/></font>` +
    '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>' +
    '</fonts>' +
    // Mandatory fillId="0" none and fillId="1" gray125 before custom fills!
    '<fills count="5">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    `<fill><patternFill patternType="solid"><fgColor rgb="${headerBg}"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="${zebraBg}"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="${totalsBg}"/><bgColor indexed="64"/></patternFill></fill>` +
    '</fills>' +
    '<borders count="3">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>' +
    '<border><left/><right/><top style="thin"><color rgb="FF64748B"/></top><bottom style="double"><color rgb="FF0F172A"/></bottom><diagonal/></border>' +
    '</borders>' +
    '<cellStyleXfs count="1">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>' +
    '</cellStyleXfs>' +
    '<cellXfs count="12">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1"/>' +
    '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="167" fontId="2" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyNumberFormat="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/>' +
    '<xf numFmtId="0" fontId="0" fillId="3" borderId="0" xfId="0" applyFill="1" quotePrefix="1"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" quotePrefix="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1">' +
    '<cellStyle name="Normal" xfId="0" builtinId="0"/>' +
    '</cellStyles>' +
    '</styleSheet>'
  );
}

function isoDateToExcelSerial(isoDate: string): number | null {
  const dayNum = parseIsoDate(isoDate);
  if (dayNum === null) return null;
  // Unix day -25567 is 1900-01-01 -> serial 1; add +1 for Lotus 1900 leap bug when >= 1900-03-01
  const raw = dayNum + 25_568;
  return raw >= 60 ? raw + 1 : raw;
}

function decimalExceedsExcel15Digits(value: string): boolean {
  const significant = value
    .replace(/^-/, '')
    .replace('.', '')
    .replace(/^0+/, '')
    .replace(/0+$/, '');
  return significant.length > 15;
}

export function exportEvaluatedXlsxWorkbook(
  evaluation: RelationalEvaluation,
  workspace: RelationalWorkspaceInput,
  options?: StyledXlsxExportOptions
): StyledXlsxExportResult {
  const limits = resolveTableIoLimits(options?.limits);
  const maxExportBytes = options?.maxExportBytes ?? limits.maxExportBytes;

  if (evaluation.budgetExceeded) {
    return {
      code: 'tableio-budget-exceeded',
      message: 'Relational evaluation exceeded work budget before export.',
      ok: false,
    };
  }

  const orderedTables = workspace.tables.filter((t) =>
    options?.tableIds ? options.tableIds.includes(t.schema.id) : true
  );
  if (orderedTables.length === 0) {
    return {
      code: 'tableio-invalid-workspace',
      message: 'No tables available to export.',
      ok: false,
    };
  }

  const summarySheet = options?.summarySheet;
  const includeSummary = Boolean(summarySheet);
  const totalSheetCount = orderedTables.length + (includeSummary ? 1 : 0);
  if (totalSheetCount > limits.maxSheets) {
    return {
      code: 'tableio-sheet-limit-exceeded',
      message: `Export sheet count (${String(totalSheetCount)}) exceeds maxSheets (${String(limits.maxSheets)}).`,
      ok: false,
    };
  }

  const stylePreset = options?.stylePreset ?? 'executive';
  const freezeHeader = options?.freezeHeader ?? true;
  const autoFilter = options?.autoFilter ?? true;
  const includeTotalsRow = options?.includeTotalsRow ?? true;
  const sanitizeStrings = options?.sanitizeStrings ?? true;
  const neutralizationMode =
    options?.stringNeutralizationMode ?? 'quote-prefix';
  const formulaMode = options?.formulaMode ?? 'values-only';
  const useSharedStrings = options?.useSharedStrings ?? true;

  const rawSheetNames = orderedTables.map((t) => t.schema.name || t.schema.id);
  if (summarySheet) {
    rawSheetNames.push(summarySheet.title || 'Summary');
  }
  const safeSheetNames = sanitizeSheetNames(rawSheetNames);
  const visibleSheetNameSet = new Set(safeSheetNames);

  const sharedStringsList: string[] = [];
  const sharedStringsIndex = new Map<string, number>();

  const internSharedString = (text: string): number => {
    const existing = sharedStringsIndex.get(text);
    if (existing !== undefined) return existing;
    const idx = sharedStringsList.length;
    sharedStringsList.push(text);
    sharedStringsIndex.set(text, idx);
    return idx;
  };

  const emitStringCellXml = (
    ref: string,
    rawText: string,
    baseStyleIdx: number,
    isZebra: boolean
  ): { neutralized: boolean; xml: string } => {
    const clamped = truncateSurrogateSafe(
      stripIllegalXmlChars(rawText),
      limits.maxCellChars
    );
    const dangerous = sanitizeStrings && hasDangerousExcelLead(clamped);
    let finalText = clamped;
    let styleIdx = baseStyleIdx;

    if (dangerous) {
      if (neutralizationMode === 'apostrophe') {
        finalText = `'${clamped}`;
      } else {
        styleIdx = baseStyleIdx === 1 ? 11 : isZebra ? 10 : 9;
      }
    }

    if (useSharedStrings) {
      const ssIdx = internSharedString(finalText);
      return {
        neutralized: dangerous,
        xml: `<c r="${ref}" t="s" s="${String(styleIdx)}"><v>${String(ssIdx)}</v></c>`,
      };
    }
    const preserve =
      finalText.startsWith(' ') ||
      finalText.endsWith(' ') ||
      finalText.includes('\n')
        ? ' xml:space="preserve"'
        : '';
    return {
      neutralized: dangerous,
      xml: `<c r="${ref}" t="inlineStr" s="${String(styleIdx)}"><is><t${preserve}>${escapeXml(finalText)}</t></is></c>`,
    };
  };

  const warnings: string[] = [];
  const sheetStats: StyledXlsxSheetStats[] = [];
  const worksheetXmls: string[] = [];
  let totalCellsEmitted = 0;

  for (let ti = 0; ti < orderedTables.length; ti++) {
    const tableInput = orderedTables[ti];
    const tableEval = evaluation.tables[tableInput.schema.id];
    const sheetName = safeSheetNames[ti];
    if (!tableEval) continue;

    let visibleRows = tableEval.rows;
    const filterSpec = options?.sheetFilters?.[tableInput.schema.id];
    if (filterSpec) {
      const records = visibleRows.map((r) => {
        const props = nullProto<RecordFieldValue>();
        for (const [k, v] of Object.entries(r.values)) {
          if (BLOCKED_OBJECT_KEYS.has(k)) continue;
          if (v === null || v === undefined || isFormulaError(v)) {
            props[k] = null;
          } else if (
            typeof v === 'string' ||
            typeof v === 'boolean' ||
            isDecimalValue(v)
          ) {
            props[k] = v;
          } else {
            props[k] = v.map((item) => formatFormulaScalar(item));
          }
        }
        return {
          file: { folder: '', name: r.id, path: r.id },
          id: r.id,
          properties: props,
        };
      });
      const qRes = evaluateBasesQuery(filterSpec, records, {
        limits: { maxWorkCount: limits.maxWorkCount } as FormulaLimits,
      });
      const allowedIds = new Set(qRes.rows.map((r) => r.id));
      const rowById = new Map(visibleRows.map((r) => [r.id, r]));
      visibleRows = qRes.rows
        .map((r) => rowById.get(r.id))
        .filter((r): r is RelationalEvaluatedRow =>
          Boolean(r && allowedIds.has(r.id))
        );
    }

    const { columns } = tableEval;
    const colCount = columns.length;
    const colWidths = new Array<number>(colCount).fill(12);
    const colLetterById = new Map<string, string>();
    for (let c = 0; c < colCount; c++) {
      colLetterById.set(columns[c].id, columnIndexToExcelLetters(c));
      colWidths[c] = Math.min(48, Math.max(12, columns[c].name.length + 4));
    }

    const tableColFormats = options?.columnFormats?.[tableInput.schema.id];
    const rowsXml: string[] = [];
    let neutralizedCellCount = 0;
    let compiledFormulaCount = 0;

    // Header row (r="1")
    const headerCellsXml: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const ref = `${columnIndexToExcelLetters(c)}1`;
      const cell = emitStringCellXml(ref, columns[c].name, 1, false);
      if (cell.neutralized) neutralizedCellCount += 1;
      headerCellsXml.push(cell.xml);
    }
    rowsXml.push(`<row r="1">${headerCellsXml.join('')}</row>`);

    const numericColSums = new Map<number, bigint>();
    const numericColHasValue = new Set<number>();

    for (let r = 0; r < visibleRows.length; r++) {
      const evalRow = visibleRows[r];
      const excelRowNum = r + 2;
      const isZebra = r % 2 === 1;
      const cellsXml: string[] = [];

      for (let c = 0; c < colCount; c++) {
        totalCellsEmitted += 1;
        if (totalCellsEmitted > limits.maxCells) {
          return {
            code: 'tableio-cell-limit-exceeded',
            message: `Workbook export exceeds maxCells (${String(limits.maxCells)}).`,
            ok: false,
          };
        }

        const col = columns[c];
        const colLetter = columnIndexToExcelLetters(c);
        const ref = `${colLetter}${String(excelRowNum)}`;
        const fmt = tableColFormats?.[col.id];
        const val = evalRow.values[col.id];

        if (col.kind === 'relation') {
          const linkedIds = evalRow.links[col.id] ?? [];
          const display = resolveRelationDisplay(
            linkedIds,
            evaluation.tables[col.targetTable]
          );
          colWidths[c] = Math.min(
            48,
            Math.max(colWidths[c], display.length + 3)
          );
          const cell = emitStringCellXml(
            ref,
            display,
            isZebra ? 2 : 0,
            isZebra
          );
          if (cell.neutralized) neutralizedCellCount += 1;
          cellsXml.push(cell.xml);
          continue;
        }

        if (val === undefined || val === null) {
          continue;
        }

        if (isFormulaError(val)) {
          // Never emit non-Excel errors (#CYCLE!, #BUDGET!) as t="e"
          const cell = emitStringCellXml(
            ref,
            val.error,
            isZebra ? 2 : 0,
            isZebra
          );
          if (cell.neutralized) neutralizedCellCount += 1;
          cellsXml.push(cell.xml);
          continue;
        }

        if (typeof val === 'boolean') {
          cellsXml.push(
            `<c r="${ref}" t="b" s="${isZebra ? '2' : '0'}"><v>${val ? '1' : '0'}</v></c>`
          );
          continue;
        }

        if (col.kind === 'date' || fmt === 'date') {
          const strVal = formatFormulaScalar(val);
          const serial = isoDateToExcelSerial(strVal);
          if (serial !== null) {
            colWidths[c] = Math.max(colWidths[c], 14);
            cellsXml.push(`<c r="${ref}" s="7"><v>${String(serial)}</v></c>`);
            continue;
          }
        }

        const scaled = scalarToScaled(val);
        if (
          scaled !== null &&
          (isDecimalValue(val) || typeof val === 'number')
        ) {
          const decStr = isDecimalValue(val)
            ? val.value
            : formatScaledDecimal(scaled);

          numericColSums.set(c, (numericColSums.get(c) ?? 0n) + scaled);
          numericColHasValue.add(c);
          colWidths[c] = Math.min(
            48,
            Math.max(colWidths[c], decStr.length + 4)
          );

          if (decimalExceedsExcel15Digits(decStr)) {
            warnings.push(
              `Cell ${sheetName}!${ref} exceeded Excel 15-digit numeric precision and was exported as text.`
            );
            const cell = emitStringCellXml(
              ref,
              decStr,
              isZebra ? 2 : 0,
              isZebra
            );
            if (cell.neutralized) neutralizedCellCount += 1;
            cellsXml.push(cell.xml);
            continue;
          }

          let styleIdx = 6;
          if (fmt === 'currency') styleIdx = 3;
          else if (fmt === 'percent') styleIdx = 4;
          else if (fmt === 'integer' || !decStr.includes('.')) styleIdx = 5;

          let compiledFormula: string | null = null;
          if (formulaMode === 'compiled-formulas' && col.kind === 'formula') {
            compiledFormula = compilePlateFormulaToExcelA1(
              col.formula,
              excelRowNum,
              colLetterById,
              visibleSheetNameSet
            );
          }

          if (compiledFormula) {
            compiledFormulaCount += 1;
            cellsXml.push(
              `<c r="${ref}" s="${String(styleIdx)}"><f>${escapeXml(compiledFormula)}</f><v>${decStr}</v></c>`
            );
          } else {
            cellsXml.push(
              `<c r="${ref}" s="${String(styleIdx)}"><v>${decStr}</v></c>`
            );
          }
          continue;
        }

        const textVal = formatFormulaScalar(val);
        colWidths[c] = Math.min(48, Math.max(colWidths[c], textVal.length + 3));
        const cell = emitStringCellXml(ref, textVal, isZebra ? 2 : 0, isZebra);
        if (cell.neutralized) neutralizedCellCount += 1;
        cellsXml.push(cell.xml);
      }

      rowsXml.push(
        `<row r="${String(excelRowNum)}">${cellsXml.join('')}</row>`
      );
    }

    // Optional totals row for numeric columns.
    const lastDataRowNum = visibleRows.length + 1;
    if (
      includeTotalsRow &&
      visibleRows.length > 0 &&
      numericColHasValue.size > 0 &&
      colCount > 0
    ) {
      const totalRowNum = lastDataRowNum + 1;
      const totalCells: string[] = [];
      for (let c = 0; c < colCount; c++) {
        const letter = columnIndexToExcelLetters(c);
        const ref = `${letter}${String(totalRowNum)}`;
        if (c === 0 && !numericColHasValue.has(0)) {
          const cell = emitStringCellXml(ref, 'Total', 8, false);
          totalCells.push(cell.xml);
        } else if (numericColHasValue.has(c)) {
          const sumVal = formatScaledDecimal(numericColSums.get(c) ?? 0n);
          if (formulaMode === 'compiled-formulas') {
            const sumFormula = `SUM(${letter}2:${letter}${String(lastDataRowNum)})`;
            compiledFormulaCount += 1;
            totalCells.push(
              `<c r="${ref}" s="8"><f>${sumFormula}</f><v>${sumVal}</v></c>`
            );
          } else {
            totalCells.push(`<c r="${ref}" s="8"><v>${sumVal}</v></c>`);
          }
        }
      }
      rowsXml.push(
        `<row r="${String(totalRowNum)}">${totalCells.join('')}</row>`
      );
    }

    // Strict ECMA-376 worksheet element order: sheetViews -> cols -> sheetData -> autoFilter
    const sheetViewsXml = freezeHeader
      ? `<sheetViews><sheetView${ti === 0 ? ' tabSelected="1"' : ''} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : `<sheetViews><sheetView${ti === 0 ? ' tabSelected="1"' : ''} workbookViewId="0"/></sheetViews>`;

    const colsXml =
      colCount > 0
        ? `<cols>${colWidths
            .map(
              (w, idx) =>
                `<col min="${String(idx + 1)}" max="${String(idx + 1)}" width="${String(w)}" customWidth="1"/>`
            )
            .join('')}</cols>`
        : '';

    const autoFilterXml =
      autoFilter && colCount > 0
        ? `<autoFilter ref="A1:${columnIndexToExcelLetters(colCount - 1)}${String(lastDataRowNum)}"/>`
        : '';

    worksheetXmls.push(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${
          sheetViewsXml
        }${colsXml}<sheetData>${rowsXml.join('')}</sheetData>${
          autoFilterXml
        }</worksheet>`
    );

    sheetStats.push({
      columnCount: colCount,
      compiledFormulaCount,
      neutralizedCellCount,
      rowCount: visibleRows.length,
      sheetName,
      tableId: tableInput.schema.id,
    });
  }

  // Optional executive summary sheet derived strictly from post-redaction sheetStats.
  if (includeSummary) {
    const summaryName = safeSheetNames.at(-1) ?? 'Summary';
    const summaryRows: string[] = [];
    const header0 = emitStringCellXml('A1', 'Sheet', 1, false).xml;
    const header1 = emitStringCellXml('B1', 'Rows', 1, false).xml;
    const header2 = emitStringCellXml('C1', 'Columns', 1, false).xml;
    summaryRows.push(`<row r="1">${header0}${header1}${header2}</row>`);

    let rNum = 2;
    for (const st of sheetStats) {
      const cA = emitStringCellXml(
        `A${String(rNum)}`,
        st.sheetName,
        0,
        false
      ).xml;
      const cB = `<c r="B${String(rNum)}" s="5"><v>${String(st.rowCount)}</v></c>`;
      const cC = `<c r="C${String(rNum)}" s="5"><v>${String(st.columnCount)}</v></c>`;
      summaryRows.push(`<row r="${String(rNum)}">${cA}${cB}${cC}</row>`);
      rNum += 1;
    }

    const notes = options?.summarySheet?.notes ?? [];
    for (const note of notes) {
      const cA = emitStringCellXml(`A${String(rNum)}`, note, 0, false).xml;
      summaryRows.push(`<row r="${String(rNum)}">${cA}</row>`);
      rNum += 1;
    }

    worksheetXmls.push(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
        '<cols><col min="1" max="1" width="32" customWidth="1"/><col min="2" max="2" width="14" customWidth="1"/><col min="3" max="3" width="14" customWidth="1"/></cols>' +
        `<sheetData>${summaryRows.join('')}</sheetData>` +
        '</worksheet>'
    );

    sheetStats.push({
      columnCount: 3,
      compiledFormulaCount: 0,
      neutralizedCellCount: 0,
      rowCount: sheetStats.length,
      sheetName: summaryName,
      tableId: '__summary__',
    });
  }

  const sheetCount = worksheetXmls.length;
  const contentTypesOverrides: string[] = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
  ];
  if (useSharedStrings) {
    contentTypesOverrides.push(
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
    );
  }
  const workbookSheetsXml: string[] = [];
  const wbRelsXml: string[] = [];

  for (let i = 0; i < sheetCount; i++) {
    const num = i + 1;
    const sheetName = safeSheetNames[i];
    contentTypesOverrides.push(
      `<Override PartName="/xl/worksheets/sheet${String(num)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );
    workbookSheetsXml.push(
      `<sheet name="${escapeXml(sheetName)}" sheetId="${String(num)}" r:id="rId${String(num)}"/>`
    );
    wbRelsXml.push(
      `<Relationship Id="rId${String(num)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${String(num)}.xml"/>`
    );
  }

  const stylesRelId = sheetCount + 1;
  wbRelsXml.push(
    `<Relationship Id="rId${String(stylesRelId)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
  );
  if (useSharedStrings) {
    wbRelsXml.push(
      `<Relationship Id="rId${String(stylesRelId + 1)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>`
    );
  }

  const zipEntries: ZipArchiveEntryInput[] = [
    {
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>${contentTypesOverrides.join(
          ''
        )}</Types>`,
      name: '[Content_Types].xml',
    },
    {
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
      name: '_rels/.rels',
    },
    {
      data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${workbookSheetsXml.join('')}</sheets>` +
        '</workbook>',
      name: 'xl/workbook.xml',
    },
    {
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRelsXml.join(
          ''
        )}</Relationships>`,
      name: 'xl/_rels/workbook.xml.rels',
    },
    {
      data: buildStylesXml(stylePreset),
      name: 'xl/styles.xml',
    },
  ];

  if (useSharedStrings) {
    const siXml = sharedStringsList
      .map((str) => {
        const preserve =
          str.startsWith(' ') || str.endsWith(' ') || str.includes('\n')
            ? ' xml:space="preserve"'
            : '';
        return `<si><t${preserve}>${escapeXml(str)}</t></si>`;
      })
      .join('');
    zipEntries.push({
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${String(sharedStringsList.length)}" uniqueCount="${String(sharedStringsList.length)}">${
          siXml
        }</sst>`,
      name: 'xl/sharedStrings.xml',
    });
  }

  for (let i = 0; i < worksheetXmls.length; i++) {
    zipEntries.push({
      data: worksheetXmls[i],
      name: `xl/worksheets/sheet${String(i + 1)}.xml`,
    });
  }

  const bytes = buildTableIoZipArchive(zipEntries);
  if (bytes.byteLength > maxExportBytes) {
    return {
      code: 'tableio-export-too-large',
      message: `Exported workbook (${String(bytes.byteLength)} bytes) exceeds maxExportBytes (${String(maxExportBytes)}).`,
      ok: false,
    };
  }

  return {
    bytes,
    ok: true,
    partNames: zipEntries.map((e) => e.name),
    sheets: sheetStats,
    warnings,
  };
}

export function exportStyledXlsxWorkbook(
  workspace: RelationalWorkspaceInput,
  options?: StyledXlsxExportOptions
): StyledXlsxExportResult {
  const limits = resolveTableIoLimits(options?.limits);
  if (!isValidRelationalWorkspaceInput(workspace)) {
    return {
      code: 'tableio-invalid-workspace',
      message: 'Workspace failed relational schema validation.',
      ok: false,
    };
  }
  const evaluation = evaluateRelationalWorkspace(workspace, {
    maxRows: limits.maxRows,
    maxTables: limits.maxSheets,
    maxWorkCount: limits.maxWorkCount,
  });
  return exportEvaluatedXlsxWorkbook(evaluation, workspace, options);
}
