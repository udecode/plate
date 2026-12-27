import { canonicalJson, bytesToHex } from '../../../../internal/engine-kit';
import {
  isValidRelationalWorkspaceInput,
  type RelationalColumnDef,
  type RelationalRow,
  type RelationalScalarColumnDef,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
} from '../records/relations';
import {
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  parseDecimalToScaled,
  type DecimalValue,
  type FormulaScalar,
} from '../records/scalars';
import {
  BLOCKED_OBJECT_KEYS,
  isValidTableIoColumnId,
  makeOpaqueRowId,
} from './columns';
import { UTF8_ENCODER, nullProto, toArrayBuffer } from './encoding';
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
  type TableIoErrorCode,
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

async function sha256Hex(text: string): Promise<string> {
  const bytes = UTF8_ENCODER.encode(text);
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(bytes));
  return bytesToHex(new Uint8Array(digest));
}

/** Computes deterministic table merge plan digest from `existingTable`, `plan` in the edge-safe engine. */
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

/** Runs apply table merge from `existingTable`, `plan`, `options` within the edge-safe engine. */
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
    return tableIoFailure(
      'tableio-stale-base',
      'Existing table changed since dry-run preview was generated.'
    );
  }
  if (!options?.allowBlocked) {
    if (plan.blockedReason) {
      return tableIoFailure('tableio-merge-blocked', plan.blockedReason);
    }
    if (plan.summary.conflicts > 0 || plan.summary.errors > 0) {
      return tableIoFailure(
        'tableio-merge-blocked',
        `Merge blocked by ${String(plan.summary.conflicts)} conflict(s) and ${String(plan.summary.errors)} error(s).`
      );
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

/** Runs plan table merge from `existingTable`, `sourceTable`, `options` within the edge-safe engine. */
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

  const allocateNewRowId = (rowIndex: number): string => {
    if (options.generateRowId) {
      for (let attempt = 0; attempt < 32; attempt += 1) {
        const candidate = options.generateRowId(rowIndex);
        if (candidate && !usedRowIds.has(candidate)) {
          usedRowIds.add(candidate);
          return candidate;
        }
      }
    }
    return makeOpaqueRowId(
      options.idPrefix ?? existingTable.schema.id,
      rowIndex,
      usedRowIds
    );
  };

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
        targetRowId: allocateNewRowId(i),
      });
      continue;
    }

    if (mode === 'append' || (mode === 'replace' && !pkMapping)) {
      const newId = allocateNewRowId(i);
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
      const newId = allocateNewRowId(i);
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
