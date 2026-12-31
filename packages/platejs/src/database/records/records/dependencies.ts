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
