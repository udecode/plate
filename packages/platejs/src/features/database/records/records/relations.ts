import { isRecord } from '../../../../internal/engine-kit';
import type { RecordFieldValue } from './bases-types';
import { CELL_REF_RE } from './parser';
import {
  isBlockedPropertyKey,
  type DecimalValue,
  type FormulaLimits,
  type FormulaScalar,
} from './scalars';

/** Allowed rollup agg kind values ('avg' | 'count' | 'list' | 'max' | 'min' (7 variants)) in the records formula and workbook engine. */
export type RollupAggKind =
  | 'avg'
  | 'count'
  | 'list'
  | 'max'
  | 'min'
  | 'sum'
  | 'unique';

/** Structured payload carrying `id`, `kind`, `name` for the records formula and workbook engine. */
export type RelationalScalarColumnDef = Readonly<{
  id: string;
  kind: 'boolean' | 'date' | 'number' | 'select' | 'text';
  name: string;
}>;

/** Structured payload carrying `backlinkColumn`, `id`, `kind`, `multiple`, `name`, and more for the records formula and workbook engine. */
export type RelationalRelationColumnDef = Readonly<{
  backlinkColumn?: string;
  id: string;
  kind: 'relation';
  multiple?: boolean;
  name: string;
  targetTable: string;
  twoWay?: boolean;
}>;

/** Structured payload carrying `id`, `kind`, `name`, `relationColumn`, `targetColumn` for the records formula and workbook engine. */
export type RelationalLookupColumnDef = Readonly<{
  id: string;
  kind: 'lookup';
  name: string;
  relationColumn: string;
  targetColumn: string;
}>;

/** Structured payload carrying `agg`, `filter`, `id`, `kind`, `name`, and more for the records formula and workbook engine. */
export type RelationalRollupColumnDef = Readonly<{
  agg: RollupAggKind;
  filter?: string;
  id: string;
  kind: 'rollup';
  name: string;
  relationColumn: string;
  targetColumn: string;
}>;

/** Structured payload carrying `formula`, `id`, `kind`, `name` for the records formula and workbook engine. */
export type RelationalFormulaColumnDef = Readonly<{
  formula: string;
  id: string;
  kind: 'formula';
  name: string;
}>;

/** Discriminated union of 5 relational column def shapes in the records formula and workbook engine. */
export type RelationalColumnDef =
  | RelationalFormulaColumnDef
  | RelationalLookupColumnDef
  | RelationalRelationColumnDef
  | RelationalRollupColumnDef
  | RelationalScalarColumnDef;

/** Structured payload carrying `columns`, `id`, `name`, `primaryColumn` for the records formula and workbook engine. */
export type RelationalTableSchema = Readonly<{
  columns: readonly RelationalColumnDef[];
  id: string;
  name: string;
  primaryColumn?: string;
}>;

/** Structured payload carrying `cells`, `id` for the records formula and workbook engine. */
export type RelationalRow = Readonly<{
  cells: Readonly<
    Record<string, DecimalValue | RecordFieldValue | readonly string[]>
  >;
  id: string;
}>;

/** Structured payload carrying `rows`, `schema` for the records formula and workbook engine. */
export type RelationalTableInput = Readonly<{
  rows: readonly RelationalRow[];
  schema: RelationalTableSchema;
}>;

/** Structured payload carrying `ref`, `table` for the records formula and workbook engine. */
export type RelationalNamedRange = Readonly<{
  ref: string;
  table: string;
}>;

/** Structured payload carrying `namedRanges`, `tables` for the records formula and workbook engine. */
export type RelationalWorkspaceInput = Readonly<{
  namedRanges?: Readonly<Record<string, RelationalNamedRange>>;
  tables: readonly RelationalTableInput[];
}>;

/** Structured payload carrying `columnId`, `rowId`, `tableId`, `targetRowId`, `targetTableId` for the records formula and workbook engine. */
export type RelationalOrphanLink = Readonly<{
  columnId: string;
  rowId: string;
  tableId: string;
  targetRowId: string;
  targetTableId: string;
}>;

/** Structured payload carrying `columnId`, `tableId` for the records formula and workbook engine. */
export type RelationalColumnRef = Readonly<{
  columnId: string;
  tableId: string;
}>;

/** Structured payload carrying `columnId`, `sourceColumnId`, `sourceTableId`, `targetTableId` for the records formula and workbook engine. */
export type RelationalBacklinkMeta = Readonly<{
  columnId: string;
  sourceColumnId: string;
  sourceTableId: string;
  targetTableId: string;
}>;

/** Structured payload carrying `backlinksByTable`, `dependenciesByNode`, `parseErrorsByNode`, `primaryDisplayDeps`, `unresolvedNodes` for the records formula and workbook engine. */
export type RelationalDependencyGraph = Readonly<{
  backlinksByTable: Readonly<Record<string, readonly RelationalBacklinkMeta[]>>;
  dependenciesByNode: Readonly<Record<string, readonly RelationalColumnRef[]>>;
  parseErrorsByNode: Readonly<Record<string, string>>;
  primaryDisplayDeps: Readonly<Record<string, RelationalColumnRef>>;
  unresolvedNodes: readonly string[];
}>;

/** Structured payload carrying `backlinks`, `id`, `links`, `values` for the records formula and workbook engine. */
export type RelationalEvaluatedRow = Readonly<{
  backlinks: Readonly<Record<string, readonly string[]>>;
  id: string;
  links: Readonly<Record<string, readonly string[]>>;
  values: Readonly<Record<string, FormulaScalar>>;
}>;

/** Structured payload carrying `backlinkColumns`, `columns`, `id`, `name`, `primaryColumn`, and more for the records formula and workbook engine. */
export type RelationalTableEvaluation = Readonly<{
  backlinkColumns: readonly RelationalBacklinkMeta[];
  columns: readonly RelationalColumnDef[];
  id: string;
  name: string;
  primaryColumn?: string;
  rows: readonly RelationalEvaluatedRow[];
}>;

/** Structured payload carrying `limits`, `maxDagDepth`, `maxLinksPerCell`, `maxRows`, `maxTables`, and more for the records formula and workbook engine. */
export type RelationalEvaluateOptions = Readonly<{
  limits?: FormulaLimits;
  maxDagDepth?: number;
  maxLinksPerCell?: number;
  maxRows?: number;
  maxTables?: number;
  maxWorkCount?: number;
}>;

/** Structured payload carrying `budgetExceeded`, `cycles`, `orphanLinks`, `tables`, `workCount` for the records formula and workbook engine. */
export type RelationalEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cycles: readonly string[];
  orphanLinks: readonly RelationalOrphanLink[];
  tables: Readonly<Record<string, RelationalTableEvaluation>>;
  workCount: number;
}>;

export const MAX_RELATIONAL_TABLES = 64;

export const MAX_RELATIONAL_ROWS = 10_000;

export const MAX_RELATION_LINKS_PER_CELL = 500;

export const MAX_RELATIONAL_DAG_DEPTH = 16;

export const MAX_RELATIONAL_WORK_COUNT = 50_000;

export const RESERVED_RELATIONAL_COLUMN_IDS = new Set([
  'false',
  'file',
  'formula',
  'note',
  'null',
  'this',
  'true',
  'values',
]);

const VALID_ROLLUP_AGGS = new Set<RollupAggKind>([
  'avg',
  'count',
  'list',
  'max',
  'min',
  'sum',
  'unique',
]);

/** Runs resolve backlink column id from `sourceTableId`, `col` within the records formula and workbook engine. */
export function resolveBacklinkColumnId(
  sourceTableId: string,
  col: RelationalRelationColumnDef
): string | null {
  if (col.backlinkColumn) return col.backlinkColumn;
  if (col.twoWay) return `${sourceTableId}__${col.id}`;
  return null;
}

export function isValidRelationalIdentifier(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!trimmed || trimmed !== id || trimmed.length > 128) return false;
  if (isBlockedPropertyKey(trimmed)) return false;
  if (trimmed.includes('.')) return false;
  return true;
}

export function isValidRelationalColumnId(id: unknown): id is string {
  if (!isValidRelationalIdentifier(id)) return false;
  const lower = id.toLowerCase();
  if (RESERVED_RELATIONAL_COLUMN_IDS.has(lower)) return false;
  if (CELL_REF_RE.test(id)) return false;
  return true;
}

/** Returns whether the given input satisfies the valid relational workspace input check in the records formula and workbook engine. */
export function isValidRelationalWorkspaceInput(
  value: unknown
): value is RelationalWorkspaceInput {
  if (!isRecord(value) || !Array.isArray(value.tables)) return false;
  if (value.tables.length > MAX_RELATIONAL_TABLES) return false;

  const tableIdsLower = new Set<string>();
  const tableNamesLower = new Set<string>();
  const tableIdByKey = new Map<string, string>();
  const allColIdsLower = new Set<string>();
  const explicitColsByTable = new Map<string, Set<string>>();
  const backlinkColsByTable = new Map<string, Set<string>>();
  let totalRows = 0;

  for (const table of value.tables) {
    if (!isRecord(table) || !isRecord(table.schema)) return false;
    if (!Array.isArray(table.rows)) return false;
    const { schema } = table;
    if (!isValidRelationalIdentifier(schema.id)) return false;
    if (
      typeof schema.name !== 'string' ||
      !schema.name.trim() ||
      isBlockedPropertyKey(schema.name.trim())
    ) {
      return false;
    }
    const idLower = schema.id.toLowerCase();
    const nameLower = schema.name.trim().toLowerCase();
    // Reject duplicate table IDs (case-insensitive), duplicate names, and any
    // cross-table ID/name shadowing so lookup resolution is unambiguous.
    if (
      tableIdsLower.has(idLower) ||
      tableNamesLower.has(nameLower) ||
      (tableIdByKey.has(idLower) && tableIdByKey.get(idLower) !== schema.id) ||
      (tableIdByKey.has(nameLower) && tableIdByKey.get(nameLower) !== schema.id)
    ) {
      return false;
    }
    tableIdsLower.add(idLower);
    tableNamesLower.add(nameLower);
    tableIdByKey.set(idLower, schema.id);
    tableIdByKey.set(nameLower, schema.id);

    if (!Array.isArray(schema.columns)) return false;
    const colIds = new Set<string>();
    for (const col of schema.columns) {
      if (!isRecord(col) || !isValidRelationalColumnId(col.id)) return false;
      if (typeof col.name !== 'string' || !col.name.trim()) return false;
      if (colIds.has(col.id)) return false;
      colIds.add(col.id);
      allColIdsLower.add(col.id.toLowerCase());

      if (
        col.kind === 'text' ||
        col.kind === 'number' ||
        col.kind === 'boolean' ||
        col.kind === 'date' ||
        col.kind === 'select'
      ) {
        continue;
      }
      if (col.kind === 'relation') {
        if (!isValidRelationalIdentifier(col.targetTable)) return false;
        if (
          col.backlinkColumn !== undefined &&
          !isValidRelationalColumnId(col.backlinkColumn)
        ) {
          return false;
        }
        if (col.twoWay !== undefined && typeof col.twoWay !== 'boolean') {
          return false;
        }
        if (col.multiple !== undefined && typeof col.multiple !== 'boolean') {
          return false;
        }
        continue;
      }
      if (col.kind === 'lookup') {
        if (
          !isValidRelationalColumnId(col.relationColumn) ||
          !isValidRelationalColumnId(col.targetColumn)
        ) {
          return false;
        }
        continue;
      }
      if (col.kind === 'rollup') {
        if (
          !isValidRelationalColumnId(col.relationColumn) ||
          !isValidRelationalColumnId(col.targetColumn) ||
          !VALID_ROLLUP_AGGS.has(col.agg as RollupAggKind)
        ) {
          return false;
        }
        if (col.filter !== undefined && typeof col.filter !== 'string') {
          return false;
        }
        continue;
      }
      if (col.kind === 'formula') {
        if (typeof col.formula !== 'string') return false;
        continue;
      }
      return false;
    }

    if (
      schema.primaryColumn !== undefined &&
      (!isValidRelationalColumnId(schema.primaryColumn) ||
        !colIds.has(schema.primaryColumn))
    ) {
      return false;
    }

    explicitColsByTable.set(schema.id, colIds);
    backlinkColsByTable.set(schema.id, new Set());

    totalRows += table.rows.length;
    if (totalRows > MAX_RELATIONAL_ROWS) return false;
    const rowIds = new Set<string>();
    for (const row of table.rows) {
      if (!isRecord(row) || !isValidRelationalIdentifier(row.id)) {
        return false;
      }
      if (rowIds.has(row.id)) return false;
      rowIds.add(row.id);
      if (!isRecord(row.cells)) return false;
      for (const cellKey of Object.keys(row.cells)) {
        if (isBlockedPropertyKey(cellKey)) return false;
      }
    }
  }

  // Validate back-link collisions across all relation columns using canonical target table IDs.
  for (const table of value.tables) {
    const { schema } = table as RelationalTableInput;
    for (const col of schema.columns) {
      if (col.kind !== 'relation') continue;
      const backlinkId = resolveBacklinkColumnId(schema.id, col);
      if (!backlinkId) continue;
      if (!isValidRelationalColumnId(backlinkId)) return false;
      const canonicalTargetId =
        tableIdByKey.get(col.targetTable.toLowerCase()) ?? col.targetTable;
      if (canonicalTargetId === schema.id && backlinkId === col.id) {
        return false;
      }
      const targetExplicit = explicitColsByTable.get(canonicalTargetId);
      if (targetExplicit?.has(backlinkId)) return false;
      const targetBacklinks = backlinkColsByTable.get(canonicalTargetId);
      if (targetBacklinks) {
        if (targetBacklinks.has(backlinkId)) return false;
        targetBacklinks.add(backlinkId);
      }
      allColIdsLower.add(backlinkId.toLowerCase());
    }
  }

  if (value.namedRanges !== undefined) {
    if (!isRecord(value.namedRanges)) return false;
    for (const [k, v] of Object.entries(value.namedRanges)) {
      if (
        !isValidRelationalColumnId(k) ||
        allColIdsLower.has(k.toLowerCase()) ||
        !isRecord(v) ||
        !isValidRelationalIdentifier(v.table) ||
        !isValidRelationalColumnId(v.ref)
      ) {
        return false;
      }
    }
  }

  return true;
}

export function normalizeLinkCellIds(
  raw: unknown,
  maxLinks: number
): readonly string[] {
  const rawList: string[] = [];
  if (typeof raw === 'string' && raw.trim()) {
    rawList.push(raw.trim());
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) {
        rawList.push(item.trim());
      }
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of rawList) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= maxLinks) break;
    }
  }
  return out;
}
