import {
  type ElementNode,
  isElementNode,
  type Path,
  sameValue,
} from '../../core';
import { isTableCellElement } from '../node-helpers';
import type { CollectedInlineAuthoredEntry } from '../review/inline';

export const effectivePropDiff = (
  entry: CollectedInlineAuthoredEntry
): {
  readonly after: Record<string, unknown>;
  readonly before: Record<string, unknown>;
} | null => {
  if (entry.kind !== 'format' && entry.kind !== 'update') return null;
  const keys = new Set<string>([
    ...Object.keys(entry.beforeProps ?? {}),
    ...Object.keys(entry.afterProps ?? {}),
  ]);
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  let changed = false;
  for (const k of keys) {
    const bv = entry.beforeProps?.[k];
    const av = entry.afterProps?.[k];
    if (sameValue(bv, av)) continue;
    before[k] = bv;
    after[k] = av;
    changed = true;
  }
  return changed ? { after, before } : null;
};

export const writesNothing = (entry: CollectedInlineAuthoredEntry): boolean => {
  if (entry.kind !== 'format' && entry.kind !== 'update') return false;
  return effectivePropDiff(entry) === null;
};

export const canonicalPropKey = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>
): string => {
  const keys = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort();
  return JSON.stringify(
    keys.map((k) => [k, before[k] ?? null, after[k] ?? null])
  );
};

export const isNextSiblingPath = (left: Path, right: Path): boolean => {
  if (left.length !== right.length || left.length === 0) return false;
  for (let i = 0; i < left.length - 1; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return (left.at(-1) ?? -1) + 1 === (right.at(-1) ?? -1);
};

export const spanOfCell = (raw: unknown): number =>
  typeof raw === 'number' && Number.isInteger(raw) && raw > 1 ? raw : 1;

export const isContiguousNums = (nums: readonly number[]): boolean => {
  if (nums.length === 0) return false;
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] !== nums[i - 1] + 1) return false;
  }
  return true;
};

export const isPureColumnSizesSplice = (
  before: unknown,
  after: unknown,
  action: 'delete' | 'insert',
  places: readonly number[]
): boolean => {
  const placeSet = new Set(places);
  const withoutPlaces = (list: readonly unknown[]) =>
    list.filter((_, idx) => !placeSet.has(idx));
  if (action === 'delete') {
    if (!Array.isArray(before)) return false;
    if (Array.isArray(after)) {
      return (
        before.length === after.length + places.length &&
        sameValue(withoutPlaces(before), after)
      );
    }
    return after === undefined && withoutPlaces(before).every((x) => x == null);
  }
  if (!Array.isArray(after)) return false;
  if (Array.isArray(before)) {
    return (
      after.length === before.length + places.length &&
      sameValue(withoutPlaces(after), before)
    );
  }
  return before === undefined && withoutPlaces(after).every((x) => x == null);
};

export const isPureColumnSizesMove = (
  before: unknown,
  after: unknown,
  fromIndex: number,
  toIndex: number,
  count: number
): boolean => {
  if (
    !Array.isArray(before) ||
    !Array.isArray(after) ||
    before.length !== after.length
  ) {
    return false;
  }
  const moved = before.slice(fromIndex, fromIndex + count);
  const remaining = [
    ...before.slice(0, fromIndex),
    ...before.slice(fromIndex + count),
  ];
  if (toIndex < 0 || toIndex > remaining.length) return false;
  const expected = [
    ...remaining.slice(0, toIndex),
    ...moved,
    ...remaining.slice(toIndex),
  ];
  return sameValue(expected, after);
};

const isValidColSize = (v: unknown): boolean =>
  v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0);

export const isPureColumnSizesSplit = (
  before: unknown,
  after: unknown,
  extraColumns: number
): boolean => {
  if (!Array.isArray(after)) return false;
  if (before === undefined) {
    return (
      extraColumns > 0 &&
      after.length > extraColumns &&
      after.every(isValidColSize)
    );
  }
  if (!Array.isArray(before)) return false;
  if (after.length !== before.length + extraColumns) return false;
  for (let col = 0; col < before.length; col += 1) {
    let ok = true;
    for (let i = 0; i < col; i += 1) {
      if (
        !sameValue(before[i], after[i]) &&
        !(before[i] === null && isValidColSize(after[i]))
      ) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    for (let i = col + 1; i < before.length; i += 1) {
      const target = after[i + extraColumns];
      if (
        !sameValue(before[i], target) &&
        !(before[i] === null && isValidColSize(target))
      ) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
};

export const rectangularWidthOf = (
  rows: readonly ElementNode[]
): number | null => {
  let width: number | null = null;
  const occupied = Array.from({ length: rows.length }, () => new Set<number>());
  for (let ri = 0; ri < rows.length; ri += 1) {
    let col = 0;
    const rowOcc = occupied[ri];
    for (const child of rows[ri].children) {
      if (!isElementNode(child) || !isTableCellElement(child)) continue;
      while (rowOcc.has(col)) col += 1;
      const cs = spanOfCell((child as Record<string, unknown>).colSpan);
      const rs = spanOfCell((child as Record<string, unknown>).rowSpan);
      if (ri + rs > rows.length) return null;
      for (let dr = 0; dr < rs; dr += 1) {
        for (let dc = 0; dc < cs; dc += 1) {
          occupied[ri + dr].add(col + dc);
        }
      }
      col += cs;
    }
    while (rowOcc.has(col)) col += 1;
    if (width === null) width = col;
    else if (width !== col) return null;
  }
  return width;
};

export const totalCellSpans = (rows: readonly ElementNode[]) => {
  let cells = 0;
  let spanned = 0;
  for (const r of rows) {
    for (const child of r.children) {
      if (!isElementNode(child) || !isTableCellElement(child)) continue;
      cells += 1;
      const cs = spanOfCell((child as Record<string, unknown>).colSpan);
      const rs = spanOfCell((child as Record<string, unknown>).rowSpan);
      if (cs > 1 || rs > 1) spanned += 1;
    }
  }
  return { cells, spanned };
};
