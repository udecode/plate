import {
  canonicalJson,
  hasControlCharacter,
  isPrototypeKey,
} from '../../internal/engine-kit';
import type { PredicateIR } from '../data';
import { compileJS } from '../predicate';
import {
  MAX_CONDITION_DEPTH,
  type RowAutomationRow,
  type RowCondition,
  type RowFieldCondition,
  type RowScalarValue,
} from './model';

/** Whether an automation must never read or write a field with this name. */
export const isBlockedAutomationKey = (key: string): boolean =>
  !key || key.length > 128 || isPrototypeKey(key) || hasControlCharacter(key);

/** Whether a value can be a cell of a row. */
export function isValidRowScalarValue(value: unknown): value is RowScalarValue {
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === 'string');
  }
  return (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    Number.isFinite(value)
  );
}

/** Writes a value as JSON with sorted keys, so equal values have equal digests. */
export const canonicalAutomationJson = (value: unknown): string =>
  canonicalJson(value);

/** Whether two cells hold the same value. A missing cell is the same as `null`. */
export function normalizeRowScalarEquality(
  a: RowScalarValue | undefined,
  b: RowScalarValue | undefined
): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, at) => item === b[at]);
  }
  return (a ?? null) === (b ?? null);
}

/** The cell of a row, and `null` for a name that only `Object.prototype` has. */
export const cellOf = (row: RowAutomationRow, field: string): RowScalarValue =>
  Object.hasOwn(row.values, field) ? (row.values[field] ?? null) : null;

const numberOf = (value: RowScalarValue): number | null => {
  const number =
    typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? number : null;
};
/** The forms in which a predicate reads a cell. Both sides of a comparison have the same form. */
const FORMS = {
  raw: (value: RowScalarValue) => value,
  number: numberOf,
  text: (value: RowScalarValue) => {
    if (Array.isArray(value)) return value.map((item) => item.toLowerCase());
    return typeof value === 'string' ? value.toLowerCase() : null;
  },
  // No value is blank in JSON, so a comparison always has an answer.
  json: (value: RowScalarValue) => canonicalJson(value),
  // `null` is in every list, so an empty cell is an answer too: none of the values is in it.
  items: (value: RowScalarValue) => {
    const items = typeof value === 'string' ? [value] : value;
    return [null, ...(Array.isArray(items) ? items : [])].map((item) =>
      JSON.stringify(item)
    );
  },
} as const;
type Form = keyof typeof FORMS;

const unknown: PredicateIR = { kind: 'unknown', reason: 'condition' };

function predicateOfField(condition: RowFieldCondition): PredicateIR {
  const { field, op, value = null } = condition;
  if (isBlockedAutomationKey(field)) return unknown;
  const at = (form: Form) => [form, field];
  if (op === 'empty' || op === 'notEmpty') {
    const test = op === 'empty' ? 'isNull' : 'isNotNull';
    return { kind: 'null', op: test, path: at('raw') };
  }
  if (op === 'eq' || op === 'neq') {
    return { kind: 'cmp', op, path: at('json'), value: FORMS.json(value) };
  }
  if (op === 'contains') {
    if (typeof value !== 'string') return unknown;
    const path = at('text');
    return value
      ? { kind: 'str', op, path, value: value.toLowerCase() }
      : { kind: 'null', op: 'isNotNull', path };
  }
  if (op === 'in' || op === 'notIn') {
    if (!Array.isArray(value)) return { kind: 'bool', value: op === 'notIn' };
    const values = value.map((item) => JSON.stringify(item));
    const item: PredicateIR = {
      kind: 'arr',
      op: 'hasAny',
      path: at('items'),
      values,
    };
    return op === 'in' ? item : { kind: 'not', item };
  }
  const limit = numberOf(value);
  return limit === null
    ? unknown
    : { kind: 'cmp', op, path: at('number'), value: limit };
}
function predicateOf(condition: RowCondition, depth: number): PredicateIR {
  if (depth > MAX_CONDITION_DEPTH) return unknown;
  const group = 'all' in condition ? condition.all : null;
  const items = group ?? ('any' in condition ? condition.any : null);
  if (!items) return predicateOfField(condition as RowFieldCondition);
  return {
    kind: group ? 'and' : 'or',
    items: items.map((item) => predicateOf(item, depth + 1)),
  };
}

/**
 * Whether a condition holds for a row. A part that nobody can answer, such as a number test on text, does not hold.
 * `depth` is how many groups are around the condition already.
 */
export function evaluateRowCondition(
  row: RowAutomationRow,
  condition: RowCondition,
  depth = 0
): boolean {
  const test = compileJS<RowAutomationRow>(
    predicateOf(condition, depth),
    ([form, field]) =>
      (source) =>
        FORMS[form as Form](cellOf(source, field))
  );
  return test(row) === true;
}
