import {
  addScaled,
  BudgetError,
  divScaled,
  formatScaledDecimal,
  type FormulaErrorValue,
  type FormulaParseResult,
  type FormulaScalar,
  isBlockedPropertyKey,
  isFormulaError,
  type LedgerCellResult,
  normalizeCanonicalScalar,
  scalarToScaled,
  SCALE_FACTOR,
} from './records-01';
import { parseFormula, toBoolean } from './records-02';
import { type RawGridCell, scalarTypeTagKey } from './records-03';
import { evaluateFormulaAst } from './records-05';
import { isPlainObj } from './records-07';
import { isValidLedgerTableNode, type RollupAggKind } from './records-08';
import {
  extractRelationalDependencies,
  findCycleAndDepthInfo,
  isValidRelationalColumnId,
  isValidRelationalIdentifier,
  MAX_RELATION_LINKS_PER_CELL,
  MAX_RELATIONAL_DAG_DEPTH,
  MAX_RELATIONAL_ROWS,
  MAX_RELATIONAL_TABLES,
  MAX_RELATIONAL_WORK_COUNT,
  MAX_WORKBOOK_SHEETS,
  normalizeLinkCellIds,
  type RelationalBacklinkMeta,
  type RelationalColumnDef,
  type RelationalEvaluatedRow,
  type RelationalEvaluateOptions,
  type RelationalEvaluation,
  type RelationalNamedRange,
  relationalNodeKey,
  type RelationalOrphanLink,
  type RelationalTableEvaluation,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
  resolveBacklinkColumnId,
  type WorkbookInput,
} from './records-09';

/** Evaluates relational workspace from `input`, `options` deterministically in the records formula and workbook engine. */
export function evaluateRelationalWorkspace(
  input: RelationalWorkspaceInput,
  options?: RelationalEvaluateOptions
): RelationalEvaluation {
  const maxTables = options?.maxTables ?? MAX_RELATIONAL_TABLES;
  const maxRows = options?.maxRows ?? MAX_RELATIONAL_ROWS;
  const maxLinksPerCell =
    options?.maxLinksPerCell ?? MAX_RELATION_LINKS_PER_CELL;
  const maxDagDepth = options?.maxDagDepth ?? MAX_RELATIONAL_DAG_DEPTH;
  const maxWorkCount = options?.maxWorkCount ?? MAX_RELATIONAL_WORK_COUNT;

  let workCount = 0;
  let budgetExceeded = false;
  const charge = (delta = 1): boolean => {
    workCount += delta;
    if (workCount > maxWorkCount) {
      budgetExceeded = true;
      return false;
    }
    return true;
  };

  if (input.tables.length > maxTables) {
    return {
      budgetExceeded: true,
      cycles: [],
      orphanLinks: [],
      tables: Object.create(null),
      workCount: 0,
    };
  }
  let totalRowCount = 0;
  for (const t of input.tables) totalRowCount += t.rows.length;
  if (totalRowCount > maxRows) {
    return {
      budgetExceeded: true,
      cycles: [],
      orphanLinks: [],
      tables: Object.create(null),
      workCount: 0,
    };
  }

  const depGraph = extractRelationalDependencies(input, options?.limits);
  const tableByKey = new Map<string, RelationalTableInput>();
  const rowIndexByTable = new Map<string, Map<string, number>>();
  const colDefByKey = new Map<string, RelationalColumnDef>();
  const backlinkByKey = new Map<string, RelationalBacklinkMeta>();
  const allNodeKeys: string[] = [];

  for (const table of input.tables) {
    tableByKey.set(table.schema.id, table);
    tableByKey.set(table.schema.id.toLowerCase(), table);
    tableByKey.set(table.schema.name.trim().toLowerCase(), table);
    const idxMap = new Map<string, number>();
    for (let i = 0; i < table.rows.length; i += 1) {
      idxMap.set(table.rows[i].id, i);
    }
    rowIndexByTable.set(table.schema.id, idxMap);
    for (const col of table.schema.columns) {
      const k = relationalNodeKey(table.schema.id, col.id);
      colDefByKey.set(k, col);
      allNodeKeys.push(k);
    }
    for (const bl of depGraph.backlinksByTable[table.schema.id] ?? []) {
      const k = relationalNodeKey(table.schema.id, bl.columnId);
      backlinkByKey.set(k, bl);
      allNodeKeys.push(k);
    }
  }

  const namedRangesByLower = new Map<string, RelationalNamedRange>();
  if (input.namedRanges) {
    for (const [k, v] of Object.entries(input.namedRanges)) {
      namedRangesByLower.set(k.toLowerCase(), v);
    }
  }

  // Mutable per-table row state initialized with scalar values, links, and back-links.
  const valuesByTable = new Map<string, Array<Record<string, FormulaScalar>>>();
  const linksByTable = new Map<
    string,
    Array<Record<string, readonly string[]>>
  >();
  const backlinksStateByTable = new Map<
    string,
    Array<Record<string, string[]>>
  >();
  const orphanLinks: RelationalOrphanLink[] = [];

  for (const table of input.tables) {
    const valRows: Array<Record<string, FormulaScalar>> = [];
    const linkRows: Array<Record<string, readonly string[]>> = [];
    const blRows: Array<Record<string, string[]>> = [];
    const blCols = depGraph.backlinksByTable[table.schema.id] ?? [];

    for (const row of table.rows) {
      const rowVals: Record<string, FormulaScalar> = Object.create(null);
      const rowLinks: Record<string, readonly string[]> = Object.create(null);
      const rowBl: Record<string, string[]> = Object.create(null);
      for (const bl of blCols) rowBl[bl.columnId] = [];

      if (charge()) {
        for (const col of table.schema.columns) {
          if (!charge()) break;
          if (
            col.kind === 'text' ||
            col.kind === 'number' ||
            col.kind === 'boolean' ||
            col.kind === 'date' ||
            col.kind === 'select'
          ) {
            const raw = Object.hasOwn(row.cells, col.id)
              ? row.cells[col.id]
              : null;
            rowVals[col.id] = normalizeCanonicalScalar(raw);
          }
        }
      }
      valRows.push(rowVals);
      linkRows.push(rowLinks);
      blRows.push(rowBl);
    }
    valuesByTable.set(table.schema.id, valRows);
    linksByTable.set(table.schema.id, linkRows);
    backlinksStateByTable.set(table.schema.id, blRows);
  }

  // Phase 0: Materialize typed relation links and two-way back-links.
  for (const table of input.tables) {
    const valRows = valuesByTable.get(table.schema.id);
    const linkRows = linksByTable.get(table.schema.id);
    if (!valRows || !linkRows) continue;
    for (const col of table.schema.columns) {
      if (col.kind !== 'relation') continue;
      const targetTable =
        tableByKey.get(col.targetTable) ??
        tableByKey.get(col.targetTable.toLowerCase());
      const targetId = targetTable?.schema.id ?? col.targetTable;
      const targetRowIdx = rowIndexByTable.get(targetId);
      const targetBlRows = backlinksStateByTable.get(targetId);
      const backlinkId = resolveBacklinkColumnId(table.schema.id, col);

      for (let rIdx = 0; rIdx < table.rows.length; rIdx += 1) {
        if (!charge()) break;
        const row = table.rows[rIdx];
        const rawCell = Object.hasOwn(row.cells, col.id)
          ? row.cells[col.id]
          : null;
        const ids = normalizeLinkCellIds(
          rawCell,
          col.multiple === false ? 1 : maxLinksPerCell
        );
        const validIds: string[] = [];
        for (const targetRowId of ids) {
          if (!charge()) break;
          const tIdx = targetRowIdx?.get(targetRowId);
          if (tIdx === undefined) {
            orphanLinks.push({
              columnId: col.id,
              rowId: row.id,
              tableId: table.schema.id,
              targetRowId,
              targetTableId: targetId,
            });
            continue;
          }
          validIds.push(targetRowId);
          if (backlinkId && targetBlRows) {
            const list = targetBlRows[tIdx][backlinkId];
            if (
              list &&
              list.length < maxLinksPerCell &&
              !list.includes(row.id)
            ) {
              list.push(row.id);
            }
          }
        }
        linkRows[rIdx][col.id] = validIds;
        valRows[rIdx][col.id] =
          col.multiple === false ? (validIds[0] ?? null) : validIds;
      }
    }
  }

  // Copy synthesized back-link arrays into row values so formulas/lookups can read them.
  for (const table of input.tables) {
    const valRows = valuesByTable.get(table.schema.id);
    const blRows = backlinksStateByTable.get(table.schema.id);
    if (!valRows || !blRows) continue;
    const blCols = depGraph.backlinksByTable[table.schema.id] ?? [];
    for (let rIdx = 0; rIdx < table.rows.length; rIdx += 1) {
      for (const bl of blCols) {
        valRows[rIdx][bl.columnId] = [...(blRows[rIdx][bl.columnId] ?? [])];
      }
    }
  }

  // Phase 1: Column-level Tarjan SCC + Kahn topological sort.
  const { cycleBlocked, cycleParticipants, depthByNode, topoOrder } =
    findCycleAndDepthInfo(allNodeKeys, depGraph.dependenciesByNode);

  for (const blockedKey of cycleBlocked) {
    const dot = blockedKey.indexOf('.');
    const tableId = blockedKey.slice(0, dot);
    const colId = blockedKey.slice(dot + 1);
    const valRows = valuesByTable.get(tableId);
    if (!valRows) continue;
    for (const rowVals of valRows) {
      rowVals[colId] = { error: '#CYCLE!' };
    }
  }

  const resolveLinkedRowIndices = (
    tableId: string,
    rowIdx: number,
    relationColId: string
  ): Readonly<{ indices: readonly number[]; targetTableId: string }> | null => {
    const colKey = relationalNodeKey(tableId, relationColId);
    const col = colDefByKey.get(colKey);
    if (col?.kind === 'relation') {
      const targetTable =
        tableByKey.get(col.targetTable) ??
        tableByKey.get(col.targetTable.toLowerCase());
      if (!targetTable) return null;
      const targetIdxMap = rowIndexByTable.get(targetTable.schema.id);
      if (!targetIdxMap) return null;
      const linkIds =
        linksByTable.get(tableId)?.[rowIdx]?.[relationColId] ?? [];
      const indices: number[] = [];
      for (const id of linkIds) {
        const idx = targetIdxMap.get(id);
        if (idx !== undefined) indices.push(idx);
      }
      return { indices, targetTableId: targetTable.schema.id };
    }
    const bl = backlinkByKey.get(colKey);
    if (bl) {
      const sourceIdxMap = rowIndexByTable.get(bl.sourceTableId);
      if (!sourceIdxMap) return null;
      const linkIds =
        backlinksStateByTable.get(tableId)?.[rowIdx]?.[relationColId] ?? [];
      const indices: number[] = [];
      for (const id of linkIds) {
        const idx = sourceIdxMap.get(id);
        if (idx !== undefined) indices.push(idx);
      }
      return { indices, targetTableId: bl.sourceTableId };
    }
    return null;
  };

  const evaluateRollupAgg = (
    agg: RollupAggKind,
    values: readonly FormulaScalar[]
  ): FormulaScalar => {
    for (const item of values) {
      if (!charge()) return { error: '#BUDGET!' };
      if (isFormulaError(item)) return item;
    }
    if (agg === 'list') {
      const nonEmpty = values.filter((v) => v !== null && v !== '');
      return nonEmpty.slice(0, maxLinksPerCell);
    }
    if (agg === 'unique') {
      const seen = new Set<string>();
      const out: FormulaScalar[] = [];
      for (const item of values) {
        if (item === null || item === '') continue;
        const key = scalarTypeTagKey(item);
        if (!seen.has(key)) {
          seen.add(key);
          out.push(item);
          if (out.length >= maxLinksPerCell) break;
        }
      }
      return out;
    }
    if (agg === 'count') {
      let count = 0;
      for (const item of values) {
        if (item !== null && item !== '') count += 1;
      }
      return { kind: 'decimal', value: String(count) };
    }
    const nums: bigint[] = [];
    for (const item of values) {
      if (item === null || item === '') continue;
      const s = scalarToScaled(item);
      if (s !== null) nums.push(s);
    }
    if (nums.length === 0) {
      return agg === 'sum' ? { kind: 'decimal', value: '0' } : null;
    }
    try {
      if (agg === 'sum') {
        let total = 0n;
        for (const n of nums) total = addScaled(total, n);
        return { kind: 'decimal', value: formatScaledDecimal(total) };
      }
      if (agg === 'avg') {
        let total = 0n;
        for (const n of nums) total = addScaled(total, n);
        const avg = divScaled(total, BigInt(nums.length) * SCALE_FACTOR);
        return avg === null
          ? { error: '#DIV/0!' }
          : { kind: 'decimal', value: formatScaledDecimal(avg) };
      }
      if (agg === 'min') {
        let best = nums[0];
        for (let i = 1; i < nums.length; i += 1) {
          if (nums[i] < best) best = nums[i];
        }
        return { kind: 'decimal', value: formatScaledDecimal(best) };
      }
      let best = nums[0];
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] > best) best = nums[i];
      }
      return { kind: 'decimal', value: formatScaledDecimal(best) };
    } catch (error) {
      if (error instanceof BudgetError) {
        budgetExceeded = true;
        return { error: '#BUDGET!' };
      }
      throw error;
    }
  };

  const getTableColumnVector = (
    targetTableId: string,
    colId: string
  ): readonly FormulaScalar[] | FormulaErrorValue => {
    const targetVals = valuesByTable.get(targetTableId);
    if (!targetVals) return { error: '#REF!' };
    const colKey = relationalNodeKey(targetTableId, colId);
    if (!colDefByKey.has(colKey) && !backlinkByKey.has(colKey)) {
      return { error: '#NAME?' };
    }
    const out: FormulaScalar[] = [];
    for (const rowVals of targetVals) {
      if (!charge()) return { error: '#BUDGET!' };
      out.push(Object.hasOwn(rowVals, colId) ? (rowVals[colId] ?? null) : null);
    }
    return out;
  };

  // Phase 2: Evaluate computed columns in topological order.
  for (const nodeKey of topoOrder) {
    const col = colDefByKey.get(nodeKey);
    if (
      !col ||
      col.kind === 'text' ||
      col.kind === 'number' ||
      col.kind === 'boolean' ||
      col.kind === 'date' ||
      col.kind === 'select' ||
      col.kind === 'relation'
    ) {
      continue;
    }
    const dot = nodeKey.indexOf('.');
    const tableId = nodeKey.slice(0, dot);
    const valRows = valuesByTable.get(tableId);
    if (!valRows) continue;
    const depth = depthByNode.get(nodeKey) ?? 0;

    if (depth > maxDagDepth) {
      budgetExceeded = true;
      for (const rowVals of valRows) {
        rowVals[col.id] = { error: '#BUDGET!' };
      }
      continue;
    }

    if (depGraph.parseErrorsByNode[nodeKey]) {
      for (const rowVals of valRows) {
        rowVals[col.id] = { error: '#VALUE!' };
      }
      continue;
    }

    if (col.kind === 'lookup' || col.kind === 'rollup') {
      const relationCol = colDefByKey.get(
        relationalNodeKey(tableId, col.relationColumn)
      );
      const isSingleRelation =
        relationCol?.kind === 'relation' && relationCol.multiple === false;
      const parsedFilter =
        col.kind === 'rollup' && col.filter?.trim()
          ? parseFormula(col.filter, options?.limits)
          : null;

      for (let rIdx = 0; rIdx < valRows.length; rIdx += 1) {
        if (!charge()) {
          valRows[rIdx][col.id] = { error: '#BUDGET!' };
          continue;
        }
        const linked = resolveLinkedRowIndices(
          tableId,
          rIdx,
          col.relationColumn
        );
        if (!linked) {
          valRows[rIdx][col.id] = { error: '#REF!' };
          continue;
        }
        const targetVals = valuesByTable.get(linked.targetTableId);
        const targetTableMeta = tableByKey.get(linked.targetTableId);
        const targetHasCol = Boolean(
          targetTableMeta &&
          (targetTableMeta.schema.columns.some(
            (c) => c.id === col.targetColumn
          ) ||
            (depGraph.backlinksByTable[linked.targetTableId] ?? []).some(
              (b) => b.columnId === col.targetColumn
            ))
        );
        if (!targetVals || !targetHasCol) {
          valRows[rIdx][col.id] = { error: '#REF!' };
          continue;
        }
        const collected: FormulaScalar[] = [];
        let filterErr: FormulaErrorValue | null = null;

        for (const tIdx of linked.indices) {
          if (!charge()) {
            filterErr = { error: '#BUDGET!' };
            break;
          }
          const tRowVals = targetVals[tIdx];
          if (parsedFilter) {
            if (!parsedFilter.ok) {
              filterErr = { error: parsedFilter.error };
              break;
            }
            const remaining = Math.max(1, maxWorkCount - workCount);
            const fRes = evaluateFormulaAst(
              parsedFilter.ast,
              {
                resolveField: (fieldName, fieldOpts) => {
                  const nr = namedRangesByLower.get(fieldName.toLowerCase());
                  if (nr) {
                    const t =
                      tableByKey.get(nr.table) ??
                      tableByKey.get(nr.table.toLowerCase());
                    return t
                      ? getTableColumnVector(t.schema.id, nr.ref)
                      : { error: '#REF!' };
                  }
                  if (fieldOpts?.inAggregate) {
                    return getTableColumnVector(
                      linked.targetTableId,
                      fieldName
                    );
                  }
                  return Object.hasOwn(tRowVals, fieldName)
                    ? (tRowVals[fieldName] ?? null)
                    : null;
                },
                resolveSheetRef: (sheet, ref) => {
                  const t =
                    tableByKey.get(sheet) ??
                    tableByKey.get(sheet.toLowerCase());
                  return t
                    ? getTableColumnVector(t.schema.id, ref)
                    : { error: '#REF!' };
                },
                resolveThis: (path) => {
                  const key =
                    path[0] === 'properties' && path[1] ? path[1] : path[0];
                  if (!key) return null;
                  return Object.hasOwn(valRows[rIdx], key)
                    ? (valRows[rIdx][key] ?? null)
                    : null;
                },
              },
              { ...options?.limits, maxSteps: remaining }
            );
            workCount += fRes.steps;
            if (workCount > maxWorkCount) {
              budgetExceeded = true;
              filterErr = { error: '#BUDGET!' };
              break;
            }
            if (isFormulaError(fRes.value)) {
              filterErr = fRes.value;
              break;
            }
            if (!toBoolean(fRes.value)) continue;
          }

          const rawTarget = Object.hasOwn(tRowVals, col.targetColumn)
            ? (tRowVals[col.targetColumn] ?? null)
            : null;
          if (Array.isArray(rawTarget)) {
            for (const item of rawTarget) {
              if (!charge()) {
                filterErr = { error: '#BUDGET!' };
                break;
              }
              if (collected.length >= maxLinksPerCell) {
                budgetExceeded = true;
                filterErr = { error: '#BUDGET!' };
                break;
              }
              collected.push(item);
            }
            if (filterErr) break;
          } else {
            if (collected.length >= maxLinksPerCell) {
              budgetExceeded = true;
              filterErr = { error: '#BUDGET!' };
              break;
            }
            collected.push(rawTarget);
          }
        }

        if (filterErr) {
          valRows[rIdx][col.id] = filterErr;
        } else if (col.kind === 'lookup') {
          valRows[rIdx][col.id] = isSingleRelation
            ? (collected[0] ?? null)
            : collected;
        } else {
          valRows[rIdx][col.id] = evaluateRollupAgg(col.agg, collected);
        }
      }
      continue;
    }

    if (col.kind === 'formula') {
      const parsed = parseFormula(col.formula, options?.limits);
      for (const rowVals of valRows) {
        if (!parsed.ok) {
          rowVals[col.id] = { error: parsed.error };
          if (parsed.error === '#BUDGET!') budgetExceeded = true;
          continue;
        }
        if (!charge()) {
          rowVals[col.id] = { error: '#BUDGET!' };
          continue;
        }
        const remaining = Math.max(1, maxWorkCount - workCount);
        const res = evaluateFormulaAst(
          parsed.ast,
          {
            resolveField: (fieldName, fieldOpts) => {
              const nr = namedRangesByLower.get(fieldName.toLowerCase());
              if (nr) {
                const t =
                  tableByKey.get(nr.table) ??
                  tableByKey.get(nr.table.toLowerCase());
                return t
                  ? getTableColumnVector(t.schema.id, nr.ref)
                  : { error: '#REF!' };
              }
              if (fieldOpts?.inAggregate) {
                return getTableColumnVector(tableId, fieldName);
              }
              return Object.hasOwn(rowVals, fieldName)
                ? (rowVals[fieldName] ?? null)
                : { error: '#NAME?' };
            },
            resolveSheetRef: (sheet, ref) => {
              const t =
                tableByKey.get(sheet) ?? tableByKey.get(sheet.toLowerCase());
              return t
                ? getTableColumnVector(t.schema.id, ref)
                : { error: '#REF!' };
            },
            resolveThis: (path) => {
              const key =
                path[0] === 'properties' && path[1] ? path[1] : path[0];
              if (!key) return null;
              return Object.hasOwn(rowVals, key)
                ? (rowVals[key] ?? null)
                : null;
            },
          },
          { ...options?.limits, maxSteps: remaining }
        );
        workCount += res.steps;
        if (workCount > maxWorkCount) {
          budgetExceeded = true;
          rowVals[col.id] = { error: '#BUDGET!' };
        } else {
          rowVals[col.id] = res.value;
        }
      }
    }
  }

  const tablesOut: Record<string, RelationalTableEvaluation> =
    Object.create(null);
  for (const table of input.tables) {
    const valRows = valuesByTable.get(table.schema.id);
    const linkRows = linksByTable.get(table.schema.id);
    const blRows = backlinksStateByTable.get(table.schema.id);
    if (!valRows || !linkRows || !blRows) continue;
    const rowsOut: RelationalEvaluatedRow[] = table.rows.map((row, rIdx) => {
      const cleanValues: Record<string, FormulaScalar> = Object.create(null);
      for (const [k, v] of Object.entries(valRows[rIdx])) cleanValues[k] = v;
      const cleanLinks: Record<string, readonly string[]> = Object.create(null);
      for (const [k, v] of Object.entries(linkRows[rIdx])) cleanLinks[k] = v;
      const cleanBl: Record<string, readonly string[]> = Object.create(null);
      for (const [k, v] of Object.entries(blRows[rIdx])) cleanBl[k] = [...v];
      return {
        backlinks: cleanBl,
        id: row.id,
        links: cleanLinks,
        values: cleanValues,
      };
    });
    tablesOut[table.schema.id] = {
      backlinkColumns: depGraph.backlinksByTable[table.schema.id] ?? [],
      columns: table.schema.columns,
      id: table.schema.id,
      name: table.schema.name,
      ...(table.schema.primaryColumn
        ? { primaryColumn: table.schema.primaryColumn }
        : {}),
      rows: rowsOut,
    };
  }

  return {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cycles: cycleParticipants,
    orphanLinks,
    tables: tablesOut,
    workCount,
  };
}

// --- Multi-Sheet Workbook Evaluator ---

/** Returns whether the given input satisfies the valid workbook input check in the records formula and workbook engine. */
export function isValidWorkbookInput(value: unknown): value is WorkbookInput {
  if (!isPlainObj(value) || !Array.isArray(value.sheets)) return false;
  if (value.sheets.length === 0 || value.sheets.length > MAX_WORKBOOK_SHEETS) {
    return false;
  }
  const seenIdsLower = new Set<string>();
  const seenKeysLower = new Map<string, string>();
  for (const sheet of value.sheets) {
    if (!isPlainObj(sheet)) return false;
    if (!isValidRelationalIdentifier(sheet.id)) return false;
    if (
      typeof sheet.name !== 'string' ||
      !sheet.name.trim() ||
      isBlockedPropertyKey(sheet.name.trim())
    ) {
      return false;
    }
    const idLower = sheet.id.toLowerCase();
    const nameLower = sheet.name.trim().toLowerCase();
    if (
      seenIdsLower.has(idLower) ||
      (seenKeysLower.has(idLower) && seenKeysLower.get(idLower) !== sheet.id) ||
      (seenKeysLower.has(nameLower) &&
        seenKeysLower.get(nameLower) !== sheet.id)
    ) {
      return false;
    }
    seenIdsLower.add(idLower);
    seenKeysLower.set(idLower, sheet.id);
    seenKeysLower.set(nameLower, sheet.id);
    if (sheet.headerRow !== undefined && typeof sheet.headerRow !== 'boolean') {
      return false;
    }
    if (sheet.aliases !== undefined) {
      if (
        !Array.isArray(sheet.aliases) ||
        !sheet.aliases.every(
          (a) =>
            typeof a === 'string' &&
            a.trim().length > 0 &&
            !isBlockedPropertyKey(a.trim())
        )
      ) {
        return false;
      }
      for (const alias of sheet.aliases) {
        const aliasLower = alias.trim().toLowerCase();
        if (
          seenKeysLower.has(aliasLower) &&
          seenKeysLower.get(aliasLower) !== sheet.id
        ) {
          return false;
        }
        seenKeysLower.set(aliasLower, sheet.id);
      }
    }
    if (!isValidLedgerTableNode(sheet.table)) return false;
  }
  if (value.namedRanges !== undefined) {
    if (!isPlainObj(value.namedRanges)) return false;
    for (const [k, v] of Object.entries(value.namedRanges)) {
      if (
        !isValidRelationalColumnId(k) ||
        !isPlainObj(v) ||
        typeof v.sheet !== 'string' ||
        !v.sheet.trim() ||
        isBlockedPropertyKey(v.sheet.trim()) ||
        typeof v.ref !== 'string' ||
        !v.ref.trim() ||
        isBlockedPropertyKey(v.ref.trim())
      ) {
        return false;
      }
    }
  }
  return true;
}

export type PreparedWorkbookSheet = Readonly<{
  colCount: number;
  columnHeaders: readonly string[];
  columnSlugs: readonly string[];
  evaluatedByCoord: Map<string, LedgerCellResult>;
  evaluatedByRef: Map<string, LedgerCellResult>;
  excludedRowIndices: ReadonlySet<number>;
  hasHeaderRow: boolean;
  id: string;
  name: string;
  parsedAstByRef: Map<string, FormulaParseResult>;
  rawByCoord: Map<string, RawGridCell>;
  rawByRef: Map<string, RawGridCell>;
  rawGrid: ReadonlyArray<readonly RawGridCell[]>;
  rowCount: number;
  rowIds: readonly string[];
  slugToCol: Map<string, number>;
}>;
