import {
  type DecimalValue,
  formatFormulaScalar,
  type FormulaAstNode,
  type FormulaScalar,
  isDecimalValue,
  isFormulaError,
} from '../records/records-01';
import { parseFormula } from '../records/records-02';
import type { RelationalScalarColumnDef } from '../records/records-08';
import {
  isValidRelationalWorkspaceInput,
  type RelationalColumnDef,
  type RelationalEvaluatedRow,
  type RelationalRow,
  type RelationalTableEvaluation,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
} from '../records/records-09';
import { parseIsoDate } from '../records/records-12';
import {
  isValidTableIoColumnId,
  makeOpaqueRowId,
  nullProto,
  resolveTableIoLimits,
  SAFE_EXCEL_FUNCTIONS,
  type TableIoColumnMapping,
  type TableIoParsedTable,
  type TableMergeCellChange,
  type TableMergeDiffPlan,
  type TableMergePlanOptions,
  type TableMergeRowDiff,
} from './tableio-01';
import { stripIllegalXmlChars } from './tableio-02';
import { isSafeExcelFormula } from './tableio-03';
import { suggestColumnMappings } from './tableio-04';
import {
  applyTableMerge,
  canonicalizeKeyValue,
  cellValuesEqual,
  coerceValueForColumn,
} from './tableio-06';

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

// Multi-Sheet Styled `.xlsx` Exporter (ECMA-376, zero-oracle safe)

const SHEET_INVALID_CHARS_RE = /[:\\/?*[\]]/g;

export function truncateSurrogateSafe(str: string, maxUnits: number): string {
  if (str.length <= maxUnits) return str;
  let end = maxUnits;
  const last = str.charCodeAt(end - 1);
  if (last >= 0xd8_00 && last <= 0xdb_ff) {
    end -= 1;
  }
  return str.slice(0, end);
}

export function sanitizeSheetNames(rawNames: readonly string[]): string[] {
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

export function resolveRelationDisplay(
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

export function compilePlateFormulaToExcelA1(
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
export function buildStylesXml(stylePreset: 'clean' | 'executive'): string {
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

export function isoDateToExcelSerial(isoDate: string): number | null {
  const dayNum = parseIsoDate(isoDate);
  if (dayNum === null) return null;
  // Unix day -25567 is 1900-01-01 -> serial 1; add +1 for Lotus 1900 leap bug when >= 1900-03-01
  const raw = dayNum + 25_568;
  return raw >= 60 ? raw + 1 : raw;
}

export function decimalExceedsExcel15Digits(value: string): boolean {
  const significant = value
    .replace(/^-/, '')
    .replace('.', '')
    .replace(/^0+/, '')
    .replace(/0+$/, '');
  return significant.length > 15;
}
