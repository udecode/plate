import {
  type CompareOp,
  type FieldPath,
  isReserved,
  isStorableText,
  type Literal,
  type PredicateIR,
} from './data';
import { compareExact, type ExactNumber, exactNumber, isWire } from './exact';

/** Kleene's three values. Null means that nobody can tell, and only `true` lets anything through. */
export type Tri = boolean | null;
type Node<Kind extends PredicateIR['kind']> = Extract<
  PredicateIR,
  { kind: Kind }
>;
const MAX_NODES = 1000;
const MAX_DEPTH = 32;
const MAX_TEXT = 4096;
const OPS = {
  cmp: ['eq', 'gt', 'gte', 'lt', 'lte', 'neq'],
  str: ['contains', 'endsWith', 'fts', 'startsWith'],
  date: ['after', 'before', 'onOrAfter', 'onOrBefore'],
  arr: ['hasAll', 'hasAny', 'in'],
  null: ['isNotNull', 'isNull'],
};
const DATE_OPS = {
  after: 'gt',
  before: 'lt',
  onOrAfter: 'gte',
  onOrBefore: 'lte',
} as const;
const unknown = (reason: string): PredicateIR => ({ kind: 'unknown', reason });
const bool = (value: boolean): PredicateIR => ({ kind: 'bool', value });

/** A number, a boolean, or text with something in it. Blank text counts as empty everywhere. */
const isValue = (value: unknown): value is Literal =>
  typeof value === 'string'
    ? value.trim() !== ''
    : typeof value === 'boolean' || Number.isFinite(value);
const isPath = (path: unknown): path is FieldPath =>
  Array.isArray(path) &&
  path.length > 0 &&
  path.length <= 8 &&
  path.every((name) => typeof name === 'string' && !isReserved(name));
const pathOf = (operand: unknown): FieldPath | null => {
  const path = (operand as { path?: unknown } | null)?.path;
  return isPath(path) ? path : null;
};
export const isLiteral = (value: unknown): value is Literal =>
  isValue(value) &&
  (typeof value !== 'string' ||
    (value.length <= MAX_TEXT && isStorableText(value)));
export const isLiterals = (values: unknown): values is readonly Literal[] =>
  Array.isArray(values) &&
  values.length <= MAX_NODES &&
  values.every(isLiteral);

/** Reads a predicate that somebody stored. A part that makes no sense becomes `unknown`, so it never lets a row through. */
export function parsePredicate(raw: unknown): PredicateIR {
  let left = MAX_NODES;
  const visit = (input: unknown, depth: number): PredicateIR => {
    left -= 1;
    if (left < 0 || depth > MAX_DEPTH) return unknown('too large');
    if (typeof input !== 'object' || input === null) return unknown('shape');
    const node = input as PredicateIR;
    if (node.kind === 'and' || node.kind === 'or') {
      const { kind, items } = node;
      if (!Array.isArray(items)) return unknown('shape');
      return { kind, items: items.map((item) => visit(item, depth + 1)) };
    }
    if (node.kind === 'not') {
      return { kind: 'not', item: visit(node.item, depth + 1) };
    }
    if (node.kind === 'bool' && typeof node.value === 'boolean') return node;
    if (node.kind === 'unknown') return unknown(String(node.reason));
    if (!Object.hasOwn(OPS, node.kind)) return unknown('kind');
    const leaf = node as Node<'arr' | 'cmp' | 'date' | 'null' | 'str'>;
    if (!OPS[leaf.kind].includes(leaf.op) || !isPath(leaf.path)) {
      return unknown('shape');
    }
    if (leaf.kind === 'cmp') {
      if (isWire(leaf.value)) {
        const value = exactNumber(leaf.value.value);
        return value === null ? unknown('value') : { ...leaf, value };
      }
      return isLiteral(leaf.value) || pathOf(leaf.value)
        ? leaf
        : unknown('value');
    }
    if (leaf.kind === 'str') {
      const isText = typeof leaf.value === 'string' && leaf.value !== '';
      return isText &&
        leaf.value.length <= MAX_TEXT &&
        isStorableText(leaf.value)
        ? leaf
        : unknown('value');
    }
    if (leaf.kind === 'date') return dayOf(leaf.value) ? leaf : unknown('date');
    if (leaf.kind === 'arr') {
      const { values } = leaf;
      return pathOf(values) || isLiterals(values) ? leaf : unknown('values');
    }
    return leaf;
  };
  return visit(raw, 0);
}

/** The UTC day of `2026-12-31` or `2026-12-31T…Z`. Null for a day that is not in the calendar. */
export function dayOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const day = /^(\d{4}-\d\d-\d\d)(?:T[^]*Z)?$/.exec(value)?.[1];
  const time = day ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day
    ? null
    : day;
}
/** The order of SQLite's BINARY collation. UTF-16 puts surrogates too early. */
function codePointOrder(a: string, b: string): number {
  const shared = Math.min(a.length, b.length);
  for (let at = 0; at < shared; at += 1) {
    const [x, y] = [a.charCodeAt(at), b.charCodeAt(at)];
    if (x === y) continue;
    const lift = (unit: number) => (unit >> 11 === 27 ? unit + 65_536 : unit);
    return lift(x) - lift(y);
  }
  return a.length - b.length;
}
const fold = (text: string) => text.trim().toLowerCase();
/** The words of a text, without case and marks. */
const searchWords = (text: string): readonly string[] =>
  text
    .normalize('NFD')
    .replaceAll(/\p{Mn}/gu, '')
    .toLowerCase()
    .replaceAll('ς', 'σ')
    .match(/[\p{L}\p{N}\p{Co}]+/gu) ?? [];

const isNumeric = (value: unknown): value is ExactNumber =>
  Number.isFinite(value) || isWire(value);
/** A double that JSON writes with an exponent. SQLite cannot compare its digits with those of a decimal. */
const isFar = (value: unknown) =>
  typeof value === 'number' && String(value).includes('e');
function compareTo(op: CompareOp, a: unknown, b: unknown): Tri {
  let side = 0;
  if (isNumeric(a) && isNumeric(b)) side = compareExact(a, b);
  else if (typeof a !== typeof b || !isValue(a) || !isValue(b)) return null;
  else if (typeof a === 'string') side = codePointOrder(a, b as string);
  else if (op === 'eq' || op === 'neq') side = Number(a !== b);
  else return null;
  if (op === 'eq') return side === 0;
  if (op === 'neq') return side !== 0;
  if (op === 'gt') return side > 0;
  if (op === 'gte') return side >= 0;
  return op === 'lt' ? side < 0 : side <= 0;
}
function holdsIn(op: Node<'arr'>['op'], value: unknown, values: unknown): Tri {
  if (!Array.isArray(values)) return null;
  // A list has no decimals, so none of its items is equal to one.
  if (op === 'in' && isWire(value)) return false;
  if (op === 'in') return isValue(value) ? values.includes(value) : null;
  if (!Array.isArray(value) || !value.length) return null;
  return op === 'hasAny'
    ? values.some((item) => value.includes(item))
    : values.every((item) => value.includes(item));
}
function matcher({ op, value, fold: isFolded }: Node<'str'>) {
  const needle = isFolded ? value.toLowerCase() : value;
  const words = op === 'fts' ? searchWords(value) : [];
  const test = (raw: string): boolean => {
    const text = isFolded ? fold(raw) : raw;
    if (op === 'contains') return text.includes(needle);
    return op === 'startsWith'
      ? text.startsWith(needle)
      : text.endsWith(needle);
  };
  return (raw: unknown): Tri => {
    if (op === 'fts') {
      if (typeof raw !== 'string' || !isValue(raw) || !words.length) {
        return null;
      }
      const there = new Set(searchWords(raw));
      return words.every((word) => there.has(word));
    }
    if (Array.isArray(raw) && raw.length) {
      return raw.some((item) => typeof item === 'string' && test(item));
    }
    return typeof raw === 'string' && isValue(raw) ? test(raw) : null;
  };
}
export const isEmpty = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  (typeof value === 'string' && value.trim() === '') ||
  (Array.isArray(value) && value.length === 0);

const isActor = (path: FieldPath) => path[0] === 'actor' && path.length > 1;
/** Turns a predicate into one function. `reader` gives null for a field that it does not know. */
export function compileJS<Row>(
  ir: PredicateIR,
  reader: (path: FieldPath) => ((row: Row) => unknown) | null
): (row: Row) => Tri {
  const make = (node: PredicateIR): ((row: Row) => Tri) => {
    if (node.kind === 'bool') return () => node.value;
    if (node.kind === 'unknown') return () => null;
    if (node.kind === 'not') {
      const item = make(node.item);
      return (row) => {
        const answer = item(row);
        return answer === null ? null : !answer;
      };
    }
    if (node.kind === 'and' || node.kind === 'or') {
      const items = node.items.map(make);
      const settled = node.kind === 'or';
      return (row) => {
        let answer: Tri = !settled;
        for (const item of items) {
          const next = item(row);
          if (next === settled) return settled;
          if (next === null) answer = null;
        }
        return answer;
      };
    }
    const read = reader(node.path);
    if (!read) return () => null;
    if (node.kind === 'null') {
      const wanted = node.op === 'isNull';
      return (row) => isEmpty(read(row)) === wanted;
    }
    if (node.kind === 'str') {
      const test = matcher(node);
      return (row) => test(read(row));
    }
    if (node.kind === 'date') {
      const [op, day] = [DATE_OPS[node.op], dayOf(node.value)];
      return (row) => compareTo(op, dayOf(read(row)), day);
    }
    const operand = node.kind === 'cmp' ? node.value : node.values;
    const path = pathOf(operand);
    const other = path ? reader(path) : () => operand;
    if (!other) return () => null;
    if (node.kind === 'arr') {
      return (row) => holdsIn(node.op, read(row), other(row));
    }
    const shape = (value: unknown) =>
      node.fold && typeof value === 'string' ? fold(value) : value;
    // An actor is known before a database runs the rest, so only two fields of a row have this limit.
    const isPair = path && [path, node.path].every((of) => !isActor(of));
    return (row) => {
      const [a, b] = [shape(read(row)), shape(other(row))];
      if (isPair && ((isWire(a) && isFar(b)) || (isFar(a) && isWire(b)))) {
        return null;
      }
      return compareTo(node.op, a, b);
    };
  };
  return make(parsePredicate(ir));
}

/** Takes out what is certain. The three values of the result stay the same for every row. */
export function simplify(node: PredicateIR): PredicateIR {
  if (node.kind === 'not') {
    const item = simplify(node.item);
    if (item.kind === 'bool') return bool(!item.value);
    if (item.kind === 'unknown') return item;
    return item.kind === 'not' ? item.item : { kind: 'not', item };
  }
  if (node.kind !== 'and' && node.kind !== 'or') return node;
  const { kind } = node;
  const settled = kind === 'or';
  const items = node.items.map(simplify).flatMap((item) => {
    if (item.kind === kind) return item.items;
    return item.kind === 'bool' && item.value !== settled ? [] : [item];
  });
  if (items.some((item) => item.kind === 'bool')) return bool(settled);
  if (!items.length) return bool(!settled);
  return items.length === 1 ? items[0] : { kind, items };
}
