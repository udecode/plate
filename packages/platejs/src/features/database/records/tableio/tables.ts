import type { RelationalScalarColumnDef } from '../records/relations';
import type { DecimalValue, FormulaScalar } from '../records/scalars';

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
export type ResolvedTableIoLimits = Required<TableIoLimits>;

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

/** Runs resolve table io limits from `limits` within the edge-safe engine. */
export function resolveTableIoLimits(
  limits?: TableIoLimits
): ResolvedTableIoLimits {
  const resolved = { ...DEFAULT_TABLEIO_LIMITS };
  for (const key of Object.keys(resolved) as Array<keyof TableIoLimits>) {
    const value = limits?.[key];
    const min = key === 'minRatioCheckBytes' ? 0 : 1;
    if (typeof value === 'number' && Number.isFinite(value) && value >= min) {
      resolved[key] = Math.floor(value);
    }
  }
  return resolved;
}

export function tableIoFailure(code: TableIoErrorCode, message: string) {
  return { code, message, ok: false as const };
}
