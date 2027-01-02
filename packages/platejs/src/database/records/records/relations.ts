import { isRecord } from '../../../internal/engine-kit';
import type { RecordFieldValue } from './bases-types';
import {
  isDistinct,
  isFlag,
  isOneOf,
  isText,
  listOf,
  mapOf,
  optional,
  shapeOf,
  type Check,
} from './checks';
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

const SCALAR_KINDS = new Set(['boolean', 'date', 'number', 'select', 'text']);
const ROLLUP_KINDS = ['avg', 'count', 'list', 'max', 'min', 'sum', 'unique'];
/** Whether the cells of a column hold what people typed, and not what the engine computes. */
export const isScalarColumn = (
  column: RelationalColumnDef
): column is RelationalScalarColumnDef => SCALAR_KINDS.has(column.kind);

/** Runs resolve backlink column id from `sourceTableId`, `col` within the records formula and workbook engine. */
export function resolveBacklinkColumnId(
  sourceTableId: string,
  col: RelationalRelationColumnDef
): string | null {
  const preset = col.twoWay ? `${sourceTableId}__${col.id}` : null;
  return col.backlinkColumn || preset;
}

export const isValidRelationalIdentifier = (id: unknown): id is string =>
  typeof id === 'string' &&
  id !== '' &&
  id.trim() === id &&
  id.length <= 128 &&
  !id.includes('.') &&
  !isBlockedPropertyKey(id);

export const isValidRelationalColumnId = (id: unknown): id is string =>
  isValidRelationalIdentifier(id) &&
  !RESERVED_RELATIONAL_COLUMN_IDS.has(id.toLowerCase()) &&
  !CELL_REF_RE.test(id);

/** A name that people read. */
export const isLabel = (name: unknown): name is string =>
  typeof name === 'string' &&
  name.trim() !== '' &&
  !isBlockedPropertyKey(name.trim());

/** Takes the names of a table or sheet. False when another one has one of them, because a formula could mean either. */
export function claimNames(
  owners: Map<string, string>,
  id: string,
  names: readonly string[]
): boolean {
  if (owners.has(id.toLowerCase())) return false;
  return [id, ...names].every((name) => {
    const key = name.trim().toLowerCase();
    const owner = owners.get(key) ?? id;
    owners.set(key, owner);
    return owner === id;
  });
}

function workspaceShape(): Check {
  const linked = {
    relationColumn: isValidRelationalColumnId,
    targetColumn: isValidRelationalColumnId,
  };
  /** What a column of each kind has on top of its id and name. */
  const kinds = new Map([
    ['formula', shapeOf({ formula: isText })],
    ['lookup', shapeOf(linked)],
    [
      'relation',
      shapeOf({
        backlinkColumn: optional(isValidRelationalColumnId),
        multiple: optional(isFlag),
        targetTable: isValidRelationalIdentifier,
        twoWay: optional(isFlag),
      }),
    ],
    [
      'rollup',
      shapeOf({
        ...linked,
        agg: isOneOf(ROLLUP_KINDS),
        filter: optional(isText),
      }),
    ],
  ]);
  const isColumn: Check = (column) =>
    isRecord(column) &&
    isValidRelationalColumnId(column.id) &&
    isText(column.name) &&
    column.name.trim() !== '' &&
    isText(column.kind) &&
    (SCALAR_KINDS.has(column.kind) || !!kinds.get(column.kind)?.(column));
  const isRow = shapeOf({
    cells: mapOf(
      (key) => !isBlockedPropertyKey(key as string),
      () => true
    ),
    id: isValidRelationalIdentifier,
  });
  const isTable = shapeOf({
    rows: listOf(isRow, MAX_RELATIONAL_ROWS),
    schema: shapeOf({
      columns: listOf(isColumn),
      id: isValidRelationalIdentifier,
      name: isLabel,
    }),
  });
  return shapeOf({ tables: listOf(isTable, MAX_RELATIONAL_TABLES) });
}

/** Returns whether the given input satisfies the valid relational workspace input check in the records formula and workbook engine. */
export function isValidRelationalWorkspaceInput(
  value: unknown
): value is RelationalWorkspaceInput {
  if (!workspaceShape()(value)) return false;
  const { namedRanges, tables } = value as RelationalWorkspaceInput;
  const rowCount = tables.reduce((sum, { rows }) => sum + rows.length, 0);
  if (rowCount > MAX_RELATIONAL_ROWS) return false;
  const owners = new Map<string, string>();
  const columns = new Map<string, Set<string>>();
  for (const { rows, schema } of tables) {
    const { columns: own, primaryColumn } = schema;
    const hasPrimary =
      primaryColumn === undefined || own.some(({ id }) => id === primaryColumn);
    if (!hasPrimary || !isDistinct(own, 'id') || !isDistinct(rows, 'id')) {
      return false;
    }
    if (!claimNames(owners, schema.id, [schema.name])) return false;
    columns.set(schema.id, new Set(schema.columns.map(({ id }) => id)));
  }
  // A back-link is one more column of the table that the relation points to.
  for (const { schema } of tables) {
    for (const col of schema.columns) {
      const backlink =
        col.kind === 'relation' && resolveBacklinkColumnId(schema.id, col);
      if (!backlink || col.kind !== 'relation') continue;
      if (!isValidRelationalColumnId(backlink)) return false;
      const target = owners.get(col.targetTable.toLowerCase());
      const taken = columns.get(target ?? '') ?? new Set<string>();
      if (taken.has(backlink)) return false;
      columns.set(target ?? ` ${col.targetTable}`, taken.add(backlink));
    }
  }
  const names = new Set(
    [...columns.values()].flatMap((ids) =>
      Array.from(ids, (id) => id.toLowerCase())
    )
  );
  const isFreeName: Check = (name) =>
    isValidRelationalColumnId(name) && !names.has(name.toLowerCase());
  const isRange = shapeOf({
    ref: isValidRelationalColumnId,
    table: isValidRelationalIdentifier,
  });
  return optional(mapOf(isFreeName, isRange))(namedRanges);
}

/** The ids of the rows in a relation cell, each one once. */
export function normalizeLinkCellIds(
  raw: unknown,
  maxLinks: number
): readonly string[] {
  const ids = (Array.isArray(raw) ? raw : [raw]).flatMap((id: unknown) =>
    typeof id === 'string' && id.trim() ? [id.trim()] : []
  );
  return [...new Set(ids)].slice(0, maxLinks);
}
