import type {
  DecimalValue,
  FormulaScalar,
  RecordFieldValue,
} from '../records/records-01';
import type {
  RelationalRow,
  RelationalWorkspaceInput,
} from '../records/records-09';
import {
  DEFAULT_MAX_PORTAL_ROWS,
  DEFAULT_RULE_STEP_LIMIT,
  isPlainRecord,
  isSafeNonEmptyId,
  isSafeScalarValue,
  isScalarColumn,
  normalizeCellScalar,
  type PortalActor,
  type PortalDefinition,
  type PortalMutationDecision,
  type PortalMutationInput,
  type PortalProjectionResult,
  type PortalProjectOptions,
  type PortalViewAsSimulation,
  toStoredRecordValue,
} from './portal-01';
import {
  evaluateConditionBoolean,
  evaluateTableFlag,
  isPortalRowOwnerBypass,
  matchesPortalRowOwner,
  normalizeOwnerCellToken,
  normalizePortalOwnerIdentity,
  rowToScalarRecord,
  validatePortalForWorkspace,
} from './portal-02';
import {
  canActorModifySchema,
  evaluateColumnFlag,
  evaluateIntakeFormState,
} from './portal-03';
import { projectPortalInternal } from './portal-04';

/** Projects portal view from `workspace`, `portal`, `actor`, `options` into a view-ready structure for the edge-safe engine. */
export function projectPortalView(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options?: PortalProjectOptions
): PortalProjectionResult {
  return projectPortalInternal(workspace, portal, actor, options).projection;
}

/** Evaluates portal mutation from `workspace`, `portal`, `actor`, `mutation` deterministically in the edge-safe engine. */
export function evaluatePortalMutation(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  mutation: PortalMutationInput,
  options?: PortalProjectOptions
): PortalMutationDecision {
  const validation = validatePortalForWorkspace(
    workspace,
    portal,
    options?.limits
  );
  if (!validation.ok) {
    return {
      code: 'portal-invalid-definition',
      ok: false,
      reason: validation.errors.join('; '),
    };
  }

  const maxRows = options?.maxRows ?? DEFAULT_MAX_PORTAL_ROWS;
  const totalRows = workspace.tables.reduce((s, t) => s + t.rows.length, 0);
  if (totalRows > maxRows) {
    return {
      code: 'portal-row-limit-exceeded',
      ok: false,
      reason: `Workspace row count exceeds portal limit (${maxRows})`,
    };
  }

  const ruleStepLimit = options?.ruleStepLimit ?? DEFAULT_RULE_STEP_LIMIT;
  const targetTable = workspace.tables.find(
    (t) => t.schema.id === portal.tableId
  );
  if (!targetTable) {
    return {
      code: 'portal-invalid-definition',
      ok: false,
      reason: `Target table '${portal.tableId}' not found in workspace`,
    };
  }
  const targetScalarIds = new Set(
    targetTable.schema.columns.filter(isScalarColumn).map((c) => c.id)
  );
  const editableAllowlist = portal.editableColumns
    ? new Set(portal.editableColumns)
    : null;
  const actionOnlySet = new Set(portal.actionOnlyColumns);
  const ownerColsSet = new Set(portal.rowOwnerColumns);
  const rowOwnerBypass = isPortalRowOwnerBypass(portal, actor);
  const matchKey = portal.rowOwnerMatchKey ?? 'email';

  if (mutation.kind === 'schema') {
    if (!canActorModifySchema(portal, actor, options?.limits, ruleStepLimit)) {
      return {
        code: 'portal-schema-locked',
        ok: false,
        reason: 'Schema modifications are locked for this visitor',
      };
    }
    return {
      changedColumns: [],
      kind: 'schema',
      ok: true,
    };
  }

  if (mutation.kind === 'delete') {
    if (!isSafeNonEmptyId(mutation.rowId)) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const existing = targetTable.rows.find((r) => r.id === mutation.rowId);
    if (
      !existing ||
      (options?.canReadTableRow &&
        !options.canReadTableRow(portal.tableId, existing)) ||
      !matchesPortalRowOwner(existing, portal, actor)
    ) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const rec = rowToScalarRecord(existing, targetTable.schema);
    const canRead = evaluateTableFlag(
      portal,
      portal.tableId,
      'R',
      ['user', 'rec'],
      { actor, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!canRead) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const canDelete = evaluateTableFlag(
      portal,
      portal.tableId,
      'D',
      ['user', 'rec'],
      { actor, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!canDelete) {
      return {
        code: 'portal-rule-denied',
        ok: false,
        reason: 'Delete permission denied by portal access rules',
      };
    }
    return {
      beforeRow: existing,
      changedColumns: [],
      kind: 'delete',
      ok: true,
      rowId: existing.id,
    };
  }

  if (mutation.kind === 'update') {
    if (!isSafeNonEmptyId(mutation.rowId)) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const existing = targetTable.rows.find((r) => r.id === mutation.rowId);
    if (
      !existing ||
      (options?.canReadTableRow &&
        !options.canReadTableRow(portal.tableId, existing)) ||
      !matchesPortalRowOwner(existing, portal, actor)
    ) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }
    const rec = rowToScalarRecord(existing, targetTable.schema);
    const canRead = evaluateTableFlag(
      portal,
      portal.tableId,
      'R',
      ['user', 'rec'],
      { actor, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!canRead) {
      return {
        code: 'portal-row-not-found-or-denied',
        ok: false,
        reason: 'Row not found or access denied',
      };
    }

    let effectivePatch: Record<string, FormulaScalar>;
    let isActionUpdate = false;

    if (mutation.actionId !== undefined) {
      if (mutation.patch && Object.keys(mutation.patch).length > 0) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason: 'Action updates cannot include additional raw cell patches',
        };
      }
      const action = (portal.approvalActions ?? []).find(
        (a) => a.id === mutation.actionId
      );
      if (!action) {
        return {
          code: 'portal-action-denied',
          ok: false,
          reason: 'Approval action not found or denied',
        };
      }
      // Re-evaluate action.visibleWhen server-side against post-ACL readable cells.
      const preProjection = projectPortalView(
        workspace,
        portal,
        actor,
        options
      );
      const projectedExisting = preProjection.rows.find(
        (r) => r.id === existing.id
      );
      if (!projectedExisting) {
        return {
          code: 'portal-row-not-found-or-denied',
          ok: false,
          reason: 'Row not found or access denied',
        };
      }
      if (action.visibleWhen) {
        const authCols = new Set(Object.keys(projectedExisting.cells));
        const visOut = evaluateConditionBoolean(
          action.visibleWhen,
          ['user', 'rec'],
          { actor, rec: projectedExisting.cells, scalarColumns: authCols },
          options?.limits,
          ruleStepLimit
        );
        if (!visOut.ok || !visOut.value) {
          return {
            code: 'portal-action-denied',
            ok: false,
            reason: 'Approval action is not available for this row',
          };
        }
      }
      effectivePatch = Object.create(null);
      for (const [k, v] of Object.entries(action.setCells)) {
        effectivePatch[k] = normalizeCellScalar(v);
      }
      isActionUpdate = true;
    } else {
      if (!mutation.patch || !isPlainRecord(mutation.patch)) {
        return {
          code: 'portal-invalid-payload',
          ok: false,
          reason: 'Update mutation requires a non-empty patch object',
        };
      }
      const keys = Object.keys(mutation.patch);
      if (keys.length === 0) {
        return {
          code: 'portal-invalid-payload',
          ok: false,
          reason: 'Update patch must include at least one column',
        };
      }
      effectivePatch = Object.create(null);
      // Key-presence-first check BEFORE comparing values (zero value/existence oracle).
      for (const key of keys) {
        if (!isSafeNonEmptyId(key)) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable in this portal',
          };
        }
        const rawVal = mutation.patch[key];
        if (rawVal === undefined || !isSafeScalarValue(rawVal)) {
          return {
            code: 'portal-invalid-payload',
            ok: false,
            reason: `Invalid scalar value for column '${key}'`,
          };
        }
        if (!rowOwnerBypass && ownerColsSet.has(key)) {
          return {
            code: 'portal-row-owner-spoof',
            ok: false,
            reason: 'Row owner columns cannot be modified by visitors',
          };
        }
        if (portal.createdByColumn && key === portal.createdByColumn) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Creator provenance column is immutable',
          };
        }
        if (
          !targetScalarIds.has(key) ||
          actionOnlySet.has(key) ||
          (editableAllowlist && !editableAllowlist.has(key)) ||
          (options?.canWriteTableField &&
            !options.canWriteTableField(portal.tableId, key))
        ) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable in this portal',
          };
        }
        // Also require column readability on this row so visitors cannot blind-write hidden columns.
        const colReadable =
          (!portal.visibleColumns || portal.visibleColumns.includes(key)) &&
          (!options?.canReadTableField ||
            options.canReadTableField(portal.tableId, key)) &&
          evaluateColumnFlag(
            portal,
            portal.tableId,
            key,
            'R',
            true,
            ['user', 'rec'],
            { actor, rec, scalarColumns: targetScalarIds },
            options?.limits,
            ruleStepLimit
          );
        if (!colReadable) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable in this portal',
          };
        }
        effectivePatch[key] = normalizeCellScalar(rawVal);
      }
    }

    // For action updates, still block non-bypass owner column changes and business write denies.
    if (isActionUpdate) {
      for (const key of Object.keys(effectivePatch)) {
        if (!rowOwnerBypass && ownerColsSet.has(key)) {
          return {
            code: 'portal-row-owner-spoof',
            ok: false,
            reason: 'Action cannot alter row owner column',
          };
        }
        if (portal.createdByColumn && key === portal.createdByColumn) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Action cannot alter creator provenance column',
          };
        }
        if (
          options?.canWriteTableField &&
          !options.canWriteTableField(portal.tableId, key)
        ) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable by this principal',
          };
        }
      }
    }

    const newRec: Record<string, FormulaScalar> = { ...rec };
    const changedColumns = Object.keys(effectivePatch).sort();
    for (const key of changedColumns) {
      newRec[key] = effectivePatch[key];
    }

    const tableCanUpdate = evaluateTableFlag(
      portal,
      portal.tableId,
      'U',
      ['user', 'rec', 'newRec'],
      { actor, newRec, rec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!tableCanUpdate) {
      return {
        code: 'portal-rule-denied',
        ok: false,
        reason: 'Update denied by portal cell-condition access rules',
      };
    }

    for (const key of changedColumns) {
      const colAllowed = evaluateColumnFlag(
        portal,
        portal.tableId,
        key,
        'U',
        tableCanUpdate,
        ['user', 'rec', 'newRec'],
        { actor, newRec, rec, scalarColumns: targetScalarIds },
        options?.limits,
        ruleStepLimit
      );
      if (!colAllowed) {
        return {
          code: 'portal-rule-denied',
          ok: false,
          reason: `Update to column '${key}' denied by portal access rules`,
        };
      }
    }

    // Preserve all untouched stored cells (including hidden cells and relation links).
    const nextCells: Record<
      string,
      DecimalValue | RecordFieldValue | readonly string[]
    > = {
      ...existing.cells,
    };
    for (const key of changedColumns) {
      nextCells[key] = toStoredRecordValue(effectivePatch[key]);
    }
    const nextRow: RelationalRow = { cells: nextCells, id: existing.id };

    const updatedWorkspace: RelationalWorkspaceInput = {
      ...workspace,
      tables: workspace.tables.map((t) =>
        t.schema.id === portal.tableId
          ? {
              ...t,
              rows: t.rows.map((r) => (r.id === existing.id ? nextRow : r)),
            }
          : t
      ),
    };
    const postProjection = projectPortalView(
      updatedWorkspace,
      portal,
      actor,
      options
    );
    const projectedRow = postProjection.rows.find((r) => r.id === existing.id);

    return {
      beforeRow: existing,
      changedColumns,
      kind: 'update',
      nextRow,
      ok: true,
      ...(projectedRow ? { projectedRow } : {}),
      rowId: existing.id,
    };
  }

  // kind === 'create'
  if (!isSafeNonEmptyId(mutation.rowId)) {
    return {
      code: 'portal-invalid-payload',
      ok: false,
      reason: 'Create mutation requires a valid server-assigned rowId',
    };
  }
  if (!isPlainRecord(mutation.cells)) {
    return {
      code: 'portal-invalid-payload',
      ok: false,
      reason: 'Create mutation requires a cells object',
    };
  }
  if (targetTable.rows.some((r) => r.id === mutation.rowId)) {
    return {
      code: 'portal-invalid-payload',
      ok: false,
      reason: 'Row ID already exists',
    };
  }

  const submittedValues: Record<string, FormulaScalar> = Object.create(null);

  if (portal.intake) {
    const intakeEval = evaluateIntakeFormState(
      portal,
      actor,
      mutation.cells,
      options?.limits
    );
    if (intakeEval.lockedTamperedColumns.length > 0) {
      return {
        code: 'portal-locked-field-tamper',
        fieldErrors: intakeEval.fieldErrors,
        ok: false,
        reason: `Locked intake fields cannot be altered: ${intakeEval.lockedTamperedColumns.join(', ')}`,
      };
    }
    if (intakeEval.hiddenSubmittedColumns.length > 0) {
      return {
        code: 'portal-hidden-field-submitted',
        ok: false,
        reason: `Hidden intake fields cannot be submitted: ${intakeEval.hiddenSubmittedColumns.join(', ')}`,
      };
    }
    if (intakeEval.unknownSubmittedColumns.length > 0) {
      return {
        code: 'portal-column-write-denied',
        ok: false,
        reason: 'Submission contains columns outside the intake form schema',
      };
    }
    if (!intakeEval.ok) {
      return {
        code: 'portal-validation-failed',
        fieldErrors: intakeEval.fieldErrors,
        ok: false,
        reason: 'Intake form validation failed',
      };
    }
    for (const field of intakeEval.fields) {
      if (field.visible) {
        submittedValues[field.columnId] =
          intakeEval.effectiveValues[field.columnId];
      }
    }
  } else {
    for (const [key, rawVal] of Object.entries(mutation.cells)) {
      if (!isSafeNonEmptyId(key) || !targetScalarIds.has(key)) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason: 'Column is not writable in this portal',
        };
      }
      if (rawVal === undefined || !isSafeScalarValue(rawVal)) {
        return {
          code: 'portal-invalid-payload',
          ok: false,
          reason: `Invalid scalar value for column '${key}'`,
        };
      }
      if (
        portal.createdByColumn &&
        key === portal.createdByColumn &&
        !ownerColsSet.has(key)
      ) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason:
            'Creator provenance column is server-stamped and cannot be submitted',
        };
      }
      if (
        !ownerColsSet.has(key) &&
        ((editableAllowlist && !editableAllowlist.has(key)) ||
          actionOnlySet.has(key) ||
          (portal.visibleColumns && !portal.visibleColumns.includes(key)) ||
          (options?.canReadTableField &&
            !options.canReadTableField(portal.tableId, key)))
      ) {
        return {
          code: 'portal-column-write-denied',
          ok: false,
          reason: 'Column is not writable on create',
        };
      }
      if (!ownerColsSet.has(key)) {
        const colReadableOnCreate = evaluateColumnFlag(
          portal,
          portal.tableId,
          key,
          'R',
          true,
          ['user'],
          { actor, scalarColumns: targetScalarIds },
          options?.limits,
          ruleStepLimit
        );
        if (!colReadableOnCreate) {
          return {
            code: 'portal-column-write-denied',
            ok: false,
            reason: 'Column is not writable on create',
          };
        }
      }
      submittedValues[key] = normalizeCellScalar(rawVal);
    }
  }

  // Row Owner anti-spoof & server stamping on Create.
  let creatorStampedByOwnerBlock = false;
  if (portal.rowOwnerColumns && portal.rowOwnerColumns.length > 0) {
    if (!rowOwnerBypass) {
      const identity = normalizePortalOwnerIdentity(actor, matchKey);
      if (!identity) {
        return {
          code: 'portal-row-owner-spoof',
          ok: false,
          reason: `Visitor lacks a valid ${matchKey} identity for Row Owner stamping`,
        };
      }
      for (const ownerCol of portal.rowOwnerColumns) {
        if (Object.hasOwn(mutation.cells, ownerCol)) {
          const rawOwner = mutation.cells[ownerCol];
          if (rawOwner !== undefined && rawOwner !== null && rawOwner !== '') {
            const token = normalizeOwnerCellToken(rawOwner, matchKey);
            if (token === null || token !== identity) {
              return {
                code: 'portal-row-owner-spoof',
                ok: false,
                reason:
                  'Submitted row owner does not match authenticated visitor',
              };
            }
          }
        }
      }
      submittedValues[portal.rowOwnerColumns[0]] = identity;
      if (portal.rowOwnerColumns[0] === portal.createdByColumn) {
        creatorStampedByOwnerBlock = true;
      }
    } else if (!Object.hasOwn(submittedValues, portal.rowOwnerColumns[0])) {
      const identity = normalizePortalOwnerIdentity(actor, matchKey);
      if (identity) {
        submittedValues[portal.rowOwnerColumns[0]] = identity;
        if (portal.rowOwnerColumns[0] === portal.createdByColumn) {
          creatorStampedByOwnerBlock = true;
        }
      }
    }
  }

  // Always server-stamp createdByColumn with the authenticated actor's identity
  // unless the Row Owner block already stamped that same column with the actor's identity.
  if (portal.createdByColumn) {
    if (
      !ownerColsSet.has(portal.createdByColumn) &&
      Object.hasOwn(mutation.cells, portal.createdByColumn)
    ) {
      return {
        code: 'portal-column-write-denied',
        ok: false,
        reason:
          'Creator provenance column is server-stamped and cannot be submitted',
      };
    }
    if (!creatorStampedByOwnerBlock) {
      const stamp =
        normalizePortalOwnerIdentity(actor, 'email') ??
        normalizePortalOwnerIdentity(actor, 'id') ??
        actor.id;
      submittedValues[portal.createdByColumn] = stamp;
    }
  }

  // Check Business write allowlist on submitted columns (excluding server-stamped owner/creator).
  for (const key of Object.keys(submittedValues)) {
    const isServerStamped =
      key === portal.createdByColumn ||
      (!rowOwnerBypass && ownerColsSet.has(key));
    if (
      !isServerStamped &&
      options?.canWriteTableField &&
      !options.canWriteTableField(portal.tableId, key)
    ) {
      return {
        code: 'portal-column-write-denied',
        ok: false,
        reason: 'Column is not writable by this principal',
      };
    }
  }

  // Build exact newRec that will commit and evaluate C rules.
  const newRec: Record<string, FormulaScalar> = Object.create(null);
  for (const col of targetTable.schema.columns) {
    if (!isScalarColumn(col)) continue;
    newRec[col.id] = Object.hasOwn(submittedValues, col.id)
      ? submittedValues[col.id]
      : null;
  }

  const tableCanCreate = evaluateTableFlag(
    portal,
    portal.tableId,
    'C',
    ['user', 'newRec'],
    { actor, newRec, scalarColumns: targetScalarIds },
    options?.limits,
    ruleStepLimit
  );
  if (!tableCanCreate) {
    return {
      code: 'portal-rule-denied',
      ok: false,
      reason: 'Create denied by portal access rules',
    };
  }

  const writtenColumns = Object.keys(submittedValues).sort();
  for (const colId of writtenColumns) {
    const isServerStamped =
      colId === portal.createdByColumn ||
      (!rowOwnerBypass && ownerColsSet.has(colId));
    if (isServerStamped) continue;
    const colOk = evaluateColumnFlag(
      portal,
      portal.tableId,
      colId,
      'C',
      tableCanCreate,
      ['user', 'newRec'],
      { actor, newRec, scalarColumns: targetScalarIds },
      options?.limits,
      ruleStepLimit
    );
    if (!colOk) {
      return {
        code: 'portal-rule-denied',
        ok: false,
        reason: `Create for column '${colId}' denied by portal access rules`,
      };
    }
  }

  const storedCells: Record<string, DecimalValue | RecordFieldValue> =
    Object.create(null);
  for (const key of writtenColumns) {
    storedCells[key] = toStoredRecordValue(submittedValues[key]);
  }
  const nextRow: RelationalRow = { cells: storedCells, id: mutation.rowId };

  const updatedWorkspace: RelationalWorkspaceInput = {
    ...workspace,
    tables: workspace.tables.map((t) =>
      t.schema.id === portal.tableId ? { ...t, rows: [...t.rows, nextRow] } : t
    ),
  };
  const postProjection = projectPortalView(
    updatedWorkspace,
    portal,
    actor,
    options
  );
  const projectedRow = postProjection.rows.find((r) => r.id === nextRow.id);

  return {
    changedColumns: writtenColumns,
    kind: 'create',
    nextRow,
    ok: true,
    ...(projectedRow ? { projectedRow } : {}),
    rowId: nextRow.id,
  };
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
