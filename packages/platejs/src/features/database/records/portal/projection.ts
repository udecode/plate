import type { RecordFieldValue } from '../records/bases-types';
import { extractRelationalDependencies } from '../records/dependencies';
import { evaluateRelationalWorkspace } from '../records/relational-evaluation';
import {
  resolveBacklinkColumnId,
  type RelationalColumnDef,
  type RelationalNamedRange,
  type RelationalRow,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
} from '../records/relations';
import {
  isDecimalValue,
  type DecimalValue,
  type FormulaScalar,
} from '../records/scalars';
import {
  DEFAULT_MAX_PORTAL_ROWS,
  DEFAULT_RULE_STEP_LIMIT,
  isScalarColumn,
  normalizeCellScalar,
  toStoredRecordValue,
} from './conditions';
import { evaluateIntakeFormState } from './intake';
import type {
  PortalActor,
  PortalDefinition,
  PortalProjectOptions,
  PortalProjectedColumn,
  PortalProjectedRow,
  PortalProjectionResult,
  PortalViewAsSimulation,
} from './model';
import {
  AGGREGATE_FORMULA_RE,
  canActorModifySchema,
  computeTableCanCreate,
  evaluateColumnFlag,
  evaluateConditionBoolean,
  evaluateTableFlag,
  hasConditionalColumnRule,
  isPortalRowOwnerBypass,
  matchesPortalRowOwner,
  normalizePortalOwnerIdentity,
  rowToScalarRecord,
} from './permissions';
import { validatePortalForWorkspace } from './validation';

interface InternalProjectionContext {
  conditionReadColumns: readonly string[];
  hiddenColumnIds: readonly string[];
  hiddenRowCount: number;
  projection: PortalProjectionResult;
  totalSourceRows: number;
  visibleColumnIds: readonly string[];
}

function projectPortalInternal(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options?: PortalProjectOptions
): InternalProjectionContext {
  const validation = validatePortalForWorkspace(
    workspace,
    portal,
    options?.limits
  );
  const emptyProjection = (
    invalidPortal?: boolean,
    budgetExceeded?: boolean
  ): InternalProjectionContext => ({
    conditionReadColumns: [],
    hiddenColumnIds: [],
    hiddenRowCount: 0,
    projection: {
      approvalActions: [],
      ...(budgetExceeded ? { budgetExceeded: true } : {}),
      columns: [],
      description: portal.description,
      ...(invalidPortal ? { invalidPortal: true } : {}),
      kind: portal.kind,
      name: portal.name,
      permissions: { canCreate: false, canModifySchema: false },
      portalId: portal.id,
      rows: [],
      schemaLocked: portal.schemaLocked !== false,
      tableId: portal.tableId,
    },
    totalSourceRows: 0,
    visibleColumnIds: [],
  });

  if (!validation.ok) {
    return emptyProjection(true, false);
  }

  const maxRows = options?.maxRows ?? DEFAULT_MAX_PORTAL_ROWS;
  const totalWorkspaceRows = workspace.tables.reduce(
    (sum, t) => sum + t.rows.length,
    0
  );
  if (totalWorkspaceRows > maxRows) {
    return emptyProjection(false, true);
  }

  const ruleStepLimit = options?.ruleStepLimit ?? DEFAULT_RULE_STEP_LIMIT;
  const targetTable = workspace.tables.find(
    (t) => t.schema.id === portal.tableId
  );
  if (!targetTable) {
    return emptyProjection(true, false);
  }
  const targetScalarIds = new Set(
    targetTable.schema.columns.filter(isScalarColumn).map((c) => c.id)
  );
  const visibleAllowlist = portal.visibleColumns
    ? new Set(portal.visibleColumns)
    : null;
  const editableAllowlist = portal.editableColumns
    ? new Set(portal.editableColumns)
    : null;
  const actionOnlySet = new Set(portal.actionOnlyColumns);
  const ownerColsSet = new Set(portal.rowOwnerColumns);
  const rowOwnerBypass = isPortalRowOwnerBypass(portal, actor);

  // Step 1: Partition readable rows per table (isolated per-row rule budgets).
  // Non-target tables default to 0 rows / 0 columns unless explicitly granted by options.canReadTableRow.
  const survivingRowsByTable = new Map<string, RelationalRow[]>();
  const survivingRowIdsByTable = new Map<string, Set<string>>();

  for (const table of workspace.tables) {
    const isTarget = table.schema.id === portal.tableId;
    const kept: RelationalRow[] = [];
    const keptIds = new Set<string>();
    const tableScalars = new Set(
      table.schema.columns.filter(isScalarColumn).map((c) => c.id)
    );

    for (const row of table.rows) {
      if (
        options?.canReadTableRow &&
        !options.canReadTableRow(table.schema.id, row)
      ) {
        continue;
      }
      if (!isTarget) {
        if (!options?.canReadTableRow) {
          // Cross-table fail-closed default when no explicit read grant is supplied.
          continue;
        }
        const hasCrossTableRowRules = portal.rules.some(
          (r) =>
            r.scope === 'table' &&
            r.tableId === table.schema.id &&
            typeof r.permissions.R === 'boolean'
        );
        if (hasCrossTableRowRules) {
          const rec = rowToScalarRecord(row, table.schema);
          const canReadOther = evaluateTableFlag(
            portal,
            table.schema.id,
            'R',
            ['user', 'rec'],
            { actor, rec, scalarColumns: tableScalars },
            options?.limits,
            ruleStepLimit
          );
          if (!canReadOther) continue;
        }
        kept.push(row);
        keptIds.add(row.id);
        continue;
      }
      if (!matchesPortalRowOwner(row, portal, actor)) {
        continue;
      }
      const rec = rowToScalarRecord(row, table.schema);
      const canRead = evaluateTableFlag(
        portal,
        table.schema.id,
        'R',
        ['user', 'rec'],
        { actor, rec, scalarColumns: tableScalars },
        options?.limits,
        ruleStepLimit
      );
      if (canRead) {
        kept.push(row);
        keptIds.add(row.id);
      }
    }
    survivingRowsByTable.set(table.schema.id, kept);
    survivingRowIdsByTable.set(table.schema.id, keptIds);
  }

  // Step 2: Determine column-level readability (unconditional + per-row conditional).
  const targetSurvivingRows = survivingRowsByTable.get(portal.tableId) ?? [];
  const perRowDeniedScalarCols = new Map<string, Set<string>>();
  const conditionallyDeniedColumns = new Set<string>();
  const readableColsByTable = new Map<string, Set<string>>();

  for (const table of workspace.tables) {
    const isTarget = table.schema.id === portal.tableId;
    const readableCols = new Set<string>();
    const tableScalars = new Set(
      table.schema.columns.filter(isScalarColumn).map((c) => c.id)
    );

    for (const col of table.schema.columns) {
      if (
        options?.canReadTableField &&
        !options.canReadTableField(table.schema.id, col.id)
      ) {
        continue;
      }
      if (!isTarget) {
        if (options?.canReadTableRow && options?.canReadTableField) {
          const hasCrossTableColRules = portal.rules.some(
            (r) =>
              r.scope === 'columns' &&
              r.tableId === table.schema.id &&
              typeof r.permissions.R === 'boolean' &&
              r.columns?.includes(col.id)
          );
          if (hasCrossTableColRules) {
            const otherRows = survivingRowsByTable.get(table.schema.id) ?? [];
            const allAllowed =
              otherRows.length === 0
                ? evaluateColumnFlag(
                    portal,
                    table.schema.id,
                    col.id,
                    'R',
                    true,
                    ['user'],
                    { actor, scalarColumns: tableScalars },
                    options?.limits,
                    ruleStepLimit
                  )
                : otherRows.every((row) => {
                    const rec = rowToScalarRecord(row, table.schema);
                    return evaluateColumnFlag(
                      portal,
                      table.schema.id,
                      col.id,
                      'R',
                      true,
                      ['user', 'rec'],
                      { actor, rec, scalarColumns: tableScalars },
                      options?.limits,
                      ruleStepLimit
                    );
                  });
            if (allAllowed) {
              readableCols.add(col.id);
            }
          } else {
            readableCols.add(col.id);
          }
        }
        continue;
      }
      if (visibleAllowlist && !visibleAllowlist.has(col.id)) {
        continue;
      }

      if (
        hasConditionalColumnRule(
          portal,
          table.schema.id,
          col.id,
          'R',
          options?.limits
        )
      ) {
        let readableOnAny = false;
        let deniedOnAny = false;
        for (const row of targetSurvivingRows) {
          const rec = rowToScalarRecord(row, table.schema);
          const colOk = evaluateColumnFlag(
            portal,
            table.schema.id,
            col.id,
            'R',
            true,
            ['user', 'rec'],
            { actor, rec, scalarColumns: tableScalars },
            options?.limits,
            ruleStepLimit
          );
          if (colOk) {
            readableOnAny = true;
          } else {
            deniedOnAny = true;
            let deniedSet = perRowDeniedScalarCols.get(row.id);
            if (!deniedSet) {
              deniedSet = new Set();
              perRowDeniedScalarCols.set(row.id, deniedSet);
            }
            deniedSet.add(col.id);
          }
        }
        if (deniedOnAny) {
          conditionallyDeniedColumns.add(col.id);
        }
        if (readableOnAny || targetSurvivingRows.length === 0) {
          readableCols.add(col.id);
        }
      } else {
        // Unconditional or user-only column rule (evaluate once with empty rec).
        const colOk = evaluateColumnFlag(
          portal,
          table.schema.id,
          col.id,
          'R',
          true,
          ['user', 'rec'],
          { actor, rec: Object.create(null), scalarColumns: tableScalars },
          options?.limits,
          ruleStepLimit
        );
        if (colOk) {
          readableCols.add(col.id);
        }
      }
    }
    readableColsByTable.set(table.schema.id, readableCols);
  }

  // Step 3: Transitive column taint closure using extractRelationalDependencies.
  const depGraph = extractRelationalDependencies(workspace, options?.limits);
  const colKey = (tId: string, cId: string) => `${tId}.${cId}`;
  const taintedKeys = new Set<string>();

  for (const table of workspace.tables) {
    const readable =
      readableColsByTable.get(table.schema.id) ?? new Set<string>();
    for (const col of table.schema.columns) {
      if (!readable.has(col.id)) {
        taintedKeys.add(colKey(table.schema.id, col.id));
      }
    }
  }

  // Seed cross-row aggregate / rollup taint and transitive per-row conditional taint.
  const crossRowCondTainted = new Set<string>();
  const targetComputedDepsOnCond = new Map<string, Set<string>>();
  for (const colId of conditionallyDeniedColumns) {
    crossRowCondTainted.add(colKey(portal.tableId, colId));
  }

  // Fixed-point BFS taint propagation across formulas, lookups, rollups, and primaryDisplayDeps.
  const colDefByNodeKey = new Map<string, RelationalColumnDef>();
  for (const tbl of workspace.tables) {
    for (const colDef of tbl.schema.columns) {
      colDefByNodeKey.set(colKey(tbl.schema.id, colDef.id), colDef);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [nodeKey, deps] of Object.entries(depGraph.dependenciesByNode)) {
      const colDef = colDefByNodeKey.get(nodeKey);
      const isNodeTarget = nodeKey.startsWith(`${portal.tableId}.`);
      const nodeColId = isNodeTarget
        ? nodeKey.slice(portal.tableId.length + 1)
        : '';

      for (const dep of deps) {
        const dKey = colKey(dep.tableId, dep.columnId);
        if (!taintedKeys.has(nodeKey) && taintedKeys.has(dKey)) {
          taintedKeys.add(nodeKey);
          changed = true;
        }
        // Propagate conditional taint transitively across multi-hop formulas and aggregates.
        if (crossRowCondTainted.has(dKey)) {
          if (
            !taintedKeys.has(nodeKey) &&
            colDef &&
            (colDef.kind === 'rollup' ||
              colDef.kind === 'lookup' ||
              (colDef.kind === 'formula' &&
                AGGREGATE_FORMULA_RE.test(colDef.formula)))
          ) {
            taintedKeys.add(nodeKey);
            changed = true;
          } else if (!crossRowCondTainted.has(nodeKey)) {
            crossRowCondTainted.add(nodeKey);
            changed = true;
          }
          if (isNodeTarget && colDef && !isScalarColumn(colDef)) {
            let condDeps = targetComputedDepsOnCond.get(nodeColId);
            if (!condDeps) {
              condDeps = new Set<string>();
              targetComputedDepsOnCond.set(nodeColId, condDeps);
            }
            if (
              dep.tableId === portal.tableId &&
              conditionallyDeniedColumns.has(dep.columnId)
            ) {
              if (!condDeps.has(dep.columnId)) {
                condDeps.add(dep.columnId);
                changed = true;
              }
            } else if (dep.tableId === portal.tableId) {
              const inherited = targetComputedDepsOnCond.get(dep.columnId);
              if (inherited) {
                for (const originCol of inherited) {
                  if (!condDeps.has(originCol)) {
                    condDeps.add(originCol);
                    changed = true;
                  }
                }
              }
            }
          }
        }
      }
    }
    for (const [nodeKey, dispDep] of Object.entries(
      depGraph.primaryDisplayDeps
    )) {
      if (taintedKeys.has(nodeKey)) continue;
      if (taintedKeys.has(colKey(dispDep.tableId, dispDep.columnId))) {
        taintedKeys.add(nodeKey);
        changed = true;
      }
    }
  }

  // Remove tainted columns from readable sets.
  for (const table of workspace.tables) {
    const readable = readableColsByTable.get(table.schema.id);
    if (!readable) continue;
    for (const colId of [...readable]) {
      if (taintedKeys.has(colKey(table.schema.id, colId))) {
        readable.delete(colId);
      }
    }
  }

  // Step 4: Build sanitized pre-evaluation workspace BEFORE evaluateRelationalWorkspace:
  // - only surviving rows
  // - only readable untainted columns (with denied twoWay backlinks disabled)
  // - link IDs filtered to surviving target row IDs BEFORE maxLinksPerCell caps
  // - per-row conditionally denied scalar cells stripped to null before eval
  // - namedRanges targeting denied columns stripped
  const sanitizedTables: RelationalTableInput[] = workspace.tables.map(
    (table) => {
      const readable =
        readableColsByTable.get(table.schema.id) ?? new Set<string>();
      const keptRows = survivingRowsByTable.get(table.schema.id) ?? [];

      const filteredColumns: RelationalColumnDef[] = table.schema.columns
        .filter((col) => readable.has(col.id))
        .map((col) => {
          if (col.kind === 'relation' && col.twoWay) {
            const backlinkId = resolveBacklinkColumnId(table.schema.id, col);
            const targetReadable =
              readableColsByTable.get(col.targetTable) ?? new Set<string>();
            if (backlinkId && !targetReadable.has(backlinkId)) {
              return { ...col, twoWay: false };
            }
          }
          return col;
        });

      const filteredRows: RelationalRow[] = keptRows.map((row) => {
        const cells: Record<
          string,
          DecimalValue | RecordFieldValue | readonly string[]
        > = Object.create(null);
        const rowDenied =
          table.schema.id === portal.tableId
            ? perRowDeniedScalarCols.get(row.id)
            : undefined;

        for (const col of filteredColumns) {
          if (col.kind === 'relation') {
            if (rowDenied?.has(col.id)) {
              cells[col.id] = [];
              continue;
            }
            const rawLinks = row.cells[col.id];
            const targetSurviving =
              survivingRowIdsByTable.get(col.targetTable) ?? new Set<string>();
            if (Array.isArray(rawLinks)) {
              cells[col.id] = rawLinks.filter(
                (id): id is string =>
                  typeof id === 'string' && targetSurviving.has(id)
              );
            } else if (
              typeof rawLinks === 'string' &&
              targetSurviving.has(rawLinks)
            ) {
              cells[col.id] = [rawLinks];
            } else {
              cells[col.id] = [];
            }
          } else if (isScalarColumn(col)) {
            if (rowDenied?.has(col.id)) {
              cells[col.id] = null;
            } else if (Object.hasOwn(row.cells, col.id)) {
              const val = row.cells[col.id];
              cells[col.id] = isDecimalValue(val)
                ? (toStoredRecordValue(val) ?? null)
                : val;
            }
          }
        }
        return { cells, id: row.id };
      });

      const primaryCol =
        table.schema.primaryColumn && readable.has(table.schema.primaryColumn)
          ? table.schema.primaryColumn
          : filteredColumns[0]?.id;

      return {
        rows: filteredRows,
        schema: {
          columns: filteredColumns,
          id: table.schema.id,
          name: table.schema.name,
          ...(primaryCol ? { primaryColumn: primaryCol } : {}),
        },
      };
    }
  );

  const filteredNamedRanges: Record<string, RelationalNamedRange> =
    Object.create(null);
  if (workspace.namedRanges) {
    for (const [name, nr] of Object.entries(workspace.namedRanges)) {
      const target = workspace.tables.find(
        (t) =>
          t.schema.id.toLowerCase() === nr.table.toLowerCase() ||
          t.schema.name.toLowerCase() === nr.table.toLowerCase()
      );
      const readable = target
        ? readableColsByTable.get(target.schema.id)
        : undefined;
      if (
        target &&
        readable?.has(nr.ref) &&
        !(
          target.schema.id === portal.tableId &&
          conditionallyDeniedColumns.has(nr.ref)
        )
      ) {
        filteredNamedRanges[name] = nr;
      }
    }
  }

  const sanitizedWorkspace: RelationalWorkspaceInput = {
    ...(Object.keys(filteredNamedRanges).length > 0
      ? { namedRanges: filteredNamedRanges }
      : {}),
    tables: sanitizedTables,
  };

  const evalResult = evaluateRelationalWorkspace(sanitizedWorkspace, {
    ...options?.relationalLimits,
    limits: options?.relationalLimits?.limits ?? options?.limits,
  });

  if (evalResult.budgetExceeded) {
    return emptyProjection(false, true);
  }

  const targetReadable =
    readableColsByTable.get(portal.tableId) ?? new Set<string>();
  const targetEval = evalResult.tables[portal.tableId];
  const evalRowById = new Map((targetEval?.rows ?? []).map((r) => [r.id, r]));

  const projectedColumns: PortalProjectedColumn[] = targetTable.schema.columns
    .filter((c) => targetReadable.has(c.id))
    .map((c) => ({ id: c.id, kind: c.kind, name: c.name }));

  const projectedRows: PortalProjectedRow[] = [];

  for (const rawRow of targetSurvivingRows) {
    const evalRow = evalRowById.get(rawRow.id);
    const rowDenied = perRowDeniedScalarCols.get(rawRow.id);
    const wireCells: Record<string, FormulaScalar> = Object.create(null);
    const wireComputed: Record<string, FormulaScalar> = Object.create(null);
    const authorizedScalarRec: Record<string, FormulaScalar> =
      Object.create(null);

    for (const col of projectedColumns) {
      if (rowDenied?.has(col.id)) continue;

      if (
        col.kind !== 'formula' &&
        col.kind !== 'lookup' &&
        col.kind !== 'relation' &&
        col.kind !== 'rollup'
      ) {
        const val = Object.hasOwn(rawRow.cells, col.id)
          ? normalizeCellScalar(rawRow.cells[col.id])
          : null;
        wireCells[col.id] = val;
        authorizedScalarRec[col.id] = val;
      } else if (col.kind === 'relation') {
        // Always emit links strictly from evaluated authorized links, never raw cells.
        const links = evalRow?.links[col.id] ?? [];
        wireCells[col.id] = [...links];
        wireComputed[col.id] = [...links];
      } else {
        // Strip computed cells whose upstream scalar column was conditionally denied on this row.
        const condDeps = targetComputedDepsOnCond.get(col.id);
        let blockedOnRow = false;
        if (condDeps && rowDenied) {
          for (const d of condDeps) {
            if (rowDenied.has(d)) {
              blockedOnRow = true;
              break;
            }
          }
        }
        if (blockedOnRow) continue;
        const val = evalRow?.values[col.id] ?? null;
        wireComputed[col.id] = val;
      }
    }

    // Apply defaultFilter strictly against post-ACL authorized cells.
    if (portal.defaultFilter) {
      const authorizedColSet = new Set(Object.keys(authorizedScalarRec));
      const filterOut = evaluateConditionBoolean(
        portal.defaultFilter,
        ['user', 'rec'],
        {
          actor,
          rec: authorizedScalarRec,
          scalarColumns: authorizedColSet,
        },
        options?.limits,
        ruleStepLimit
      );
      if (!filterOut.ok || !filterOut.value) {
        continue;
      }
    }

    // Compute per-row editableColumns, canDelete, availableActionIds.
    const fullRec = rowToScalarRecord(rawRow, targetTable.schema);
    const tableCanDelete = evaluateTableFlag(
      portal,
      portal.tableId,
      'D',
      ['user', 'rec'],
      { actor, rec: fullRec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );

    // Check table-level U with newRec = fullRec as baseline capability indicator.
    const tableCanUpdateBase = evaluateTableFlag(
      portal,
      portal.tableId,
      'U',
      ['user', 'rec', 'newRec'],
      { actor, newRec: fullRec, rec: fullRec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );

    const editableCols: string[] = [];
    for (const col of projectedColumns) {
      if (
        col.kind === 'formula' ||
        col.kind === 'lookup' ||
        col.kind === 'relation' ||
        col.kind === 'rollup'
      ) {
        continue;
      }
      if (rowDenied?.has(col.id)) continue;
      if (editableAllowlist && !editableAllowlist.has(col.id)) continue;
      if (actionOnlySet.has(col.id)) continue;
      if (portal.createdByColumn && col.id === portal.createdByColumn) continue;
      if (!rowOwnerBypass && ownerColsSet.has(col.id)) continue;
      if (
        options?.canWriteTableField &&
        !options.canWriteTableField(portal.tableId, col.id)
      ) {
        continue;
      }
      const colWritable = evaluateColumnFlag(
        portal,
        portal.tableId,
        col.id,
        'U',
        tableCanUpdateBase,
        ['user', 'rec', 'newRec'],
        {
          actor,
          newRec: fullRec,
          rec: fullRec,
          scalarColumns: targetScalarIds,
        },
        options?.limits,
        ruleStepLimit
      );
      if (colWritable) {
        editableCols.push(col.id);
      }
    }

    const availableActionIds: string[] = [];
    for (const action of portal.approvalActions ?? []) {
      if (action.visibleWhen) {
        const authorizedColSet = new Set(Object.keys(authorizedScalarRec));
        const visOut = evaluateConditionBoolean(
          action.visibleWhen,
          ['user', 'rec'],
          {
            actor,
            rec: authorizedScalarRec,
            scalarColumns: authorizedColSet,
          },
          options?.limits,
          ruleStepLimit
        );
        if (!visOut.ok || !visOut.value) continue;
      }
      // Verify action setCells would pass U rules on this row.
      const patchNewRec: Record<string, FormulaScalar> = { ...fullRec };
      let actionWriteBlocked = false;
      for (const [k, v] of Object.entries(action.setCells)) {
        if (!rowOwnerBypass && ownerColsSet.has(k)) {
          actionWriteBlocked = true;
          break;
        }
        if (
          options?.canWriteTableField &&
          !options.canWriteTableField(portal.tableId, k)
        ) {
          actionWriteBlocked = true;
          break;
        }
        patchNewRec[k] = normalizeCellScalar(v);
      }
      if (actionWriteBlocked) continue;
      const actionTableOk = evaluateTableFlag(
        portal,
        portal.tableId,
        'U',
        ['user', 'rec', 'newRec'],
        {
          actor,
          newRec: patchNewRec,
          rec: fullRec,
          scalarColumns: targetScalarIds,
        },
        options?.limits,
        ruleStepLimit
      );
      if (!actionTableOk) continue;
      let allActionColsOk = true;
      for (const k of Object.keys(action.setCells)) {
        if (
          !evaluateColumnFlag(
            portal,
            portal.tableId,
            k,
            'U',
            actionTableOk,
            ['user', 'rec', 'newRec'],
            {
              actor,
              newRec: patchNewRec,
              rec: fullRec,
              scalarColumns: targetScalarIds,
            },
            options?.limits,
            ruleStepLimit
          )
        ) {
          allActionColsOk = false;
          break;
        }
      }
      if (allActionColsOk) {
        availableActionIds.push(action.id);
      }
    }

    projectedRows.push({
      availableActionIds,
      canDelete: tableCanDelete,
      canUpdate: editableCols.length > 0 || availableActionIds.length > 0,
      cells: wireCells,
      computedCells: wireComputed,
      editableColumns: editableCols,
      id: rawRow.id,
    });
  }

  const canCreate = computeTableCanCreate(
    portal,
    actor,
    targetScalarIds,
    options?.limits,
    ruleStepLimit
  );
  const canModifySchema = canActorModifySchema(
    portal,
    actor,
    options?.limits,
    ruleStepLimit
  );

  const visibleColumnIds = projectedColumns.map((c) => c.id);
  const visibleColumnSet = new Set(visibleColumnIds);
  const hiddenColumnIds = targetTable.schema.columns
    .map((c) => c.id)
    .filter((id) => !visibleColumnSet.has(id));

  const rawIntake =
    canCreate && portal.intake
      ? evaluateIntakeFormState(portal, actor, {}, options?.limits)
      : undefined;
  // Strip hidden intake field metadata and hidden keys from the visitor wire projection DTO.
  const intake = rawIntake
    ? (() => {
        const visibleFields = rawIntake.fields.filter((f) => f.visible);
        const visibleEffectiveValues: Record<string, FormulaScalar> =
          Object.create(null);
        for (const f of visibleFields) {
          visibleEffectiveValues[f.columnId] =
            rawIntake.effectiveValues[f.columnId] ?? null;
        }
        return {
          ...rawIntake,
          effectiveValues: visibleEffectiveValues,
          fields: visibleFields,
        };
      })()
    : undefined;

  return {
    conditionReadColumns: validation.conditionReadColumns,
    hiddenColumnIds,
    hiddenRowCount: Math.max(0, targetTable.rows.length - projectedRows.length),
    projection: {
      approvalActions: (portal.approvalActions ?? []).map((a) => ({
        id: a.id,
        label: a.label,
        ...(a.variant ? { variant: a.variant } : {}),
      })),
      columns: projectedColumns,
      ...(portal.description ? { description: portal.description } : {}),
      ...(intake ? { intake } : {}),
      kind: portal.kind,
      name: portal.name,
      permissions: {
        canCreate,
        canModifySchema,
      },
      portalId: portal.id,
      rows: projectedRows,
      schemaLocked: !canModifySchema,
      tableId: portal.tableId,
    },
    totalSourceRows: targetTable.rows.length,
    visibleColumnIds,
  };
}

/** Projects portal view from `workspace`, `portal`, `actor`, `options` into a view-ready structure for the edge-safe engine. */
export function projectPortalView(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options?: PortalProjectOptions
): PortalProjectionResult {
  return projectPortalInternal(workspace, portal, actor, options).projection;
}

/** Runs simulate portal view as from `workspace`, `portal`, `targetActor`, `options` within the edge-safe engine. */
export function simulatePortalViewAs(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  targetActor: PortalActor,
  options?: PortalProjectOptions
): PortalViewAsSimulation {
  const internal = projectPortalInternal(
    workspace,
    portal,
    targetActor,
    options
  );
  const matchKey = portal.rowOwnerMatchKey ?? 'email';
  return {
    diagnostics: {
      actorRowOwnerIdentity: normalizePortalOwnerIdentity(
        targetActor,
        matchKey
      ),
      canCreate: internal.projection.permissions.canCreate,
      canModifySchema: internal.projection.permissions.canModifySchema,
      conditionReadColumns: internal.conditionReadColumns,
      hiddenColumnIds: internal.hiddenColumnIds,
      hiddenRowCount: internal.hiddenRowCount,
      rowOwnerBypass: isPortalRowOwnerBypass(portal, targetActor),
      schemaLockedForActor: internal.projection.schemaLocked,
      totalSourceRows: internal.totalSourceRows,
      visibleColumnIds: internal.visibleColumnIds,
      visibleRowCount: internal.projection.rows.length,
    },
    projection: internal.projection,
  };
}
