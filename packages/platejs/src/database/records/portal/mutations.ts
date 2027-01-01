import { isRecord } from '../../../internal/engine-kit';
import { toFieldValue } from '../records/projection';
import type {
  RelationalRow,
  RelationalWorkspaceInput,
} from '../records/relations';
import { isFormulaError, type FormulaScalar } from '../records/scalars';
import { isSafeScalarValue, type Values } from './conditions';
import { evaluateIntakeFormState } from './intake';
import type {
  PortalActor,
  PortalDefinition,
  PortalMutationDecision,
  PortalMutationInput,
  PortalMutationRefusalCode,
  PortalProjectOptions,
} from './model';
import {
  normalizePortalOwnerIdentity,
  ownerToken,
  PortalAccess,
  rowToScalarRecord,
} from './permissions';
import {
  DEFAULT_MAX_PORTAL_ROWS,
  normalizeCells,
  projectPortalView,
} from './projection';
import { isSafeNonEmptyId, validatePortalForWorkspace } from './validation';

type Mutation<Kind> = Extract<PortalMutationInput, { kind: Kind }>;
type Refused = Extract<PortalMutationDecision, { ok: false }>;
type Written = Readonly<{ ok: true; values: Values }> | Refused;

const deny = (
  code: PortalMutationRefusalCode,
  reason: string,
  fieldErrors?: Refused['fieldErrors']
): Refused => ({
  code,
  ...(fieldErrors ? { fieldErrors } : {}),
  ok: false,
  reason,
});
/** A row that the visitor can't see gets the same answer as one that isn't there. */
const NO_ROW =
  /*#__PURE__*/
  deny('portal-row-not-found-or-denied', 'Row not found or access denied');
const NO_COLUMN =
  /*#__PURE__*/
  deny('portal-column-write-denied', 'Column is not writable in this portal');
const invalidValue = (column: string) =>
  deny('portal-invalid-payload', `Invalid scalar value for column '${column}'`);

/** Evaluates portal mutation from `workspace`, `portal`, `actor`, `mutation` deterministically in the edge-safe engine. */
export function evaluatePortalMutation(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  mutation: PortalMutationInput,
  options: PortalProjectOptions = {}
): PortalMutationDecision {
  const { limits, maxRows = DEFAULT_MAX_PORTAL_ROWS } = options;
  const validation = validatePortalForWorkspace(workspace, portal, limits);
  const target = workspace.tables.find(
    ({ schema }) => schema.id === portal.tableId
  );
  if (!validation.ok || !target) {
    const errors = validation.ok ? [] : validation.errors;
    return deny('portal-invalid-definition', errors.join('; '));
  }
  const rowCount = workspace.tables.reduce((sum, t) => sum + t.rows.length, 0);
  if (rowCount > maxRows) {
    return deny(
      'portal-row-limit-exceeded',
      `Workspace row count exceeds portal limit (${maxRows})`
    );
  }
  const access = new PortalAccess(portal, actor, options);

  /** Stores the cells, and shows the visitor what they then see of the row. */
  const commit = (
    kind: 'create' | 'update',
    written: Values,
    { cells = {}, id }: Partial<RelationalRow> & Pick<RelationalRow, 'id'>,
    beforeRow?: RelationalRow
  ): PortalMutationDecision => {
    const changedColumns = Object.keys(written).sort();
    const stored = changedColumns.map((column) => {
      const value = written[column];
      return [column, isFormulaError(value) ? null : toFieldValue(value)];
    });
    const nextRow: RelationalRow = {
      cells: { ...cells, ...Object.fromEntries(stored) },
      id,
    };
    const rows = beforeRow
      ? target.rows.map((row) => (row === beforeRow ? nextRow : row))
      : [...target.rows, nextRow];
    const tables = workspace.tables.map((table) =>
      table === target ? { ...table, rows } : table
    );
    const next = { ...workspace, tables };
    const projectedRow = projectPortalView(
      next,
      portal,
      actor,
      options
    ).rows.find((row) => row.id === id);
    return {
      ...(beforeRow ? { beforeRow } : {}),
      changedColumns,
      kind,
      nextRow,
      ok: true,
      ...(projectedRow ? { projectedRow } : {}),
      rowId: id,
    };
  };

  /** The values that an approval action sets, if the visitor is offered it on this row. */
  const readAction = (
    { actionId, patch }: Mutation<'update'>,
    row: RelationalRow
  ): Written => {
    if (patch && Object.keys(patch).length > 0) {
      return deny(
        'portal-column-write-denied',
        'Action updates cannot include additional raw cell patches'
      );
    }
    const action = portal.approvalActions?.find(({ id }) => id === actionId);
    const unavailable = deny(
      'portal-action-denied',
      'Approval action not found or denied'
    );
    if (!action) return unavailable;
    const view = projectPortalView(workspace, portal, actor, options);
    const seen = view.rows.find(({ id }) => id === row.id);
    if (!seen) return NO_ROW;
    const isOffered =
      !action.visibleWhen ||
      access.test(action.visibleWhen, { rec: seen.cells }) === true;
    return isOffered
      ? { ok: true, values: normalizeCells(action.setCells) }
      : unavailable;
  };
  /**
   * The values that a visitor typed. This looks at which columns are there before it looks at any value, so nobody can
   * learn a hidden value from an update that changes nothing.
   */
  const readPatch = ({ patch }: Mutation<'update'>, rec: Values): Written => {
    if (!isRecord(patch) || Object.keys(patch).length === 0) {
      return deny(
        'portal-invalid-payload',
        'Update mutation requires a non-empty patch object'
      );
    }
    for (const [column, raw] of Object.entries(patch)) {
      if (!isSafeNonEmptyId(column)) return NO_COLUMN;
      if (!isSafeScalarValue(raw)) return invalidValue(column);
      const guarded = access.guard(column);
      if (guarded) return deny(...guarded);
      const isOpen =
        access.isEditable(column, rec) &&
        access.allowsColumn(column, 'R', { rec });
      if (!isOpen) return NO_COLUMN;
    }
    return { ok: true, values: normalizeCells(patch) };
  };
  const change = (
    request: Mutation<'delete' | 'update'>
  ): PortalMutationDecision => {
    const row = target.rows.find(({ id }) => id === request.rowId);
    if (!row || !access.seesRow(target, row)) return NO_ROW;
    const rec = rowToScalarRecord(row, target.schema);
    if (request.kind === 'delete') {
      return access.allows('D', { rec })
        ? {
            beforeRow: row,
            changedColumns: [],
            kind: 'delete',
            ok: true,
            rowId: row.id,
          }
        : deny(
            'portal-rule-denied',
            'Delete permission denied by portal access rules'
          );
    }
    const written =
      request.actionId === undefined
        ? readPatch(request, rec)
        : readAction(request, row);
    if (!written.ok) return written;
    const { values } = written;
    const facts = { newRec: { ...rec, ...values }, rec };
    const refusal = access.refuses('U', facts, Object.keys(values));
    return refusal ? deny(...refusal) : commit('update', values, row, row);
  };

  /** The values of a new row, before the server adds its own. */
  const readCells = (cells: Readonly<Record<string, unknown>>): Written => {
    if (!portal.intake) {
      const blank = rowToScalarRecord({ cells: {} }, target.schema);
      for (const [column, raw] of Object.entries(cells)) {
        if (!Object.hasOwn(blank, column)) return NO_COLUMN;
        if (!isSafeScalarValue(raw)) return invalidValue(column);
        const isOpen =
          column !== portal.createdByColumn &&
          access.isEditable(column, blank) &&
          access.allowsColumn(column, 'R', {});
        if (!isOpen && !access.owners.has(column)) return NO_COLUMN;
      }
      return { ok: true, values: normalizeCells(cells) };
    }
    const form = evaluateIntakeFormState(portal, actor, cells, limits);
    const { fieldErrors, hiddenSubmittedColumns, lockedTamperedColumns } = form;
    if (lockedTamperedColumns.length > 0) {
      const reason = `Locked intake fields cannot be altered: ${lockedTamperedColumns.join(', ')}`;
      return deny('portal-locked-field-tamper', reason, fieldErrors);
    }
    if (hiddenSubmittedColumns.length > 0) {
      const reason = `Hidden intake fields cannot be submitted: ${hiddenSubmittedColumns.join(', ')}`;
      return deny('portal-hidden-field-submitted', reason);
    }
    if (form.unknownSubmittedColumns.length > 0) return NO_COLUMN;
    if (!form.ok) {
      const reason = 'Intake form validation failed';
      return deny('portal-validation-failed', reason, fieldErrors);
    }
    const visible = form.fields.filter((field) => field.visible);
    const values = visible.map(({ columnId, value }) => [columnId, value]);
    return { ok: true, values: Object.fromEntries(values) };
  };
  /** Writes who owns and who made the row. A visitor may only repeat their own name. */
  const stamp = (
    cells: Readonly<Record<string, unknown>>,
    values: Values
  ): Written => {
    const { createdByColumn, rowOwnerColumns = [], rowOwnerMatchKey } = portal;
    const [ownerColumn] = rowOwnerColumns;
    const stamped: Record<string, FormulaScalar> = { ...values };
    const answer = { ok: true, values: stamped } as const;
    const name = normalizePortalOwnerIdentity(actor, rowOwnerMatchKey);
    let isOwnerStamped = false;
    if (ownerColumn !== undefined && !access.isBypass) {
      const isSpoofed = rowOwnerColumns.some((column) => {
        const raw = Object.hasOwn(cells, column) ? cells[column] : null;
        const token = ownerToken(raw, rowOwnerMatchKey ?? 'email');
        return (raw ?? '') !== '' && token !== name;
      });
      if (!name || isSpoofed) {
        return deny(
          'portal-row-owner-spoof',
          'The row owner has to be the authenticated visitor'
        );
      }
    }
    if (ownerColumn !== undefined && name) {
      isOwnerStamped = !access.isBypass || !Object.hasOwn(stamped, ownerColumn);
      if (isOwnerStamped) stamped[ownerColumn] = name;
    }
    if (!createdByColumn) return answer;
    const isOwn = access.owners.has(createdByColumn);
    if (!isOwn && Object.hasOwn(cells, createdByColumn)) return NO_COLUMN;
    if (!isOwnerStamped || createdByColumn !== ownerColumn) {
      stamped[createdByColumn] =
        normalizePortalOwnerIdentity(actor) ??
        normalizePortalOwnerIdentity(actor, 'id') ??
        actor.id;
    }
    return answer;
  };
  const create = ({
    cells,
    rowId,
  }: Mutation<'create'>): PortalMutationDecision => {
    const isFree = target.rows.every(({ id }) => id !== rowId);
    if (!isSafeNonEmptyId(rowId) || !isRecord(cells) || !isFree) {
      return deny(
        'portal-invalid-payload',
        'Create mutation requires a cells object and a new row id from the server'
      );
    }
    const typed = readCells(cells);
    const written = typed.ok ? stamp(cells, typed.values) : typed;
    if (!written.ok) return written;
    const { values } = written;
    const newRec = {
      ...rowToScalarRecord({ cells: {} }, target.schema),
      ...values,
    };
    const own = Object.keys(values).filter(
      (column) =>
        column !== portal.createdByColumn &&
        (access.isBypass || !access.owners.has(column))
    );
    const refusal = access.refuses('C', { newRec }, own);
    return refusal ? deny(...refusal) : commit('create', values, { id: rowId });
  };

  if (mutation.kind === 'create') return create(mutation);
  if (mutation.kind !== 'schema') return change(mutation);
  return access.canModifySchema()
    ? { changedColumns: [], kind: 'schema', ok: true }
    : deny(
        'portal-schema-locked',
        'Schema modifications are locked for this visitor'
      );
}
