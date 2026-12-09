import {
  type DecimalValue,
  type FormulaLimits,
  type FormulaScalar,
  isBlockedPropertyKey,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  type RecordFieldValue,
} from './records-01';
import {
  CELL_REF_RE,
  extractFormulaDependencies,
  parseFormula,
} from './records-02';
import { isPlainObj } from './records-07';
import type {
  RelationalFormulaColumnDef,
  RelationalLookupColumnDef,
  RelationalRelationColumnDef,
  RelationalRollupColumnDef,
  RelationalScalarColumnDef,
  RollupAggKind,
} from './records-08';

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

/** Structured payload carrying `ref`, `sheet` for the records formula and workbook engine. */
export type WorkbookNamedRange = Readonly<{
  ref: string;
  sheet: string;
}>;

/** Structured payload carrying `aliases`, `headerRow`, `id`, `name`, `table` for the records formula and workbook engine. */
export type WorkbookSheetInput = Readonly<{
  aliases?: readonly string[];
  headerRow?: boolean;
  id: string;
  name: string;
  table: LedgerTableNodeLike;
}>;

/** Structured payload carrying `namedRanges`, `sheets` for the records formula and workbook engine. */
export type WorkbookInput = Readonly<{
  namedRanges?: Readonly<Record<string, WorkbookNamedRange>>;
  sheets: readonly WorkbookSheetInput[];
}>;

/** Structured payload carrying `authoredMode`, `limits`, `maxCells`, `maxEvalDepth`, `maxSheets`, and more for the records formula and workbook engine. */
export type WorkbookEvaluateOptions = Readonly<{
  authoredMode?: 'accepted' | 'all' | 'original';
  limits?: FormulaLimits;
  maxCells?: number;
  maxEvalDepth?: number;
  maxSheets?: number;
  maxSteps?: number;
}>;

/** Structured payload carrying `budgetExceeded`, `cycles`, `namedRanges`, `sheets`, `workCount` for the records formula and workbook engine. */
export type WorkbookEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cycles: readonly string[];
  namedRanges: Readonly<Record<string, WorkbookNamedRange>>;
  sheets: Readonly<Record<string, LedgerEvaluation>>;
  workCount: number;
}>;

/** Structured payload carrying `sheetIdByTableNode`, `sheetNameById`, `sheets` for the records formula and workbook engine. */
export type DocumentWorkbookExtraction = Readonly<{
  sheetIdByTableNode: WeakMap<object, string>;
  sheetNameById: Readonly<Record<string, string>>;
  sheets: readonly WorkbookSheetInput[];
}>;

export const MAX_RELATIONAL_TABLES = 64;

export const MAX_RELATIONAL_ROWS = 10_000;

export const MAX_RELATION_LINKS_PER_CELL = 500;

export const MAX_RELATIONAL_DAG_DEPTH = 16;

export const MAX_RELATIONAL_WORK_COUNT = 50_000;

export const MAX_WORKBOOK_SHEETS = 32;

export const MAX_WORKBOOK_CELLS = 20_000;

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
  if (!isPlainObj(value) || !Array.isArray(value.tables)) return false;
  if (value.tables.length > MAX_RELATIONAL_TABLES) return false;

  const tableIdsLower = new Set<string>();
  const tableNamesLower = new Set<string>();
  const tableIdByKey = new Map<string, string>();
  const allColIdsLower = new Set<string>();
  const explicitColsByTable = new Map<string, Set<string>>();
  const backlinkColsByTable = new Map<string, Set<string>>();
  let totalRows = 0;

  for (const table of value.tables) {
    if (!isPlainObj(table) || !isPlainObj(table.schema)) return false;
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
      if (!isPlainObj(col) || !isValidRelationalColumnId(col.id)) return false;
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
      if (!isPlainObj(row) || !isValidRelationalIdentifier(row.id)) {
        return false;
      }
      if (rowIds.has(row.id)) return false;
      rowIds.add(row.id);
      if (!isPlainObj(row.cells)) return false;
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
    if (!isPlainObj(value.namedRanges)) return false;
    for (const [k, v] of Object.entries(value.namedRanges)) {
      if (
        !isValidRelationalColumnId(k) ||
        allColIdsLower.has(k.toLowerCase()) ||
        !isPlainObj(v) ||
        !isValidRelationalIdentifier(v.table) ||
        !isValidRelationalColumnId(v.ref)
      ) {
        return false;
      }
    }
  }

  return true;
}

export function relationalNodeKey(tableId: string, columnId: string): string {
  return `${tableId}.${columnId}`;
}

/**
 * Compiles all relational column dependencies (relations, synthesized back-links,
 * lookups, rollups + rollup filters, cross-table formulas, named ranges, and
 * primary display columns) into canonical `(tableId, columnId)` edges.
 * Consumed by both MIT cycle/DAG evaluation and Business `RelationAclGuard`.
 */
export function extractRelationalDependencies(
  workspace: RelationalWorkspaceInput,
  limits?: FormulaLimits
): RelationalDependencyGraph {
  const tableByKey = new Map<string, RelationalTableInput>();
  const backlinksByTable: Record<string, RelationalBacklinkMeta[]> =
    Object.create(null);
  const backlinkByTableAndCol = new Map<string, RelationalBacklinkMeta>();
  const colByTableAndId = new Map<string, RelationalColumnDef>();
  const dependenciesByNode: Record<string, RelationalColumnRef[]> =
    Object.create(null);
  const parseErrorsByNode: Record<string, string> = Object.create(null);
  const primaryDisplayDeps: Record<string, RelationalColumnRef> =
    Object.create(null);
  const unresolvedNodes: string[] = [];

  for (const table of workspace.tables) {
    tableByKey.set(table.schema.id, table);
    tableByKey.set(table.schema.id.toLowerCase(), table);
    tableByKey.set(table.schema.name.trim().toLowerCase(), table);
    backlinksByTable[table.schema.id] = [];
    for (const col of table.schema.columns) {
      colByTableAndId.set(relationalNodeKey(table.schema.id, col.id), col);
    }
  }

  const namedRangesByLower = new Map<string, RelationalNamedRange>();
  if (workspace.namedRanges) {
    for (const [name, range] of Object.entries(workspace.namedRanges)) {
      namedRangesByLower.set(name.toLowerCase(), range);
    }
  }

  // Synthesize two-way back-link metadata on target tables.
  for (const table of workspace.tables) {
    for (const col of table.schema.columns) {
      if (col.kind !== 'relation') continue;
      const targetTable =
        tableByKey.get(col.targetTable) ??
        tableByKey.get(col.targetTable.toLowerCase());
      const resolvedTargetId = targetTable?.schema.id ?? col.targetTable;
      if (targetTable?.schema.primaryColumn) {
        primaryDisplayDeps[relationalNodeKey(table.schema.id, col.id)] = {
          columnId: targetTable.schema.primaryColumn,
          tableId: resolvedTargetId,
        };
      }
      const backlinkId = resolveBacklinkColumnId(table.schema.id, col);
      if (!backlinkId || !targetTable) continue;
      const meta: RelationalBacklinkMeta = {
        columnId: backlinkId,
        sourceColumnId: col.id,
        sourceTableId: table.schema.id,
        targetTableId: resolvedTargetId,
      };
      backlinksByTable[resolvedTargetId].push(meta);
      const blKey = relationalNodeKey(resolvedTargetId, backlinkId);
      backlinkByTableAndCol.set(blKey, meta);
      dependenciesByNode[blKey] = [
        { columnId: col.id, tableId: table.schema.id },
      ];
      if (table.schema.primaryColumn) {
        primaryDisplayDeps[blKey] = {
          columnId: table.schema.primaryColumn,
          tableId: table.schema.id,
        };
      }
    }
  }

  const addUniqueDep = (
    list: RelationalColumnRef[],
    seen: Set<string>,
    dep: RelationalColumnRef
  ) => {
    const key = relationalNodeKey(dep.tableId, dep.columnId);
    if (!seen.has(key)) {
      seen.add(key);
      list.push(dep);
    }
  };

  const resolveTableId = (raw: string): string | null => {
    const found = tableByKey.get(raw) ?? tableByKey.get(raw.toLowerCase());
    return found ? found.schema.id : null;
  };

  const resolveRelationTargetTable = (
    tableId: string,
    relationColId: string
  ): string | null => {
    const key = relationalNodeKey(tableId, relationColId);
    const col = colByTableAndId.get(key);
    if (col?.kind === 'relation') {
      return resolveTableId(col.targetTable);
    }
    const bl = backlinkByTableAndCol.get(key);
    if (bl) return bl.sourceTableId;
    return null;
  };

  const extractFormulaDepsInto = (
    expr: string,
    defaultTableId: string,
    outerTableId: string,
    nodeKey: string,
    deps: RelationalColumnRef[],
    seen: Set<string>
  ) => {
    const parsed = parseFormula(expr, limits);
    if (!parsed.ok) {
      parseErrorsByNode[nodeKey] = parsed.message;
      unresolvedNodes.push(nodeKey);
      return;
    }
    const rawDeps = extractFormulaDependencies(parsed.ast);
    for (const dep of rawDeps) {
      if (dep.kind === 'sheet' && dep.sheet) {
        const targetId = resolveTableId(dep.sheet);
        if (!targetId || dep.refKind === 'range') {
          parseErrorsByNode[nodeKey] =
            `Unresolved table ref: ${dep.sheet}!${dep.name}`;
          unresolvedNodes.push(nodeKey);
          continue;
        }
        addUniqueDep(deps, seen, { columnId: dep.name, tableId: targetId });
      } else if (dep.kind === 'this') {
        const rest = dep.name.startsWith('this.')
          ? dep.name.slice('this.'.length)
          : dep.name;
        const afterProps = rest.startsWith('properties.')
          ? rest.slice('properties.'.length)
          : rest;
        const field = afterProps.split('.')[0];
        if (field) {
          addUniqueDep(deps, seen, { columnId: field, tableId: outerTableId });
        }
      } else if (dep.kind === 'field') {
        const namedRange = namedRangesByLower.get(dep.name.toLowerCase());
        if (namedRange) {
          const targetId = resolveTableId(namedRange.table);
          if (!targetId) {
            parseErrorsByNode[nodeKey] = `Unresolved named range: ${dep.name}`;
            unresolvedNodes.push(nodeKey);
            continue;
          }
          addUniqueDep(deps, seen, {
            columnId: namedRange.ref,
            tableId: targetId,
          });
        } else {
          addUniqueDep(deps, seen, {
            columnId: dep.name,
            tableId: defaultTableId,
          });
        }
      } else {
        parseErrorsByNode[nodeKey] =
          `Unsupported dependency kind "${dep.kind}" in relational formula`;
        unresolvedNodes.push(nodeKey);
      }
    }
  };

  for (const table of workspace.tables) {
    const tableId = table.schema.id;
    for (const col of table.schema.columns) {
      const nodeKey = relationalNodeKey(tableId, col.id);
      const deps: RelationalColumnRef[] = [];
      const seen = new Set<string>();

      if (col.kind === 'lookup' || col.kind === 'rollup') {
        addUniqueDep(deps, seen, { columnId: col.relationColumn, tableId });
        const targetTableId = resolveRelationTargetTable(
          tableId,
          col.relationColumn
        );
        if (!targetTableId) {
          parseErrorsByNode[nodeKey] =
            `Unresolved relation column: ${col.relationColumn}`;
          unresolvedNodes.push(nodeKey);
        } else {
          addUniqueDep(deps, seen, {
            columnId: col.targetColumn,
            tableId: targetTableId,
          });
          if (col.kind === 'rollup' && col.filter?.trim()) {
            extractFormulaDepsInto(
              col.filter,
              targetTableId,
              tableId,
              nodeKey,
              deps,
              seen
            );
          }
        }
      } else if (col.kind === 'formula') {
        extractFormulaDepsInto(
          col.formula,
          tableId,
          tableId,
          nodeKey,
          deps,
          seen
        );
      }

      dependenciesByNode[nodeKey] = deps;
    }
  }

  return {
    backlinksByTable,
    dependenciesByNode,
    parseErrorsByNode,
    primaryDisplayDeps,
    unresolvedNodes,
  };
}

export function findCycleAndDepthInfo(
  nodeKeys: readonly string[],
  depsByNode: Readonly<Record<string, readonly RelationalColumnRef[]>>
): Readonly<{
  cycleBlocked: ReadonlySet<string>;
  cycleParticipants: readonly string[];
  depthByNode: ReadonlyMap<string, number>;
  topoOrder: readonly string[];
}> {
  const known = new Set(nodeKeys);
  const adj = new Map<string, string[]>();
  for (const k of nodeKeys) {
    const edges = (depsByNode[k] ?? [])
      .map((d) => relationalNodeKey(d.tableId, d.columnId))
      .filter((target) => known.has(target));
    adj.set(k, edges);
  }

  // Iterative Tarjan SCC on dependency graph (edge u -> v means u depends on v).
  let indexCounter = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const cycleSet = new Set<string>();

  for (const root of nodeKeys) {
    if (indices.has(root)) continue;
    const callStack: Array<{ edgeIndex: number; node: string }> = [
      { edgeIndex: 0, node: root },
    ];
    indices.set(root, indexCounter);
    lowlink.set(root, indexCounter);
    indexCounter += 1;
    tarjanStack.push(root);
    onStack.add(root);

    while (callStack.length > 0) {
      const frame = callStack.at(-1);
      if (!frame) break;
      const v = frame.node;
      const neighbors = adj.get(v) ?? [];

      if (frame.edgeIndex < neighbors.length) {
        const w = neighbors[frame.edgeIndex];
        frame.edgeIndex += 1;
        if (!indices.has(w)) {
          indices.set(w, indexCounter);
          lowlink.set(w, indexCounter);
          indexCounter += 1;
          tarjanStack.push(w);
          onStack.add(w);
          callStack.push({ edgeIndex: 0, node: w });
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v) ?? 0, indices.get(w) ?? 0));
        }
        continue;
      }

      callStack.pop();
      const parentFrame = callStack.at(-1);
      if (parentFrame) {
        const parent = parentFrame.node;
        lowlink.set(
          parent,
          Math.min(lowlink.get(parent) ?? 0, lowlink.get(v) ?? 0)
        );
      }

      if (lowlink.get(v) === indices.get(v)) {
        const scc: string[] = [];
        while (tarjanStack.length > 0) {
          const w = tarjanStack.pop();
          if (w === undefined) break;
          onStack.delete(w);
          scc.push(w);
          if (w === v) break;
        }
        if (scc.length > 1) {
          for (const member of scc) cycleSet.add(member);
        } else if (scc.length === 1) {
          const only = scc[0];
          if ((adj.get(only) ?? []).includes(only)) {
            cycleSet.add(only);
          }
        }
      }
    }
  }

  // Kahn topological sort over reverse edges (dep -> dependent) to isolate
  // cycle participants + downstream cycle-blocked nodes and compute depths.
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const k of nodeKeys) {
    inDegree.set(k, 0);
    dependents.set(k, []);
  }
  for (const k of nodeKeys) {
    const uniqueDeps = new Set(adj.get(k));
    inDegree.set(k, uniqueDeps.size);
    for (const dep of uniqueDeps) {
      dependents.get(dep)?.push(k);
    }
  }

  const queue: string[] = [];
  const depthByNode = new Map<string, number>();
  for (const k of nodeKeys) {
    if ((inDegree.get(k) ?? 0) === 0) {
      queue.push(k);
      depthByNode.set(k, 0);
    }
  }

  const topoOrder: string[] = [];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    topoOrder.push(cur);
    const curDepth = depthByNode.get(cur) ?? 0;
    for (const next of dependents.get(cur) ?? []) {
      const nextDepth = Math.max(depthByNode.get(next) ?? 0, curDepth + 1);
      depthByNode.set(next, nextDepth);
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) queue.push(next);
    }
  }

  const resolvedSet = new Set(topoOrder);
  const cycleBlocked = new Set<string>();
  for (const k of nodeKeys) {
    if (!resolvedSet.has(k)) cycleBlocked.add(k);
  }

  return {
    cycleBlocked,
    cycleParticipants: [...cycleSet].sort(),
    depthByNode,
    topoOrder,
  };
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
