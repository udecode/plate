import { extractFormulaDependencies, parseFormula } from './parser';
import {
  resolveBacklinkColumnId,
  type RelationalBacklinkMeta,
  type RelationalColumnDef,
  type RelationalColumnRef,
  type RelationalDependencyGraph,
  type RelationalNamedRange,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
} from './relations';
import type { FormulaLimits } from './scalars';

export const columnKey = (tableId: string, columnId: string): string =>
  `${tableId}.${columnId}`;

/** Finds tables by id or name, and named ranges, both without case. */
export function indexWorkspace(workspace: RelationalWorkspaceInput) {
  const tables = new Map<string, RelationalTableInput>();
  for (const table of workspace.tables) {
    tables.set(table.schema.id.toLowerCase(), table);
    tables.set(table.schema.name.trim().toLowerCase(), table);
  }
  const ranges = new Map<string, RelationalNamedRange>();
  for (const [name, range] of Object.entries(workspace.namedRanges ?? {})) {
    ranges.set(name.toLowerCase(), range);
  }
  return {
    rangeNamed: (name: string) => ranges.get(name.toLowerCase()),
    tableNamed: (name: string) => tables.get(name.toLowerCase()),
  };
}

/** The field that `this.field` and `this.properties.field` name. */
export const ownField = (path: readonly string[]): string | undefined =>
  path[0] === 'properties' && path[1] ? path[1] : path[0];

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
  const backlinksByTable: Record<string, RelationalBacklinkMeta[]> =
    Object.create(null);
  const dependenciesByNode: Record<string, readonly RelationalColumnRef[]> =
    Object.create(null);
  const parseErrorsByNode: Record<string, string> = Object.create(null);
  const primaryDisplayDeps: Record<string, RelationalColumnRef> =
    Object.create(null);
  const unresolvedNodes: string[] = [];
  const { rangeNamed, tableNamed } = indexWorkspace(workspace);
  /** The table on the other side of each relation and back-link. */
  const targets = new Map<string, string>();

  for (const { schema } of workspace.tables) backlinksByTable[schema.id] = [];
  for (const { schema } of workspace.tables) {
    for (const col of schema.columns) {
      if (col.kind !== 'relation') continue;
      const key = columnKey(schema.id, col.id);
      const target = tableNamed(col.targetTable)?.schema;
      if (!target) continue;
      targets.set(key, target.id);
      const { id: tableId, primaryColumn: columnId } = target;
      if (columnId) primaryDisplayDeps[key] = { columnId, tableId };
      const backlink = resolveBacklinkColumnId(schema.id, col);
      if (!backlink) continue;
      backlinksByTable[tableId].push({
        columnId: backlink,
        sourceColumnId: col.id,
        sourceTableId: schema.id,
        targetTableId: tableId,
      });
      const backlinkKey = columnKey(tableId, backlink);
      targets.set(backlinkKey, schema.id);
      dependenciesByNode[backlinkKey] = [
        { columnId: col.id, tableId: schema.id },
      ];
      if (schema.primaryColumn) {
        primaryDisplayDeps[backlinkKey] = {
          columnId: schema.primaryColumn,
          tableId: schema.id,
        };
      }
    }
  }

  const dependenciesOf = (
    col: RelationalColumnDef,
    tableId: string
  ): readonly RelationalColumnRef[] => {
    const key = columnKey(tableId, col.id);
    const found = new Map<string, RelationalColumnRef>();
    const add = (owner: string, columnId: string) => {
      const ref = { columnId, tableId: owner };
      const refKey = columnKey(owner, columnId);
      if (!found.has(refKey)) found.set(refKey, ref);
    };
    const fail = (message: string) => {
      parseErrorsByNode[key] = message;
      unresolvedNodes.push(key);
    };
    /** A bare name in the formula is a column of `owner`. */
    const addFormula = (source: string, owner: string) => {
      const parsed = parseFormula(source, limits);
      if (!parsed.ok) {
        fail(parsed.message);
        return;
      }
      for (const needed of extractFormulaDependencies(parsed.ast)) {
        const { kind, name, refKind, sheet } = needed;
        if (kind === 'sheet' && sheet) {
          const target = refKind === 'range' ? undefined : tableNamed(sheet);
          if (target) add(target.schema.id, name);
          else fail(`Unresolved table ref: ${sheet}!${name}`);
        } else if (kind === 'this') {
          const field = ownField(name.split('.').slice(1));
          if (field) add(tableId, field);
        } else if (kind === 'field') {
          const range = rangeNamed(name);
          const target = range && tableNamed(range.table);
          if (range && !target) fail(`Unresolved named range: ${name}`);
          else add(target?.schema.id ?? owner, range?.ref ?? name);
        } else {
          fail(`Unsupported dependency kind "${kind}" in relational formula`);
        }
      }
    };
    if (col.kind === 'formula') addFormula(col.formula, tableId);
    else if (col.kind === 'lookup' || col.kind === 'rollup') {
      add(tableId, col.relationColumn);
      const target = targets.get(columnKey(tableId, col.relationColumn));
      if (target === undefined) {
        fail(`Unresolved relation column: ${col.relationColumn}`);
      } else {
        add(target, col.targetColumn);
        const filter = col.kind === 'rollup' ? col.filter?.trim() : '';
        if (filter) addFormula(filter, target);
      }
    }
    return [...found.values()];
  };
  for (const { schema } of workspace.tables) {
    for (const col of schema.columns) {
      const key = columnKey(schema.id, col.id);
      dependenciesByNode[key] = dependenciesOf(col, schema.id);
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
