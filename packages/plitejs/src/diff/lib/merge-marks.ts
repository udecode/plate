import { jsonEqual } from '../../core/change/json';
import type { JsonTextNode } from '../../core/change/tokens';
import type { SchemaPropertyExpandPolicy } from '../../interfaces/schema';

export type TextMarkPolicyEntry = Readonly<{
  exclusiveGroupIds: readonly string[];
  expand: SchemaPropertyExpandPolicy;
}>;

export type TextMarkPolicy = (key: string) => TextMarkPolicyEntry;

export const DEFAULT_MARK_POLICY_ENTRY: TextMarkPolicyEntry = Object.freeze({
  exclusiveGroupIds: Object.freeze([] as string[]),
  expand: 'after',
});

export type MarkRecord = Readonly<Record<string, unknown>>;

const EMPTY_MARKS: MarkRecord = Object.freeze({});

export type MarkDeltaOp =
  | Readonly<{ kind: 'remove' }>
  | Readonly<{ kind: 'set'; value: unknown }>;

export const textMarksOf = (node: JsonTextNode): MarkRecord => {
  const entries = Object.entries(node)
    .filter(([key, value]) => key !== 'text' && value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return entries.length === 0 ? EMPTY_MARKS : Object.fromEntries(entries);
};

export const normalizeMarks = (marks: Record<string, unknown>): MarkRecord => {
  const entries = Object.entries(marks)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return entries.length === 0 ? EMPTY_MARKS : Object.fromEntries(entries);
};

export const hasExclusiveMarkConflict = (
  marks: MarkRecord,
  markPolicy?: TextMarkPolicy
): boolean => {
  if (!markPolicy) return false;
  const keys = Object.keys(marks);

  if (keys.length < 2) return false;
  const seenGroups = new Set<string>();

  for (const key of keys) {
    const { exclusiveGroupIds } = markPolicy(key);

    for (const groupId of exclusiveGroupIds) {
      if (seenGroups.has(groupId)) return true;
      seenGroups.add(groupId);
    }
  }

  return false;
};

export const mergeMarks = (
  base: MarkRecord,
  current: MarkRecord,
  incoming: MarkRecord,
  markPolicy?: TextMarkPolicy
): MarkRecord | null => {
  if (jsonEqual(base, current)) return incoming;
  if (jsonEqual(base, incoming)) return current;
  if (jsonEqual(current, incoming)) return current;

  const keys = new Set([
    ...Object.keys(base),
    ...Object.keys(current),
    ...Object.keys(incoming),
  ]);
  const next: Record<string, unknown> = {};

  for (const key of [...keys].sort()) {
    const bVal = base[key];
    const cVal = current[key];
    const iVal = incoming[key];
    const cChanged = !jsonEqual(bVal, cVal);
    const iChanged = !jsonEqual(bVal, iVal);

    if (cChanged && iChanged) {
      if (!jsonEqual(cVal, iVal)) return null;
      if (cVal !== undefined) next[key] = cVal;
    } else if (cChanged) {
      if (cVal !== undefined) next[key] = cVal;
    } else if (iChanged) {
      if (iVal !== undefined) next[key] = iVal;
    } else if (bVal !== undefined) {
      next[key] = bVal;
    }
  }

  if (hasExclusiveMarkConflict(next, markPolicy)) return null;

  return Object.keys(next).length === 0 ? EMPTY_MARKS : next;
};

export const deltasEqual = (
  left: ReadonlyMap<string, MarkDeltaOp>,
  right: ReadonlyMap<string, MarkDeltaOp>
): boolean => {
  if (left.size !== right.size) return false;
  for (const [key, op] of left) {
    const other = right.get(key);

    if (!other || !jsonEqual(op, other)) return false;
  }

  return true;
};
