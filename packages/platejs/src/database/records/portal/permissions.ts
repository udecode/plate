import { compileMembrane, NOT_FOUND, type Policy } from '../../policy';
import {
  isScalarColumn,
  type RelationalRow,
  type RelationalTableInput,
  type RelationalTableSchema,
} from '../records/relations';
import {
  normalizeCanonicalScalar,
  type FormulaScalar,
} from '../records/scalars';
import { conditionsFor, type ConditionFacts, type Values } from './conditions';
import type {
  PortalActor,
  PortalDefinition,
  PortalMutationRefusalCode,
  PortalPermissionFlag,
  PortalProjectOptions,
  PortalRowOwnerMatchKey,
} from './model';

type Refusal = readonly [code: PortalMutationRefusalCode, reason: string];

/** The name of an owner, in one form for the actor and for the cells. */
export function ownerToken(
  raw: unknown,
  matchKey: PortalRowOwnerMatchKey
): string | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (matchKey === 'id') return text || null;
  return text.includes('@') ? text.toLowerCase() : null;
}

/** Normalizes portal owner identity from `actor`, `matchKey` for safe handling in the edge-safe engine. */
export const normalizePortalOwnerIdentity = (
  actor: PortalActor,
  matchKey: PortalRowOwnerMatchKey = 'email'
): string | null =>
  ownerToken(matchKey === 'id' ? actor.id : actor.email, matchKey);

/** Returns whether the given input satisfies the portal row owner bypass check in the edge-safe engine. */
export function isPortalRowOwnerBypass(
  portal: PortalDefinition,
  actor: PortalActor
): boolean {
  const fold = (role: unknown) =>
    typeof role === 'string' ? role.trim().toLowerCase() : null;
  const bypass = new Set((portal.rowOwnerBypassRoles ?? []).map(fold));
  return (
    actor.isOwner === true ||
    [actor.role, ...(actor.roles ?? [])].some(
      (role) => typeof role === 'string' && bypass.has(fold(role))
    )
  );
}

const OWN_ROWS: Policy = {
  read: {
    kind: 'or',
    items: [
      { kind: 'cmp', op: 'eq', path: ['actor', 'seesAll'], value: true },
      {
        kind: 'arr',
        op: 'hasAny',
        path: ['row', 'owners'],
        values: { path: ['actor', 'names'] },
      },
    ],
  },
};
/** Decides which rows belong to an actor. A portal that names no owner gives every row to everybody. */
function ownerGate(portal: PortalDefinition, actor: PortalActor) {
  const { rowOwnerColumns = [], rowOwnerMatchKey = 'email' } = portal;
  const name = normalizePortalOwnerIdentity(actor, rowOwnerMatchKey);
  const seesAll =
    rowOwnerColumns.length === 0 || isPortalRowOwnerBypass(portal, actor);
  const viewer = { names: name ? [name] : [], seesAll };
  const gate = compileMembrane(OWN_ROWS, viewer, 'read', { columns: [] });
  return ({ cells }: RelationalRow): boolean => {
    const owners = rowOwnerColumns
      .flatMap((id) => cells[id] as readonly unknown[] | string)
      .flatMap((raw) => ownerToken(raw, rowOwnerMatchKey) ?? []);
    return gate.read({ cells: { owners } }) !== NOT_FOUND;
  };
}
/** Runs matches portal row owner from `row`, `portal`, `actor` within the edge-safe engine. */
export const matchesPortalRowOwner = (
  row: RelationalRow,
  portal: PortalDefinition,
  actor: PortalActor
): boolean => ownerGate(portal, actor)(row);

/** The stored cells of a row, with null for those that it lacks. */
export function rowToScalarRecord(
  { cells }: Pick<RelationalRow, 'cells'>,
  schema: RelationalTableSchema
): Record<string, FormulaScalar> {
  const record: Record<string, FormulaScalar> = Object.create(null);
  for (const { id } of schema.columns.filter(isScalarColumn)) {
    record[id] = Object.hasOwn(cells, id)
      ? normalizeCanonicalScalar(cells[id])
      : null;
  }
  return record;
}

/** What one actor may do in one portal. */
export class PortalAccess {
  readonly isBypass: boolean;
  readonly owners: ReadonlySet<string>;
  readonly test;
  private readonly actor: PortalActor;
  private readonly check;
  private readonly options: PortalProjectOptions;
  private readonly ownsRow;
  private readonly portal: PortalDefinition;

  constructor(
    portal: PortalDefinition,
    actor: PortalActor,
    options: PortalProjectOptions
  ) {
    const { check, test } = conditionsFor(actor, options);
    this.actor = actor;
    this.check = check;
    this.isBypass = isPortalRowOwnerBypass(portal, actor);
    this.options = options;
    this.owners = new Set(portal.rowOwnerColumns);
    this.ownsRow = ownerGate(portal, actor);
    this.portal = portal;
    this.test = test;
  }

  private rules(tableId: string, flag: PortalPermissionFlag, column?: string) {
    const scope = flag === 'S' ? 'structure' : 'table';
    return this.portal.rules.filter(
      (rule) =>
        rule.scope === (column === undefined ? scope : 'columns') &&
        (rule.tableId ?? this.portal.tableId) === tableId &&
        (column === undefined || rule.columns?.includes(column)) &&
        rule.permissions[flag] !== undefined
    );
  }

  /** The first rule that applies decides. Undefined when none does. */
  private decide(
    rules: PortalDefinition['rules'],
    flag: PortalPermissionFlag,
    facts: ConditionFacts
  ): boolean | undefined {
    for (const { condition, permissions } of rules) {
      const hit = condition ? this.test(condition, facts) : true;
      if (hit !== false) return hit === true && permissions[flag] === true;
    }
    return undefined;
  }

  allows(
    flag: PortalPermissionFlag,
    facts: ConditionFacts,
    tableId = this.portal.tableId
  ): boolean {
    return this.decide(this.rules(tableId, flag), flag, facts) ?? false;
  }

  /** What the rules of a column say on top of those of its table. An allow that nobody gets refuses all others. */
  allowsColumn(
    column: string,
    flag: 'C' | 'R' | 'U',
    facts: ConditionFacts,
    tableId = this.portal.tableId
  ): boolean {
    const rules = this.rules(tableId, flag, column);
    return (
      this.decide(rules, flag, facts) ??
      !rules.some(({ permissions }) => permissions[flag])
    );
  }

  private readsRow(condition: string | undefined, root: 'newRec' | 'rec') {
    const checked = condition && this.check(condition, ['user', root]);
    return !!checked && checked.ok && checked.referencedRowColumns.length > 0;
  }

  /** Whether the rules about who reads a column of the portal look at the row. */
  hasConditionalRead(column: string): boolean {
    return this.rules(this.portal.tableId, 'R', column).some(({ condition }) =>
      this.readsRow(condition, 'rec')
    );
  }

  /** Whether to offer the form. A rule that reads the new row may still allow it, so only the submit decides that one. */
  canCreate(): boolean {
    const rules = this.rules(this.portal.tableId, 'C').filter(
      ({ condition, permissions }) =>
        permissions.C || !this.readsRow(condition, 'newRec')
    );
    for (const rule of rules) {
      if (this.readsRow(rule.condition, 'newRec')) return true;
      const answer = this.decide([rule], 'C', { newRec: {} });
      if (answer !== undefined) return answer;
    }
    return false;
  }

  /** An owner obeys only the rules that somebody wrote about the structure. */
  canModifySchema(): boolean {
    const { rules, schemaLocked } = this.portal;
    const isFree =
      this.actor.isOwner === true &&
      !rules.some(({ scope }) => scope === 'structure');
    return schemaLocked === false || isFree || this.allows('S', {});
  }

  /** Whether the actor sees a row. One of another table needs the host to say so. */
  seesRow({ schema }: RelationalTableInput, row: RelationalRow): boolean {
    const { canReadTableRow } = this.options;
    const isTarget = schema.id === this.portal.tableId;
    const isGranted = canReadTableRow?.(schema.id, row) ?? isTarget;
    if (!isGranted || (isTarget && !this.ownsRow(row))) return false;
    if (!isTarget && this.rules(schema.id, 'R').length === 0) return true;
    const rec = rowToScalarRecord(row, schema);
    return this.allows('R', { rec }, schema.id);
  }

  /** Whether a column can be there at all. Rules about single rows come on top. */
  showsColumn(tableId: string, column: string): boolean {
    const { canReadTableField, canReadTableRow } = this.options;
    if (tableId !== this.portal.tableId && !canReadTableRow) return false;
    return (
      (canReadTableField?.(tableId, column) ??
        tableId === this.portal.tableId) &&
      (tableId !== this.portal.tableId ||
        (this.portal.visibleColumns?.includes(column) ?? true))
    );
  }

  /** Why nobody but the server writes a column. */
  guard(column: string): Refusal | null {
    const { createdByColumn, tableId } = this.portal;
    if (!this.isBypass && this.owners.has(column)) {
      return [
        'portal-row-owner-spoof',
        'Row owner columns cannot be modified by visitors',
      ];
    }
    const isWritable =
      column !== createdByColumn &&
      (this.options.canWriteTableField?.(tableId, column) ?? true);
    return isWritable
      ? null
      : ['portal-column-write-denied', 'Column is not writable in this portal'];
  }

  /** Whether the actor may type into a column of this row. */
  isEditable(column: string, rec: Values): boolean {
    const { actionOnlyColumns, editableColumns, tableId } = this.portal;
    return (
      Object.hasOwn(rec, column) &&
      !actionOnlyColumns?.includes(column) &&
      (editableColumns?.includes(column) ?? true) &&
      this.showsColumn(tableId, column)
    );
  }

  /** Whether the rules of a column let the actor write it, once its table does. */
  canWrite(column: string, flag: 'C' | 'U', facts: ConditionFacts): boolean {
    return !this.guard(column) && this.allowsColumn(column, flag, facts);
  }

  /** Why the actor may not write these columns. Null when they may. */
  refuses(
    flag: 'C' | 'U',
    facts: ConditionFacts,
    columns: readonly string[]
  ): Refusal | null {
    for (const column of columns) {
      const refusal = this.guard(column);
      if (refusal) return refusal;
    }
    const isAllowed =
      this.allows(flag, facts) &&
      columns.every((column) => this.allowsColumn(column, flag, facts));
    return isAllowed
      ? null
      : ['portal-rule-denied', 'Denied by the access rules of this portal'];
  }
}
