import { sha256HexSync } from '../../../internal/edge-crypto';
import { canonicalJson, isReserved } from '../../../internal/engine-kit';
import {
  isScalarColumn,
  isValidRelationalWorkspaceInput,
  type RelationalRow,
  type RelationalScalarColumnDef,
  type RelationalTableInput,
  type RelationalTableSchema,
  type RelationalWorkspaceInput,
} from '../records/relations';
import {
  formatFormulaScalar,
  isDecimalValue,
  parseDecimalToScaled,
  type FormulaScalar,
} from '../records/scalars';
import { isValidTableIoColumnId, makeOpaqueRowId } from './columns';
import {
  parseBooleanString,
  parseFormattedNumberString,
  parseStrictIsoDateString,
  suggestColumnMappings,
} from './inference';
import {
  resolveTableIoLimits,
  tableIoFailure,
  type TableIoColumnMapping,
  type TableIoFailure,
  type TableIoLimits,
  type TableIoParsedTable,
} from './tables';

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
  after: FormulaScalar;
  before: FormulaScalar | undefined;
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
  | TableIoFailure
  | Readonly<{
      appliedLinks: Readonly<
        Record<string, Readonly<Record<string, readonly string[]>>>
      >;
      ok: true;
      table: RelationalTableInput;
    }>;

// Merge with CSV (Primary-Key Upsert + Dry-Run Diff + Digest + Apply)

type ScalarKind = RelationalScalarColumnDef['kind'];
const isBlank = (value: FormulaScalar | undefined) =>
  value === null || value === undefined || value === '';

/** The value that a column of this kind stores, or why it cannot. */
function coerceCell(
  display: string,
  raw: FormulaScalar | undefined,
  kind: ScalarKind,
  decimalComma: boolean
): Readonly<{ reason: string } | { value: FormulaScalar }> {
  switch (kind) {
    case 'boolean': {
      const value =
        typeof raw === 'boolean' ? raw : parseBooleanString(display);
      return value === null ? { reason: 'Invalid boolean value.' } : { value };
    }
    case 'date': {
      const value = parseStrictIsoDateString(display);
      return value ? { value } : { reason: 'Invalid ISO date value.' };
    }
    case 'number': {
      if (isDecimalValue(raw)) return { value: raw };
      const number = parseFormattedNumberString(display, decimalComma);
      return number
        ? { value: { kind: 'decimal', value: number.value } }
        : { reason: 'Invalid numeric value.' };
    }
    case 'select': {
      return { value: Array.isArray(raw) ? raw : display.trim() };
    }
    default: {
      return { value: display };
    }
  }
}

/** One text for all spellings of a key, or null for a cell that cannot be a key. */
function keyOf(
  value: FormulaScalar | undefined,
  kind: ScalarKind,
  matchMode: TableMergePlanOptions['primaryKeyMatch']
): string | null {
  if (value === null || value === undefined) return null;
  const text = formatFormulaScalar(value);
  switch (kind) {
    case 'boolean': {
      const isText = typeof value === 'string' || typeof value === 'boolean';
      const flag = isText ? parseBooleanString(text) : null;
      return flag === null ? null : `bool:${flag}`;
    }
    case 'date': {
      const date = parseStrictIsoDateString(text);
      return date && `date:${date}`;
    }
    case 'number': {
      const scaled = isDecimalValue(value)
        ? parseDecimalToScaled(value.value)
        : typeof value === 'string'
          ? parseFormattedNumberString(value)?.scaled
          : null;
      return typeof scaled === 'bigint' ? `num:${scaled}` : null;
    }
    default: {
      if (!text.trim()) return null;
      return `str:${matchMode === 'exact' ? text : text.trim().toLowerCase()}`;
    }
  }
}

function isSameCell(
  a: FormulaScalar | undefined,
  b: FormulaScalar | undefined
): boolean {
  if (isBlank(a) && isBlank(b)) return true;
  if (isDecimalValue(a) && isDecimalValue(b)) {
    const scaled = parseDecimalToScaled(a.value);
    return scaled === null
      ? a.value === b.value
      : scaled === parseDecimalToScaled(b.value);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => item === b[i]);
  }
  return a === b;
}

/** Computes deterministic table merge plan digest from `existingTable`, `plan` in the edge-safe engine. */
export function computeTableMergePlanDigest(
  existingTable: RelationalTableInput,
  plan: TableMergeDiffPlan
): Promise<TableMergePlanDigests> {
  const { entries, mappings, mode, newColumns } = plan;
  const baseSha256 = sha256HexSync(canonicalJson(existingTable));
  const planSha256 = sha256HexSync(
    canonicalJson({
      baseSha256,
      entries,
      mappings,
      mode,
      newColumns,
      primaryKeyColumnId: plan.primaryKeyColumnId ?? null,
    })
  );
  return Promise.resolve({ baseSha256, planSha256 });
}

/** Runs apply table merge from `existingTable`, `plan`, `options` within the edge-safe engine. */
export function applyTableMerge(
  existingTable: RelationalTableInput,
  plan: TableMergeDiffPlan,
  options: ApplyTableMergeOptions = {}
): TableMergeApplyResult {
  const { expectedBaseSha256, observedBaseSha256 } = options;
  if (
    expectedBaseSha256 &&
    observedBaseSha256 &&
    expectedBaseSha256 !== observedBaseSha256
  ) {
    return tableIoFailure(
      'tableio-stale-base',
      'Existing table changed since dry-run preview was generated.'
    );
  }
  const { conflicts, errors } = plan.summary;
  const blockedReason =
    plan.blockedReason ??
    (conflicts || errors
      ? `Merge blocked by ${conflicts} conflict(s) and ${errors} error(s).`
      : undefined);
  if (blockedReason && !options.allowBlocked) {
    return tableIoFailure('tableio-merge-blocked', blockedReason);
  }

  const change = (
    { changes, targetRowId }: TableMergeRowDiff,
    from: RelationalRow['cells'] = {}
  ): RelationalRow => {
    const cells = Object.create(null);
    for (const [key, value] of Object.entries(from)) {
      if (!isReserved(key)) cells[key] = value;
    }
    for (const { after, columnId } of changes) cells[columnId] = after;
    return { cells, id: targetRowId };
  };
  const byRow = new Map(
    plan.entries.map((entry) => [`${entry.action}:${entry.targetRowId}`, entry])
  );
  const kept = existingTable.rows.flatMap((row) => {
    if (byRow.has(`delete:${row.id}`)) return [];
    const update = byRow.get(`update:${row.id}`);
    return update ? change(update, row.cells) : row;
  });
  const created = plan.entries.filter(({ action }) => action === 'create');
  const { schema } = existingTable;
  return {
    appliedLinks: Object.create(null),
    ok: true,
    table: {
      rows: [...kept, ...created.map((entry) => change(entry))],
      schema: { ...schema, columns: [...schema.columns, ...plan.newColumns] },
    },
  };
}

/** Which columns the merge writes and which it adds. `blockedReason` is the first thing that is wrong with the mappings. */
function resolveMappings(
  { columns }: RelationalTableSchema,
  mappings: readonly TableIoColumnMapping[],
  createMissingColumns: boolean
) {
  const active: TableIoColumnMapping[] = [];
  const newColumns: RelationalScalarColumnDef[] = [];
  const seen = new Set<string>();
  let blockedReason: string | undefined;
  for (const mapping of mappings) {
    const { skip, sourceHeader, targetColumnId, targetKind } = mapping;
    if (skip) continue;
    const key = targetColumnId.toLowerCase();
    const column = columns.find(({ id }) => id === targetColumnId);
    const problem = !isValidTableIoColumnId(targetColumnId)
      ? 'Invalid target column ID'
      : seen.has(key)
        ? 'Duplicate target column mapping'
        : column && !isScalarColumn(column)
          ? 'Cannot map import column into computed/relation column'
          : !column && !createMissingColumns
            ? 'Schema creation disabled; unknown target column'
            : undefined;
    if (isValidTableIoColumnId(targetColumnId)) seen.add(key);
    if (problem) {
      blockedReason ??= `${problem}: ${targetColumnId}`;
    } else if (column && isScalarColumn(column)) {
      active.push({ ...mapping, targetKind: column.kind });
    } else {
      const name = mapping.targetLabel?.trim() || sourceHeader;
      newColumns.push({ id: targetColumnId, kind: targetKind, name });
      active.push(mapping);
    }
  }
  return { active, blockedReason, newColumns };
}

const UNCHANGED = 'No mapped cell values changed.';

/** Runs plan table merge from `existingTable`, `sourceTable`, `options` within the edge-safe engine. */
export function planTableMerge(
  existingTable: RelationalTableInput,
  sourceTable: TableIoParsedTable,
  options: TableMergePlanOptions
): TableMergeDiffPlan {
  const limits = resolveTableIoLimits(options.limits);
  const { mode, primaryKeyColumnId: keyColumnId } = options;
  const { schema } = existingTable;
  const duplicates = options.duplicateSourceKeyPolicy ?? 'conflict';
  const warnings = [...sourceTable.warnings];
  const { active, newColumns, ...resolved } = resolveMappings(
    schema,
    options.columnMappings ??
      suggestColumnMappings(sourceTable.inferredColumns, schema),
    options.createMissingColumns ?? true
  );
  let { blockedReason } = resolved;
  const keyMapping = active.find((m) => m.targetColumnId === keyColumnId);
  if (mode === 'upsert' && !keyMapping) {
    blockedReason ??= 'Upsert mode requires a mapped primaryKeyColumnId.';
  }
  const keyColumn = schema.columns.find(({ id }) => id === keyColumnId);
  const keyKind =
    keyMapping?.targetKind ??
    (keyColumn && isScalarColumn(keyColumn) ? keyColumn.kind : 'text');
  const keyCellOf = (cells: RelationalRow['cells']) =>
    keyColumnId && Object.hasOwn(cells, keyColumnId)
      ? cells[keyColumnId]
      : undefined;

  const usedRowIds = new Set<string>();
  const rowsByKey = new Map<string, RelationalRow[]>();
  for (const row of existingTable.rows) {
    usedRowIds.add(row.id);
    const key = keyOf(keyCellOf(row.cells), keyKind, options.primaryKeyMatch);
    if (key === null) continue;
    const rows = rowsByKey.get(key);
    if (rows) rows.push(row);
    else rowsByKey.set(key, [row]);
  }
  const newRowId = (index: number): string => {
    for (let attempt = 0; options.generateRowId && attempt < 32; attempt += 1) {
      const id = options.generateRowId(index);
      if (!id || usedRowIds.has(id)) continue;
      usedRowIds.add(id);
      return id;
    }
    return makeOpaqueRowId(options.idPrefix ?? schema.id, index, usedRowIds);
  };

  const readRow = (index: number) => {
    const cells = new Map<string, FormulaScalar>();
    const problems: string[] = [];
    const row = sourceTable.rows[index];
    const raws = sourceTable.rawCells?.[index] ?? {};
    for (const { sourceHeader, targetColumnId, targetKind } of active) {
      if (sourceTable.rowMissingHeaders?.[index]?.has(sourceHeader)) continue;
      const own = (from: object) => Object.hasOwn(from, sourceHeader);
      const display = own(row) ? row[sourceHeader] : '';
      const raw = own(raws) ? raws[sourceHeader] : undefined;
      if (!display.trim() && isBlank(raw)) {
        if (options.emptyCellPolicy === 'clear') {
          cells.set(targetColumnId, null);
        }
        continue;
      }
      const isSemicolon = sourceTable.delimiter === ';';
      const cell = coerceCell(display, raw, targetKind, isSemicolon);
      if ('value' in cell) {
        cells.set(targetColumnId, cell.value);
        continue;
      }
      problems.push(`${targetColumnId}: ${cell.reason}`);
      if (options.coercionMode !== 'strict') {
        warnings.push(
          `Row ${index + 1} column "${targetColumnId}": ${cell.reason}`
        );
      }
    }
    return { cells, problems };
  };

  const entries: TableMergeRowDiff[] = [];
  const firstByKey = new Map<string, number>();
  const matchedIds = new Set<string>();
  const planRow = (
    index: number
  ): Omit<TableMergeRowDiff, 'sourceRowIndex'> => {
    const { cells, problems } = readRow(index);
    if (problems.length) {
      const reason = problems.join('; ');
      const targetRowId = newRowId(index);
      return { action: 'error', changes: [], reason, targetRowId };
    }
    const changesTo = (row?: RelationalRow): TableMergeCellChange[] =>
      Array.from(cells, ([columnId, after]) => ({
        after,
        before:
          row && Object.hasOwn(row.cells, columnId)
            ? row.cells[columnId]
            : undefined,
        columnId,
      }));
    const create = () => ({
      action: 'create' as const,
      changes: changesTo(),
      targetRowId: newRowId(index),
    });
    if (mode === 'append' || (mode === 'replace' && !keyMapping)) {
      return create();
    }
    const keyCell = cells.get(keyColumnId ?? '') ?? null;
    const primaryKeyValue = formatFormulaScalar(keyCell);
    const refuseRow = (
      action: 'conflict' | 'skip',
      reason: string,
      targetRowId = ''
    ) => ({ action, changes: [], primaryKeyValue, reason, targetRowId });
    const key = keyOf(keyCell, keyKind, options.primaryKeyMatch);
    if (key === null) {
      return {
        ...refuseRow('conflict', 'Missing or empty primary key value.'),
        primaryKeyValue: '',
      };
    }
    const first = firstByKey.get(key);
    if (first !== undefined) {
      if (duplicates === 'conflict') {
        return refuseRow(
          'conflict',
          `Duplicate primary key in source (first seen at row ${first + 1}).`
        );
      }
      if (duplicates === 'first-wins') {
        return refuseRow('skip', 'Duplicate source key skipped (first-wins).');
      }
      entries[first] = {
        ...entries[first],
        action: 'skip',
        changes: [],
        reason: 'Superseded by later source row (last-wins).',
      };
    }
    firstByKey.set(key, index);
    const [row, ...others] = rowsByKey.get(key) ?? [];
    if (!row) return { ...create(), primaryKeyValue };
    if (others.length) {
      return refuseRow(
        'conflict',
        `Ambiguous primary key matches ${others.length + 1} existing rows.`,
        row.id
      );
    }
    matchedIds.add(row.id);
    const changes = changesTo(row).filter(
      ({ after, before }) => !isSameCell(before, after)
    );
    return changes.length
      ? { action: 'update', changes, primaryKeyValue, targetRowId: row.id }
      : refuseRow('skip', UNCHANGED, row.id);
  };
  for (let index = 0; index < sourceTable.rows.length; index += 1) {
    entries.push({ ...planRow(index), sourceRowIndex: index });
  }
  for (const { cells, id } of mode === 'replace' ? existingTable.rows : []) {
    if (matchedIds.has(id)) continue;
    const keyCell = keyCellOf(cells);
    const hasKey = keyCell !== null && keyCell !== undefined;
    entries.push({
      action: 'delete',
      changes: [],
      ...(hasKey && { primaryKeyValue: formatFormulaScalar(keyCell) }),
      reason: 'Unmatched existing row removed by replace mode.',
      sourceRowIndex: -1,
      targetRowId: id,
    });
  }

  const count = (action: TableMergeRowAction) =>
    entries.filter((entry) => entry.action === action).length;
  const summary: TableMergeDiffSummary = {
    conflicts: count('conflict'),
    creates: count('create'),
    deletes: count('delete'),
    errors: count('error'),
    skips: count('skip'),
    totalSourceRows: sourceTable.rows.length,
    unchanged: entries.filter(({ reason }) => reason === UNCHANGED).length,
    updates: count('update'),
  };
  const rowCount =
    existingTable.rows.length + summary.creates - summary.deletes;
  if (rowCount > limits.maxRows) {
    blockedReason ??= `Post-merge row count (${rowCount}) exceeds maxRows (${limits.maxRows}).`;
  }
  const columnCount = schema.columns.length + newColumns.length;
  if (columnCount > limits.maxColumns) {
    blockedReason ??= `Post-merge column count (${columnCount}) exceeds maxColumns (${limits.maxColumns}).`;
  }
  const plan: TableMergeDiffPlan = {
    entries,
    mappings: active,
    mode,
    newColumns,
    ...(keyColumnId && { primaryKeyColumnId: keyColumnId }),
    summary,
    warnings,
  };
  if (!blockedReason) {
    // A table that the records engine would refuse must not leave the dry run.
    const applied = applyTableMerge(existingTable, plan);
    const workspace = options.workspace ?? { tables: [existingTable] };
    const isValid =
      !applied.ok ||
      isValidRelationalWorkspaceInput({
        ...workspace,
        tables: workspace.tables.map((table) =>
          table.schema.id === schema.id ? applied.table : table
        ),
      });
    if (!isValid) {
      blockedReason =
        'Post-merge table violates relational workspace schema constraints.';
    }
  }
  return blockedReason ? { blockedReason, ...plan } : plan;
}
