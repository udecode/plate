import { arrange } from '../../formula-vm';
import { summaryNamed } from '../../functions';
import {
  columnKey,
  extractRelationalDependencies,
  indexWorkspace,
  ownField,
} from './dependencies';
import { evaluateFormulaAst } from './evaluate';
import { parseFormula } from './parser';
import {
  isScalarColumn,
  MAX_RELATIONAL_DAG_DEPTH,
  MAX_RELATIONAL_ROWS,
  MAX_RELATIONAL_TABLES,
  MAX_RELATIONAL_WORK_COUNT,
  MAX_RELATION_LINKS_PER_CELL,
  normalizeLinkCellIds,
  resolveBacklinkColumnId,
  type RelationalColumnDef,
  type RelationalEvaluateOptions,
  type RelationalEvaluation,
  type RelationalLookupColumnDef,
  type RelationalOrphanLink,
  type RelationalRollupColumnDef,
  type RelationalTableEvaluation,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
} from './relations';
import {
  isFormulaError,
  isTruthy,
  normalizeCanonicalScalar,
  toScalar,
  toValue,
  type FormulaAstNode,
  type FormulaErrorCode,
  type FormulaErrorValue,
  type FormulaEvalContext,
  type FormulaParseResult,
  type FormulaScalar,
} from './scalars';

interface Row {
  readonly backlinks: Record<string, string[]>;
  readonly id: string;
  readonly links: Record<string, readonly string[]>;
  readonly values: Record<string, FormulaScalar>;
}
interface Table {
  readonly byId: ReadonlyMap<string, Row>;
  readonly input: RelationalTableInput;
  readonly rows: readonly Row[];
}
const errorOf = (error: FormulaErrorCode): FormulaErrorValue => ({ error });
const valueOf = (row: Row, key: string, other: FormulaScalar = null) =>
  Object.hasOwn(row.values, key) ? (row.values[key] ?? null) : other;

/** Evaluates relational workspace from `input`, `options` deterministically in the records formula and workbook engine. */
export function evaluateRelationalWorkspace(
  input: RelationalWorkspaceInput,
  options: RelationalEvaluateOptions = {}
): RelationalEvaluation {
  const {
    limits,
    maxDagDepth = MAX_RELATIONAL_DAG_DEPTH,
    maxLinksPerCell = MAX_RELATION_LINKS_PER_CELL,
    maxRows = MAX_RELATIONAL_ROWS,
    maxTables = MAX_RELATIONAL_TABLES,
    maxWorkCount = MAX_RELATIONAL_WORK_COUNT,
  } = options;
  const rowCount = input.tables.reduce((sum, { rows }) => sum + rows.length, 0);
  if (input.tables.length > maxTables || rowCount > maxRows) {
    return {
      budgetExceeded: true,
      cycles: [],
      orphanLinks: [],
      tables: Object.create(null),
      workCount: 0,
    };
  }
  let workCount = 0;
  let isOver = false;
  const charge = (steps = 1): boolean => {
    workCount += steps;
    isOver ||= workCount > maxWorkCount;
    return workCount <= maxWorkCount;
  };
  const overBudget = (): FormulaErrorValue => {
    isOver = true;
    return errorOf('#BUDGET!');
  };

  const graph = extractRelationalDependencies(input, limits);
  const { rangeNamed, tableNamed } = indexWorkspace(input);
  const backlinksOf = (tableId: string) =>
    graph.backlinksByTable[tableId] ?? [];
  const tables = new Map<string, Table>();
  const columns = new Map<string, RelationalColumnDef | null>();
  for (const table of input.tables) {
    const { columns: own, id } = table.schema;
    for (const col of own) columns.set(columnKey(id, col.id), col);
    for (const { columnId } of backlinksOf(id)) {
      columns.set(columnKey(id, columnId), null);
    }
    const rows = table.rows.map(({ cells, id: rowId }): Row => {
      const values: Record<string, FormulaScalar> = Object.create(null);
      const backlinks: Record<string, string[]> = Object.create(null);
      for (const { columnId } of backlinksOf(id)) backlinks[columnId] = [];
      for (const col of charge() ? own : []) {
        if (!charge()) break;
        if (!isScalarColumn(col)) continue;
        const raw = Object.hasOwn(cells, col.id) ? cells[col.id] : null;
        values[col.id] = normalizeCanonicalScalar(raw);
      }
      return { backlinks, id: rowId, links: Object.create(null), values };
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    tables.set(id, { byId, input: table, rows });
  }

  const orphanLinks: RelationalOrphanLink[] = [];
  for (const [tableId, { input: table, rows }] of tables) {
    for (const col of table.schema.columns) {
      if (col.kind !== 'relation') continue;
      const targetTableId =
        tableNamed(col.targetTable)?.schema.id ?? col.targetTable;
      const target = tables.get(targetTableId);
      const backlink = resolveBacklinkColumnId(tableId, col);
      const isSingle = col.multiple === false;
      for (const [at, row] of rows.entries()) {
        const { cells } = table.rows[at];
        const ids = normalizeLinkCellIds(
          Object.hasOwn(cells, col.id) ? cells[col.id] : null,
          isSingle ? 1 : maxLinksPerCell
        );
        if (!charge(1 + ids.length)) break;
        const known = ids.filter((id) => target?.byId.has(id));
        for (const targetRowId of ids) {
          const list = target?.byId.get(targetRowId)?.backlinks;
          if (!list) {
            orphanLinks.push({
              columnId: col.id,
              rowId: row.id,
              tableId,
              targetRowId,
              targetTableId,
            });
          } else if (backlink && list[backlink].length < maxLinksPerCell) {
            list[backlink].push(row.id);
          }
        }
        row.links[col.id] = known;
        row.values[col.id] = isSingle ? (known[0] ?? null) : known;
      }
    }
  }
  for (const { rows } of tables.values()) {
    for (const { backlinks, values } of rows) {
      for (const [id, links] of Object.entries(backlinks)) {
        values[id] = [...links];
      }
    }
  }

  const columnOf = (
    tableName: string,
    columnId: string
  ): FormulaErrorValue | readonly FormulaScalar[] => {
    const table = tables.get(tableNamed(tableName)?.schema.id ?? '');
    if (!table) return errorOf('#REF!');
    const key = columnKey(table.input.schema.id, columnId);
    if (!columns.has(key)) return errorOf('#NAME?');
    if (!charge(table.rows.length)) return errorOf('#BUDGET!');
    return table.rows.map((row) => valueOf(row, columnId));
  };
  /** Runs a formula on `row`. `self` is the row that `this` means. */
  const run = (
    ast: FormulaAstNode,
    tableId: string,
    row: Row,
    self: Row,
    missing: FormulaScalar
  ): FormulaScalar => {
    const context: FormulaEvalContext = {
      resolveField: (name, field) => {
        const range = rangeNamed(name);
        if (range) return columnOf(range.table, range.ref);
        return field?.inAggregate
          ? columnOf(tableId, name)
          : valueOf(row, name, missing);
      },
      resolveSheetRef: columnOf,
      resolveThis: (path) => {
        const field = ownField(path);
        return field ? valueOf(self, field) : null;
      },
    };
    const maxSteps = Math.max(1, maxWorkCount - workCount);
    const { steps, value } = evaluateFormulaAst(ast, context, {
      ...limits,
      maxSteps,
    });
    return charge(steps) ? value : overBudget();
  };

  /** What the rows behind a relation hold in the target column. */
  const collect = (
    col: RelationalLookupColumnDef | RelationalRollupColumnDef,
    row: Row,
    target: Table,
    filter: FormulaParseResult | null
  ): FormulaErrorValue | readonly FormulaScalar[] => {
    const links = row.links[col.relationColumn];
    const found: FormulaScalar[] = [];
    for (const id of links ?? row.backlinks[col.relationColumn] ?? []) {
      const linked = target.byId.get(id);
      if (!linked) continue;
      if (!charge()) return errorOf('#BUDGET!');
      if (filter) {
        if (!filter.ok) return errorOf(filter.error);
        const { id: tableId } = target.input.schema;
        const answer = run(filter.ast, tableId, linked, row, null);
        if (isFormulaError(answer)) return answer;
        if (!isTruthy(answer)) continue;
      }
      const value = valueOf(linked, col.targetColumn);
      const values: readonly FormulaScalar[] = Array.isArray(value)
        ? value
        : [value];
      if (Array.isArray(value) && !charge(value.length)) {
        return errorOf('#BUDGET!');
      }
      if (found.length + values.length > maxLinksPerCell) return overBudget();
      found.push(...values);
    }
    return found;
  };
  const rollUp = (
    { agg }: RelationalRollupColumnDef,
    values: readonly FormulaScalar[]
  ): FormulaScalar => {
    if (!charge(values.length)) return errorOf('#BUDGET!');
    const failed = values.find(isFormulaError);
    if (failed) return failed;
    const filled = values.filter((value) => value !== null && value !== '');
    if (agg === 'list') return filled;
    if (agg === 'unique') {
      const seen = new Set<string>();
      return filled.filter((value) => {
        const key = JSON.stringify(value);
        const isNew = !seen.has(key);
        seen.add(key);
        return isNew;
      });
    }
    return toScalar(summaryNamed(agg)?.(filled.map(toValue)) ?? null);
  };

  const names = [...columns.keys()];
  const places = new Map(names.map((name, at) => [name, at]));
  const edges = names.map((name) =>
    (graph.dependenciesByNode[name] ?? []).flatMap(
      ({ columnId, tableId }) => places.get(columnKey(tableId, columnId)) ?? []
    )
  );
  const { cyclic, order } = arrange(edges);
  /** How many columns have to run before each one. Infinite behind a cycle. */
  const depths: number[] = [];
  for (const at of order) {
    const needed = edges[at].map((other) => depths[other] + 1);
    depths[at] = cyclic.has(at) ? Infinity : Math.max(0, ...needed);
    const name = names[at];
    const tableId = name.slice(0, name.indexOf('.'));
    const columnId = name.slice(tableId.length + 1);
    const col = columns.get(name);
    const rows = tables.get(tableId)?.rows ?? [];
    const fill = (compute: (row: Row) => FormulaScalar) => {
      for (const row of rows) row.values[columnId] = compute(row);
    };
    if (depths[at] === Infinity) fill(() => errorOf('#CYCLE!'));
    else if (!col || col.kind === 'relation' || isScalarColumn(col)) continue;
    else if (depths[at] > maxDagDepth) {
      // Also in a table without rows, which has no cell that could say so.
      overBudget();
      fill(overBudget);
    } else if (graph.parseErrorsByNode[name]) fill(() => errorOf('#VALUE!'));
    else if (col.kind === 'formula') {
      const parsed = parseFormula(col.formula, limits);
      if (!parsed.ok) continue;
      fill((row) =>
        charge()
          ? run(parsed.ast, tableId, row, row, errorOf('#NAME?'))
          : errorOf('#BUDGET!')
      );
    } else {
      const relation = columns.get(columnKey(tableId, col.relationColumn));
      const isSingle =
        relation?.kind === 'relation' && relation.multiple === false;
      const target = tables.get(
        relation?.kind === 'relation'
          ? (tableNamed(relation.targetTable)?.schema.id ?? '')
          : (backlinksOf(tableId).find(
              (backlink) => backlink.columnId === col.relationColumn
            )?.sourceTableId ?? '')
      );
      const hasColumn =
        target &&
        columns.has(columnKey(target.input.schema.id, col.targetColumn));
      const source = col.kind === 'rollup' ? col.filter?.trim() : '';
      const filter = source ? parseFormula(source, limits) : null;
      fill((row) => {
        if (!charge()) return errorOf('#BUDGET!');
        if (!hasColumn) return errorOf('#REF!');
        const found = collect(col, row, target, filter);
        if (isFormulaError(found)) return found;
        if (col.kind === 'rollup') return rollUp(col, found);
        return isSingle ? (found[0] ?? null) : found;
      });
    }
  }

  const evaluated: Record<string, RelationalTableEvaluation> =
    Object.create(null);
  for (const [id, { input: table, rows }] of tables) {
    const { columns: own, name, primaryColumn } = table.schema;
    evaluated[id] = {
      backlinkColumns: backlinksOf(id),
      columns: own,
      id,
      name,
      ...(primaryColumn ? { primaryColumn } : {}),
      rows,
    };
  }
  return {
    ...(isOver ? { budgetExceeded: true } : {}),
    cycles: [...cyclic].map((at) => names[at]).sort(),
    orphanLinks,
    tables: evaluated,
    workCount,
  };
}
