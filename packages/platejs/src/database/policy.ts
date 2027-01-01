import {
  type ColumnId,
  columnNamed,
  type FieldPath,
  isReserved,
  type PredicateIR,
  type RecordRow,
  type TableSchema,
  type ViewSpec,
  type WriteFailure,
} from './data';
import { isWire } from './exact';
import { compileFormula } from './formula-vm';
import {
  compileJS,
  isEmpty,
  isLiteral,
  isLiterals,
  parsePredicate,
  simplify,
  type Tri,
} from './predicate';

/** Paths of a policy start with `actor` or `row`, and then name a column. A rule about a column that is not there refuses. */
export interface Policy {
  readonly read: PredicateIR;
  /** What a write needs on top of `read`. Nobody may do an action that is not here. */
  readonly insert?: PredicateIR;
  readonly update?: PredicateIR;
  readonly delete?: PredicateIR;
  /** Who sees and who changes a column. These may only read the actor. */
  readonly columns?: Readonly<
    Record<string, Readonly<{ read?: PredicateIR; write?: PredicateIR }>>
  >;
}
export type PolicyAction = 'delete' | 'insert' | 'read' | 'update';
export type Actor = Readonly<Record<string, unknown>>;

const valueAt = (root: unknown, path: FieldPath): unknown => {
  let value = root;
  for (const name of path) {
    const isThere =
      typeof value === 'object' && value !== null && Object.hasOwn(value, name);
    if (!isThere || isReserved(name)) return null;
    value = (value as Record<string, unknown>)[name];
  }
  return value;
};
/** Stands for a value that is there and that no rule can read. Every test of it is unknown, but it is not empty. */
const ODD = {};
/** One odd item spoils a list, because a `not in` without that item would let too much through. */
const operandAt = (root: unknown, path: FieldPath): unknown => {
  const value = valueAt(root, path);
  if (path[0] === 'row') return isEmpty(value) ? null : value;
  const isFine = isLiteral(value) || isLiterals(value) || isWire(value);
  return isEmpty(value) || isFine ? value : ODD;
};
/** The direct answer for one actor and one row. Null when the policy cannot tell, which refuses as `false` does. */
const evalPolicy = (
  policy: PredicateIR,
  context: Readonly<{ actor: Actor; row: unknown }>
): Tri =>
  compileJS<typeof context>(policy, (path) =>
    path[0] === 'actor' || path[0] === 'row'
      ? (root) => operandAt(root, path)
      : null
  )(context);

const FLIPPED = {
  eq: 'eq',
  gt: 'lt',
  gte: 'lte',
  lt: 'gt',
  lte: 'gte',
  neq: 'neq',
} as const;
const UNKNOWN: PredicateIR = { kind: 'unknown', reason: 'no such actor value' };
/** The other field that a node reads, besides its own. */
const otherPath = (node: PredicateIR): FieldPath | undefined => {
  const operand =
    node.kind === 'cmp' ? node.value : node.kind === 'arr' ? node.values : null;
  return (operand as { path?: FieldPath } | null)?.path;
};
/** Puts in what the actor is. The rest only reads the row, so a database can run it. */
function specialize(policy: PredicateIR, actor: Actor): PredicateIR {
  const visit = (node: PredicateIR): PredicateIR => {
    if (node.kind === 'and' || node.kind === 'or') {
      return { kind: node.kind, items: node.items.map(visit) };
    }
    if (node.kind === 'not') return { kind: 'not', item: visit(node.item) };
    if (node.kind === 'bool' || node.kind === 'unknown') return node;
    const other = otherPath(node);
    const [root, ...path] = node.path;
    if (root === 'actor' && other?.[0] !== 'row') {
      const answer = evalPolicy(node, { actor, row: null });
      return answer === null ? UNKNOWN : { kind: 'bool', value: answer };
    }
    if (root === 'actor' && node.kind === 'cmp' && other) {
      const [op, value] = [FLIPPED[node.op], { path: node.path }];
      return visit({ ...node, op, path: other, value });
    }
    if (root === 'actor' && node.kind === 'arr' && node.op === 'in' && other) {
      const value = operandAt({ actor }, node.path);
      if (!isLiteral(value) && !isWire(value)) return UNKNOWN;
      // No list has a decimal in it.
      const values = isWire(value) ? [] : [value];
      return { ...node, op: 'hasAny', path: other.slice(1), values };
    }
    if (root !== 'row' || !path.length) return UNKNOWN;
    if (!other) return { ...node, path };
    if (other[0] === 'row' && node.kind === 'cmp') {
      return { ...node, path, value: { path: other.slice(1) } };
    }
    const value = other[0] === 'actor' ? operandAt({ actor }, other) : null;
    if (node.kind === 'cmp') {
      return isLiteral(value) || isWire(value)
        ? { ...node, path, value }
        : UNKNOWN;
    }
    return node.kind === 'arr' && isLiterals(value)
      ? { ...node, path, values: value }
      : UNKNOWN;
  };
  return simplify(visit(policy));
}

const refuse = (code: WriteFailure['code'], message: string): WriteFailure =>
  Object.freeze({ ok: false, code, message });
/** A hidden row and one that never was give this same answer. Columns have one of their own. */
export const NOT_FOUND =
  /*#__PURE__*/
  refuse('NOT_FOUND', 'There is no such record');
const NO_COLUMN =
  /*#__PURE__*/
  refuse('NOT_FOUND', 'There is no such column');
const denied = (message: string) => refuse('DENIED', message);
const DENY: PredicateIR = { kind: 'bool', value: false };
type Row = Pick<RecordRow, 'cells'> &
  Partial<Pick<RecordRow, 'icon' | 'title'>>;
/** What one actor can do in one table. */
export interface PolicyMembrane {
  /** Over the cells of a row. It goes in front of every query. */
  readonly predicate: PredicateIR;
  readonly visible: ReadonlySet<string>;
  readonly writable: ReadonlySet<string>;
  /** Two actors with the same key see the same data, so they can share a cached result. */
  readonly projectionKey: string;
  /** The row without the cells that the actor may not see. */
  read<T extends Row>(row: T | null | undefined): T | WriteFailure;
  /** The view with the policy in front. Refuses one that names a hidden column in any place. */
  query(spec: ViewSpec): Readonly<{ ok: true; spec: ViewSpec }> | WriteFailure;
  /** Checks the row before and after a change. Null stands for no row. */
  admitWrite(before: Row | null, after: Row | null): WriteFailure | null;
}

const fieldsOf = (node: PredicateIR): readonly FieldPath[] => {
  if (node.kind === 'and' || node.kind === 'or') {
    return node.items.flatMap(fieldsOf);
  }
  if (node.kind === 'not') return fieldsOf(node.item);
  if (node.kind === 'bool' || node.kind === 'unknown') return [];
  const other = otherPath(node);
  return other ? [node.path, other] : [node.path];
};
/** The cells of a row, with the title of its page in the column for titles. */
const cellsWith = (name: string | undefined, row: Row): RecordRow['cells'] =>
  name !== undefined && (row.title ?? null) !== null
    ? { ...row.cells, [name]: row.title as string }
    : row.cells;
/** Whether a row is there before and after each action. */
const SHAPES = {
  insert: [false, true],
  update: [true, true],
  delete: [true, false],
} as const;

export function compileMembrane(
  policy: Policy,
  actor: Actor,
  action: PolicyAction,
  schema: Pick<TableSchema, 'columns'>
): PolicyMembrane {
  const read = specialize(policy.read, actor);
  const own = specialize(policy[action] ?? DENY, actor);
  const { columns } = policy;
  const may = (id: string, right: 'read' | 'write') => {
    const rule = columns && Object.hasOwn(columns, id) && columns[id]?.[right];
    return !rule || evalPolicy(rule, { actor, row: null }) === true;
  };
  const visible = new Set<string>();
  for (const { id } of schema.columns) if (may(id, 'read')) visible.add(id);
  // A formula tells what it reads, so it hides with any column that it names.
  const reads = schema.columns.map(({ id, formula }) => {
    const refs = formula === undefined ? [] : compileFormula(formula).refs;
    const names = refs.map(({ name }) => columnNamed(schema, name)?.id);
    return { id, names: names.filter((name) => name !== undefined) };
  });
  for (let size = -1; size !== visible.size;) {
    ({ size } = visible);
    for (const { id, names } of reads) {
      if (!names.every((name) => visible.has(name))) visible.delete(id);
    }
  }
  const canWrite = action === 'insert' || action === 'update';
  const writable = [...visible].filter((id) => canWrite && may(id, 'write'));
  const title = schema.columns.find(({ type }) => type === 'title')?.id;
  return membrane(action, read, own, visible, new Set(writable), title);
}
function membrane(
  action: PolicyAction,
  read: PredicateIR,
  own: PredicateIR,
  visible: ReadonlySet<string>,
  writable: ReadonlySet<string>,
  title: string | undefined
): PolicyMembrane {
  const cellReader = (path: FieldPath) =>
    path.length === 1
      ? (row: Row) =>
          valueAt(path[0] === title ? cellsWith(title, row) : row.cells, path)
      : null;
  const hidesTitle = title !== undefined && !visible.has(title);
  const predicate =
    action === 'insert' || action === 'read'
      ? read
      : simplify({ kind: 'and', items: [read, own] });
  const sees = compileJS<Row>(read, cellReader);
  const allows = compileJS<Row>(own, cellReader);
  return {
    predicate,
    visible,
    writable,
    projectionKey: JSON.stringify([predicate, [...visible], [...writable]]),
    read(row) {
      if (!row || sees(row) !== true) return NOT_FOUND;
      const cells = Object.entries(row.cells).filter(([id]) => visible.has(id));
      const page = hidesTitle && 'title' in row && { title: null, icon: null };
      return { ...row, ...page, cells: Object.fromEntries(cells) };
    },
    query(spec) {
      // A filter can come from a client, so it is read as strictly as a stored one.
      const asked = spec.filter ? [parsePredicate(spec.filter)] : [];
      const names = [
        ...asked.flatMap(fieldsOf).map(([name]) => name),
        ...(spec.sorts ?? []).map(({ column }) => column),
        ...(spec.aggregates ?? []).map(({ column }) => column),
        ...(spec.searchIn ?? []),
        ...(spec.groupBy ? [spec.groupBy] : []),
      ];
      if (names.some((name) => !visible.has(name))) return NO_COLUMN;
      const filter = simplify({ kind: 'and', items: [predicate, ...asked] });
      const searchIn = spec.searchIn ?? ([...visible] as ColumnId[]);
      return {
        ok: true,
        spec: { ...spec, filter, guard: predicate, searchIn },
      };
    },
    admitWrite(before, after) {
      if (action === 'read') return denied('This grant only reads');
      if (before && sees(before) !== true) return NOT_FOUND;
      const [hasBefore, hasAfter] = SHAPES[action];
      if (!before && hasBefore) return NOT_FOUND;
      if (!!before !== hasBefore || !!after !== hasAfter) {
        return denied(`This is no ${action}`);
      }
      const old = before ? cellsWith(title, before) : {};
      const now = after ? cellsWith(title, after) : {};
      const changed = Object.keys({ ...old, ...now }).filter(
        (id) => JSON.stringify(old[id]) !== JSON.stringify(now[id])
      );
      // Whoever changes the title of a page also changes its icon.
      if (
        title !== undefined &&
        (before?.icon ?? null) !== (after?.icon ?? null)
      ) {
        changed.push(title);
      }
      if (after && changed.some((id) => !visible.has(id))) return NO_COLUMN;
      if (after && changed.some((id) => !writable.has(id))) {
        return denied('You cannot change this column');
      }
      const isAllowed = [before, after].every((row) => !row || allows(row));
      return isAllowed ? null : denied(`You cannot ${action} this`);
    },
  };
}
