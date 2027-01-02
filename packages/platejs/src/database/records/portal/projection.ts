import {
  columnKey,
  extractRelationalDependencies,
  indexWorkspace,
} from '../records/dependencies';
import { evaluateRelationalWorkspace } from '../records/relational-evaluation';
import {
  isScalarColumn,
  type RelationalColumnDef,
  type RelationalRow,
  type RelationalTableInput,
  type RelationalWorkspaceInput,
} from '../records/relations';
import {
  normalizeCanonicalScalar,
  type FormulaLimits,
  type FormulaScalar,
} from '../records/scalars';
import { evaluateIntakeFormState } from './intake';
import type {
  PortalActor,
  PortalDefinition,
  PortalProjectOptions,
  PortalProjectedRow,
  PortalProjectionResult,
  PortalViewAsSimulation,
} from './model';
import {
  isPortalRowOwnerBypass,
  normalizePortalOwnerIdentity,
  PortalAccess,
  rowToScalarRecord,
} from './permissions';
import { validatePortalForWorkspace } from './validation';

export const DEFAULT_MAX_PORTAL_ROWS = 5000;
/** A formula that can read the other rows of a column. */
const ACROSS_ROWS =
  /\b(?:SUM|AVG|MEAN|MIN|MAX|COUNT|UNIQUE|SUMIF|COUNTIF|XLOOKUP|MATCH|INDEX)\s*\(/i;

/** What the actor can read, before any formula runs. */
interface Readable {
  /** The columns, as keys with their table. */
  readonly columns: Set<string>;
  /** The columns of the portal that some of its rows hide. */
  readonly conditional: Set<string>;
  /** What each row of the portal hides, by its id. */
  readonly hidden: Map<string, Set<string>>;
  readonly rows: ReadonlyMap<string, readonly RelationalRow[]>;
}
function findReadable(
  { tables }: RelationalWorkspaceInput,
  { tableId }: PortalDefinition,
  access: PortalAccess
): Readable {
  const columns = new Set<string>();
  const conditional = new Set<string>();
  const hidden = new Map<string, Set<string>>();
  const rows = new Map<string, readonly RelationalRow[]>();
  for (const table of tables) {
    const { columns: all, id } = table.schema;
    const isTarget = id === tableId;
    const seen = table.rows.filter((row) => access.seesRow(table, row));
    const facts = seen.map((row) => ({
      rec: rowToScalarRecord(row, table.schema),
    }));
    rows.set(id, seen);
    if (isTarget) for (const row of seen) hidden.set(row.id, new Set());
    for (const col of all.filter((item) => access.showsColumn(id, item.id))) {
      const key = columnKey(id, col.id);
      const denied = seen.filter(
        (_, at) => !access.allowsColumn(col.id, 'R', facts[at], id)
      );
      if (seen.length === 0) {
        const isOpen =
          (isTarget && access.hasConditionalRead(col.id)) ||
          access.allowsColumn(col.id, 'R', isTarget ? { rec: {} } : {}, id);
        if (isOpen) columns.add(key);
      } else if (denied.length < (isTarget ? seen.length : 1)) {
        columns.add(key);
      }
      if (!isTarget || denied.length === 0) continue;
      conditional.add(col.id);
      for (const row of denied) hidden.get(row.id)?.add(col.id);
    }
  }
  return { columns, conditional, hidden, rows };
}

/**
 * Takes out every column that computes with a hidden one. Gives back, for a column of the portal that stays, the
 * conditional columns that it reads on its own row.
 */
function hideDerived(
  workspace: RelationalWorkspaceInput,
  { tableId }: PortalDefinition,
  { columns, conditional }: Readable,
  limits: FormulaLimits | undefined
) {
  const { dependenciesByNode, primaryDisplayDeps } =
    extractRelationalDependencies(workspace, limits);
  const mixesRows = new Map<string, boolean>();
  const tainted = new Set<string>();
  for (const { schema } of workspace.tables) {
    for (const col of schema.columns) {
      const key = columnKey(schema.id, col.id);
      if (!columns.has(key)) tainted.add(key);
      mixesRows.set(
        key,
        col.kind === 'rollup' ||
          col.kind === 'lookup' ||
          (col.kind === 'formula' && ACROSS_ROWS.test(col.formula))
      );
    }
  }
  const nodes = Object.entries(dependenciesByNode).map(([key, needs]) => {
    const label = primaryDisplayDeps[key];
    const reads = needs.map((ref) => columnKey(ref.tableId, ref.columnId));
    const shows = label ? [columnKey(label.tableId, label.columnId)] : [];
    return { key, reads, shows };
  });
  // A value that some rows hide must not come back through a sum or a lookup over all of them.
  const partly = new Set(
    [...conditional].map((column) => columnKey(tableId, column))
  );
  for (let size = -1; size !== tainted.size + partly.size;) {
    size = tainted.size + partly.size;
    for (const { key, reads, shows } of nodes) {
      const isPartly = reads.some((read) => partly.has(read));
      if (
        [...reads, ...shows].some((read) => tainted.has(read)) ||
        (isPartly && mixesRows.get(key))
      ) {
        tainted.add(key);
      } else if (isPartly) partly.add(key);
    }
  }
  for (const key of tainted) columns.delete(key);

  return (column: string): readonly string[] => {
    const origins: string[] = [];
    const seen = new Set([column]);
    for (const name of seen) {
      for (const ref of dependenciesByNode[columnKey(tableId, name)] ?? []) {
        if (ref.tableId !== tableId) continue;
        if (conditional.has(ref.columnId)) origins.push(ref.columnId);
        else seen.add(ref.columnId);
      }
    }
    return origins;
  };
}

/** The workspace as if nothing hidden was ever in it, so that no formula, link or sum can tell. */
function withoutHidden(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  { columns: readable, conditional, hidden, rows }: Readable
): RelationalWorkspaceInput {
  const ids = new Map(
    [...rows].map(([table, list]) => [table, new Set(list.map(({ id }) => id))])
  );
  const sanitize = ({ schema }: RelationalTableInput): RelationalTableInput => {
    const isReadable = (column: string) =>
      readable.has(columnKey(schema.id, column));
    // No rule can name a back-link, so nobody gets one.
    const columns = schema.columns
      .filter(({ id }) => isReadable(id))
      .map((col): RelationalColumnDef =>
        col.kind === 'relation' && col.twoWay ? { ...col, twoWay: false } : col
      );
    const { primaryColumn } = schema;
    const label =
      primaryColumn && isReadable(primaryColumn)
        ? primaryColumn
        : columns[0]?.id;
    return {
      rows: (rows.get(schema.id) ?? []).map((row) => {
        const denied =
          schema.id === portal.tableId ? hidden.get(row.id) : undefined;
        const cells: Record<string, RelationalRow['cells'][string]> =
          Object.create(null);
        for (const col of columns) {
          const raw = denied?.has(col.id) ? null : (row.cells[col.id] ?? null);
          if (isScalarColumn(col)) cells[col.id] = raw;
          else if (col.kind === 'relation') {
            const links: readonly unknown[] = Array.isArray(raw) ? raw : [raw];
            cells[col.id] = links.filter(
              (id): id is string =>
                typeof id === 'string' && !!ids.get(col.targetTable)?.has(id)
            );
          }
        }
        return { cells, id: row.id };
      }),
      schema: {
        columns,
        id: schema.id,
        name: schema.name,
        ...(label ? { primaryColumn: label } : {}),
      },
    };
  };
  const { tableNamed } = indexWorkspace(workspace);
  const ranges = Object.entries(workspace.namedRanges ?? {}).filter(
    ([, { ref, table }]) => {
      const id = tableNamed(table)?.schema.id;
      return (
        id !== undefined &&
        readable.has(columnKey(id, ref)) &&
        !(id === portal.tableId && conditional.has(ref))
      );
    }
  );
  return {
    namedRanges: Object.fromEntries(ranges),
    tables: workspace.tables.map(sanitize),
  };
}

function project(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options: PortalProjectOptions = {}
) {
  const { approvalActions = [], defaultFilter, tableId } = portal;
  const { limits, maxRows = DEFAULT_MAX_PORTAL_ROWS } = options;
  const answer = (
    projection: Pick<
      PortalProjectionResult,
      'columns' | 'permissions' | 'rows'
    > &
      Partial<PortalProjectionResult>
  ): PortalProjectionResult => ({
    approvalActions: [],
    ...(portal.description ? { description: portal.description } : {}),
    kind: portal.kind,
    name: portal.name,
    portalId: portal.id,
    schemaLocked: !projection.permissions.canModifySchema,
    tableId,
    ...projection,
  });
  const nothing = (why: 'budgetExceeded' | 'invalidPortal') => ({
    conditionReadColumns: [],
    hiddenColumnIds: [],
    projection: answer({
      columns: [],
      permissions: { canCreate: false, canModifySchema: false },
      rows: [],
      schemaLocked: portal.schemaLocked !== false,
      [why]: true,
    }),
    totalSourceRows: 0,
  });
  const validation = validatePortalForWorkspace(workspace, portal, limits);
  const target = workspace.tables.find(({ schema }) => schema.id === tableId);
  if (!validation.ok || !target) return nothing('invalidPortal');
  const rowCount = workspace.tables.reduce((sum, t) => sum + t.rows.length, 0);
  if (rowCount > maxRows) return nothing('budgetExceeded');

  const access = new PortalAccess(portal, actor, options);
  const readable = findReadable(workspace, portal, access);
  const originsOf = hideDerived(workspace, portal, readable, limits);
  const evaluation = evaluateRelationalWorkspace(
    withoutHidden(workspace, portal, readable),
    {
      ...options.relationalLimits,
      limits: options.relationalLimits?.limits ?? limits,
    }
  );
  if (evaluation.budgetExceeded) return nothing('budgetExceeded');
  const evaluated = new Map(
    evaluation.tables[tableId]?.rows.map((row) => [row.id, row])
  );
  const columns = target.schema.columns
    .filter(({ id }) => readable.columns.has(columnKey(tableId, id)))
    .map((col) => ({ col, origins: originsOf(col.id) }));

  const projectRow = (row: RelationalRow): PortalProjectedRow | null => {
    const { links = {}, values = {} } = evaluated.get(row.id) ?? {};
    const hidden = readable.hidden.get(row.id) ?? new Set();
    const full = rowToScalarRecord(row, target.schema);
    const cells: Record<string, FormulaScalar> = Object.create(null);
    const computedCells: Record<string, FormulaScalar> = Object.create(null);
    /** The stored cells that the actor sees. A condition of the visitor reads nothing else. */
    const rec: Record<string, FormulaScalar> = Object.create(null);
    for (const { col, origins } of columns) {
      const { id } = col;
      if (hidden.has(id)) continue;
      if (isScalarColumn(col)) [cells[id], rec[id]] = [full[id], full[id]];
      else if (col.kind === 'relation') {
        cells[id] = [...(links[id] ?? [])];
        computedCells[id] = cells[id];
      } else if (!origins.some((origin) => hidden.has(origin))) {
        computedCells[id] = values[id] ?? null;
      }
    }
    if (defaultFilter && access.test(defaultFilter, { rec }) !== true) {
      return null;
    }
    const facts = { newRec: full, rec: full };
    const editableColumns = access.allows('U', facts)
      ? Object.keys(rec).filter(
          (id) => access.isEditable(id, rec) && access.canWrite(id, 'U', facts)
        )
      : [];
    const actions = approvalActions.filter(({ setCells, visibleWhen }) => {
      if (visibleWhen && access.test(visibleWhen, { rec }) !== true) {
        return false;
      }
      const newRec = { ...full, ...normalizeCells(setCells) };
      const written = Object.keys(setCells);
      return !access.refuses('U', { newRec, rec: full }, written);
    });
    return {
      availableActionIds: actions.map(({ id }) => id),
      canDelete: access.allows('D', { rec: full }),
      canUpdate: editableColumns.length > 0 || actions.length > 0,
      cells,
      computedCells,
      editableColumns,
      id: row.id,
    };
  };
  const rows = (readable.rows.get(tableId) ?? []).flatMap(
    (row) => projectRow(row) ?? []
  );

  const canCreate = access.canCreate();
  const form =
    canCreate && portal.intake
      ? evaluateIntakeFormState(portal, actor, {}, limits)
      : null;
  // The visitor doesn't even learn the names of the fields that are hidden.
  const fields = form?.fields.filter(({ visible }) => visible) ?? [];
  const shown = fields.map(({ columnId, value }) => [columnId, value]);
  const shownIds = new Set(columns.map(({ col }) => col.id));
  return {
    conditionReadColumns: validation.conditionReadColumns,
    hiddenColumnIds: target.schema.columns
      .map(({ id }) => id)
      .filter((id) => !shownIds.has(id)),
    projection: answer({
      approvalActions: approvalActions.map(({ id, label, variant }) => ({
        id,
        label,
        ...(variant ? { variant } : {}),
      })),
      columns: columns.map(({ col: { id, kind, name } }) => ({
        id,
        kind,
        name,
      })),
      ...(form
        ? {
            intake: {
              ...form,
              effectiveValues: Object.fromEntries(shown),
              fields,
            },
          }
        : {}),
      permissions: { canCreate, canModifySchema: access.canModifySchema() },
      rows,
    }),
    totalSourceRows: target.rows.length,
  };
}

export const normalizeCells = (
  cells: Readonly<Record<string, unknown>>
): Readonly<Record<string, FormulaScalar>> =>
  Object.fromEntries(
    Object.entries(cells).map(([id, raw]) => [
      id,
      normalizeCanonicalScalar(raw),
    ])
  );

/** Projects portal view from `workspace`, `portal`, `actor`, `options` into a view-ready structure for the edge-safe engine. */
export const projectPortalView = (
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  actor: PortalActor,
  options?: PortalProjectOptions
): PortalProjectionResult =>
  project(workspace, portal, actor, options).projection;

/** Runs simulate portal view as from `workspace`, `portal`, `targetActor`, `options` within the edge-safe engine. */
export function simulatePortalViewAs(
  workspace: RelationalWorkspaceInput,
  portal: PortalDefinition,
  targetActor: PortalActor,
  options?: PortalProjectOptions
): PortalViewAsSimulation {
  const { conditionReadColumns, hiddenColumnIds, projection, totalSourceRows } =
    project(workspace, portal, targetActor, options);
  const { columns, permissions, rows, schemaLocked } = projection;
  return {
    diagnostics: {
      actorRowOwnerIdentity: normalizePortalOwnerIdentity(
        targetActor,
        portal.rowOwnerMatchKey
      ),
      ...permissions,
      conditionReadColumns,
      hiddenColumnIds,
      hiddenRowCount: totalSourceRows - rows.length,
      rowOwnerBypass: isPortalRowOwnerBypass(portal, targetActor),
      schemaLockedForActor: schemaLocked,
      totalSourceRows,
      visibleColumnIds: columns.map(({ id }) => id),
      visibleRowCount: rows.length,
    },
    projection,
  };
}
