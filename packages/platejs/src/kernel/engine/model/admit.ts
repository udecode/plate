import { Author } from './author';
import { META_RECORD_KEY, assertBoundary } from './bridge';
import { type Core, recordOf } from './core';
import { carriersOf, makersOf } from './dependencies';
import {
  type Piece,
  type RootId,
  MAIN,
  elementsIn,
  isInt,
  isName,
  piecesSize,
} from './doc';
import { must } from './loom-helpers';
import {
  type Act,
  type Op,
  type Token,
  type TokenRun,
  DEEPEST,
  idOf,
  isOwned,
  isShallow,
  isWriter,
  ownOp,
  partsOf,
  refuseOp,
} from './op';
import { REPAIR, SETTLED } from './weave';

type Fields = Readonly<Record<string, unknown>>;
const isObject = (value: unknown): value is Fields =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown, test: (item: unknown) => boolean): boolean =>
  Array.isArray(value) && value.every(test);
const isString = (value: unknown) => typeof value === 'string';
const isCount = (value: unknown) => isInt(value);
const isToken = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  isString(value[0]) &&
  value[0] !== REPAIR &&
  isCount(value[1]);
const isJoin = (value: unknown): boolean =>
  listOf(value, isToken) && (value as readonly unknown[]).length === 2;
const isRun = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 3 &&
  isToken(value.slice(0, 2)) &&
  isCount(value[2]) &&
  value[2] > 0 &&
  isCount(value[1] + value[2]);
const isFilled = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0;
const isPairs = (value: readonly unknown[]) =>
  isFilled(value) && value.length % 2 === 0;
const isGap = (value: unknown): boolean =>
  isObject(value) &&
  [value.after, value.before].every((end) => end === null || isToken(end));
const isNode = (value: unknown): boolean => {
  if (!isObject(value) || !Object.keys(value).every(isName)) return false;
  const { id, type, text, children } = value;
  if (text !== undefined) return isString(text) && children === undefined;
  const isFull = children === undefined || listOf(children, isNode);
  return isString(id) && isString(type) && isFull;
};
const isHead = ({ text, children }: Fields): boolean =>
  text === undefined && children === undefined;
const isPiece = (value: unknown): boolean => {
  if (!isObject(value)) return false;
  const { open, close, line = '', ...more } = value;
  if (open === undefined && close === undefined) return isNode(value);
  if (!isString(line) || Object.keys(more).length) return false;
  if (close !== undefined) return close === true && open === undefined;
  return isNode(open) && isHead(open as Fields);
};
/** A piece that an undo puts back also says what kind of shell it is. */
const isPutBack = (value: unknown): boolean => {
  if (!isObject(value)) return false;
  const { fact = {}, ...piece } = value;
  if (!isObject(fact) || !isPiece(piece)) return false;
  const { wraps = true, extra = true, mates = {}, ...more } = fact;
  return (
    wraps === true &&
    extra === true &&
    isObject(mates) &&
    Object.entries(mates).every(
      ([claim, mate]) => SETTLED.includes(claim) && isString(mate)
    ) &&
    !Object.keys(more).length
  );
};
const isLost = (value: unknown): boolean =>
  isObject(value) &&
  listOf(value.runs, isRun) &&
  isGap(value.gap) &&
  listOf(value.pieces, isPutBack) &&
  piecesSize(value.pieces as readonly Piece[]) ===
    (value.runs as readonly TokenRun[]).reduce((sum, run) => sum + run[2], 0);
const isWrite = (value: unknown): boolean => {
  if (!isObject(value)) return false;
  if ('to' in value) return true;
  const { members, less, more } = value;
  return members === undefined
    ? listOf(less ?? more, isString)
    : isObject(members) &&
        Object.values(members).every((on) => typeof on === 'boolean');
};
const isNodeWrite = ([name, write]: [string, unknown]): boolean =>
  !['children', 'text'].includes(name) &&
  (!['id', 'type'].includes(name) || isString((write as Fields).to));
const SHAPES: Readonly<Record<Act['do'], (act: Fields) => boolean>> = {
  insert: ({ root, gap, at, pieces, sides }) =>
    isName(root) &&
    sides === undefined &&
    isGap(gap) &&
    isCount(at) &&
    isFilled(pieces) &&
    listOf(pieces, isPiece),
  delete: ({ root, runs, joins = [] }) =>
    isName(root) && listOf(runs, isRun) && listOf(joins, isJoin),
  keep: ({ root, runs, lost = [] }) =>
    isName(root) && listOf(runs, isRun) && listOf(lost, isLost),
  write: ({ root, runs, writes, node }) =>
    isName(root) &&
    listOf(runs, isRun) &&
    (node === undefined || node === true) &&
    isObject(writes) &&
    Object.keys(writes).every(isName) &&
    Object.values(writes).every(isWrite) &&
    (!node || Object.entries(writes).every(isNodeWrite)),
  move: ({ root, units, gap }) =>
    isName(root) &&
    isGap(gap) &&
    listOf(
      units,
      (unit) => listOf(unit, isToken) && isPairs(unit as readonly unknown[])
    ),
  record: (act) =>
    isName(act.id) &&
    'value' in act &&
    (act.id !== META_RECORD_KEY ||
      (isObject(act.value) &&
        Object.values(act.value).every(
          (held) => held === null || (Array.isArray(held) && held.length === 1)
        ))),
  root: ({ root, at, children, held = [] }) =>
    isName(root) &&
    listOf(held, isRun) &&
    root !== MAIN &&
    isCount(at) &&
    (children === null || listOf(children, isNode)),
  switch: ({ ops, on }) => listOf(ops, isString) && typeof on === 'boolean',
  propose: ({ proposal, ops }) =>
    isName(proposal) &&
    isFilled(ops) &&
    listOf(ops, isOp) &&
    (ops as readonly Op[]).every(({ acts }) =>
      acts.every((act) => canWait(act) && isSaid(act))
    ),
  guard: ({ root, element }) => isName(root) && isString(element),
  decide: ({ proposals, verdict }) =>
    listOf(proposals, isName) &&
    ['accepted', 'rejected', 'withdrawn', 'pending'].includes(
      verdict as string
    ),
};
const canWait = ({ do: name }: Act): boolean =>
  !['propose', 'switch', 'decide'].includes(name);
/** Whether a suggestion says what its author saw in the fields that it sets and in the root that it takes away. */
const isSaid = (act: Act): boolean => {
  if (act.do === 'record') return isObject(act.was);
  if (act.do === 'root') return !!act.children || !!act.held;
  if (act.do !== 'write' || !act.node) return true;
  return Object.entries(act.writes).every(
    ([name, write]) => name === 'id' || 'was' in write
  );
};
function isOp(value: unknown): value is Op {
  if (!isObject(value)) return false;
  const { id, size, seen, saw = [], loose = [], acts } = value;
  if (!isString(id) || !isCount(seen) || !isCount(size) || !size) return false;
  const [writer, clock] = partsOf(id);
  if (!isWriter(writer) || idOf(writer, clock) !== id) return false;
  if (!isCount(clock) || !isCount(clock + (size as number))) return false;
  if (!listOf(saw, isString) || !listOf(loose, isString)) return false;
  const isAct = (act: unknown): boolean =>
    isObject(act) &&
    Object.hasOwn(SHAPES, act.do as string) &&
    SHAPES[act.do as Act['do']](act);
  return (
    listOf(acts, isAct) &&
    ((acts as readonly Act[]).length < 2 ||
      (acts as readonly Act[]).every(({ do: name }) => name !== 'propose'))
  );
}
function copyOf(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return undefined;
  }
}
const AROUND = 10;
export function takeIn(given: unknown): {
  readonly id: string;
  readonly op: Op | null;
} {
  const value = isOwned(given) ? given : copyOf(given);
  const id = isObject(value) && isString(value.id) ? value.id : '';
  const isFine = isShallow(value, DEEPEST + AROUND) && isOp(value);
  return { id, op: isFine ? ownOp(value) : null };
}
function unknownOp(core: Core, id: string): never {
  const [writer, clock] = partsOf(id);
  const earlier = core.ops.get(writer)?.floor(clock);
  refuseOp(
    core.base.order > 0 && !earlier ? 'expired' : 'missing',
    `"${id}" is ${core.base.order > 0 && !earlier ? 'settled' : 'unknown'}`
  );
}
/** Refuses to put content back under numbers that nobody has used yet. Their owner is going to use them for other content. */
export function admitNames(
  { acts }: Op,
  endOf: (writer: string) => number
): void {
  for (const act of acts) {
    if (act.do === 'propose') for (const op of act.ops) admitNames(op, endOf);
    if (act.do !== 'keep') continue;
    for (const { runs } of act.lost ?? []) {
      for (const [writer, at, size] of runs) {
        if (
          isWriter(writer) ? at + size > endOf(writer) : !writer.startsWith('@')
        ) {
          refuseOp('malformed', 'It puts back what never was');
        }
      }
    }
  }
}
export function admitOp(
  core: Core,
  op: Op,
  around?: { readonly roots: Set<RootId>; readonly ids: Set<string> }
): void {
  const malformed = (message: string): never => {
    refuseOp('malformed', message);
  };
  const [writer, clock] = partsOf(op.id);
  if (op.seen > core.order) malformed(`Nobody has seen update ${op.seen} yet`);
  if (op.seen < core.base.order) {
    refuseOp('expired', 'It was made before the horizon');
  }
  const checker = new Author(core, op.id, op.seen, false);
  const { roots, ids } = around ?? { roots: new Set(), ids: new Set() };
  const isThere = (name: RootId): boolean =>
    Object.hasOwn(core.lines, name) ||
    roots.has(name) ||
    (around !== undefined && !makersOf(core.suggested, name).next().done);
  /** Elements that this operation makes, by token. */
  const made = new Map<number, string>();
  let size = 0;
  for (const act of op.acts) {
    if (act.do === 'root' && act.children) roots.add(act.root);
    else if ('root' in act && !isThere(act.root)) {
      malformed(`No root "${act.root}"`);
    }
    if ('root' in act && Object.hasOwn(core.lines, act.root)) {
      const line = must(core.lines[act.root]);
      const check = (token: Token | null, after: boolean) => {
        if (!token) return;
        const at = line.weave.positionOf(token);
        if (at?.shown) assertBoundary(line.tree, at.pos + (after ? 1 : 0));
      };
      if ('gap' in act) {
        check(act.gap.after, true);
        check(act.gap.before, false);
      }
      if ('runs' in act) {
        for (const [owner, start, length] of act.runs) {
          check([owner, start], false);
          check([owner, start + length - 1], true);
        }
      }
    }
    if (act.do === 'insert' || (act.do === 'root' && act.children)) {
      if (act.at !== size) malformed('Its tokens are not numbered in order');
      const pieces = act.do === 'insert' ? act.pieces : must(act.children);
      checker.admitPieces(pieces, ids);
      for (const [id, at] of elementsIn(pieces, clock + size)) made.set(at, id);
      size += piecesSize(pieces);
    }
    if (act.do === 'keep') {
      for (const { pieces } of act.lost ?? []) {
        checker.admitPieces(pieces, null);
      }
    }
    if (act.do === 'write' && !act.node) {
      checker.admitMarks(Object.keys(act.writes));
    }
    if (act.do === 'write' && act.node) {
      const { id, type } = act.writes as Record<string, { to: string }>;
      if (type) checker.admitType(type.to);
      if (id && !id.to.startsWith(`${op.id}.`)) {
        malformed('An element only gets a new id from this operation');
      }
      const [run] = act.runs;
      if (id && run?.[0] === writer) ids.delete(made.get(run[1]) ?? '');
    }
    if (act.do === 'switch') {
      for (const id of carriersOf(core.suggested, act.ops)) {
        if (!recordOf(core.ops, id)) unknownOp(core, id);
      }
    }
    if (act.do === 'propose') {
      for (const inner of act.ops) {
        if (inner.id !== idOf(writer, clock + 1 + size)) {
          malformed('The operations of a proposal are not numbered in order');
        }
        admitOp(core, inner, { roots, ids });
        size += inner.size;
      }
    }
  }
  const carries = op.acts.some(({ do: name }) => name === 'propose');
  // Without any acts, it accounts for the numbers of an operation that its author gave up.
  if (op.acts.length && op.size !== Math.max(1, size + (carries ? 1 : 0))) {
    malformed('Its size does not match its content');
  }
}
