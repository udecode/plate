import { compareCodeUnits } from '../records/aggregation';
import {
  cellOf,
  compareCells,
  foldCell,
  isBlockedFieldKey,
  type DataSourceCells,
  type DataSourceCellValue,
} from './cells';

/** Allowed conditional color token values ('amber' | 'blue' | 'gray' | 'green' | 'pink' (7 variants)) in the edge-safe engine. */
export type ConditionalColorToken =
  | 'amber'
  | 'blue'
  | 'gray'
  | 'green'
  | 'pink'
  | 'purple'
  | 'red';

/** Allowed conditional color operator values ('contains' | 'eq' | 'gt' | 'gte' | 'in' (11 variants)) in the edge-safe engine. */
export type ConditionalColorOperator =
  | 'contains'
  | 'eq'
  | 'gt'
  | 'gte'
  | 'in'
  | 'is_empty'
  | 'is_not_empty'
  | 'lt'
  | 'lte'
  | 'neq'
  | 'not_contains';

/** Structured payload carrying `color`, `field`, `id`, `op`, `target`, and more for the edge-safe engine. */
export type ConditionalColorRule = Readonly<{
  color: ConditionalColorToken;
  field: string;
  id?: string;
  op: ConditionalColorOperator;
  target: 'cell' | 'row';
  targetField?: string;
  value?: DataSourceCellValue;
  values?: readonly DataSourceCellValue[];
}>;

/** Structured payload carrying `cellColors`, `rowColor` for the edge-safe engine. */
export type ConditionalColorResult = Readonly<{
  cellColors: Readonly<Record<string, ConditionalColorToken>>;
  rowColor: ConditionalColorToken | null;
}>;

const COLORS: readonly ConditionalColorToken[] = [
  'amber',
  'blue',
  'gray',
  'green',
  'pink',
  'purple',
  'red',
];
export const colorNamed = (
  value: DataSourceCellValue | undefined
): ConditionalColorToken =>
  COLORS.find((color) => color === foldCell(value).trim()) ?? 'blue';

export const isEmptyCell = (value: DataSourceCellValue | undefined): boolean =>
  (value ?? '') === '' || (Array.isArray(value) && value.length === 0);

/** Runs matches condition from `cellValue`, `op`, `targetValue`, `targetValues` within the edge-safe engine. */
export function matchesCondition(
  cellValue: DataSourceCellValue | undefined,
  op: ConditionalColorOperator,
  targetValue?: DataSourceCellValue,
  targetValues: readonly DataSourceCellValue[] = []
): boolean {
  const isEmpty = isEmptyCell(cellValue);
  if (op === 'is_empty') return isEmpty;
  if (op === 'is_not_empty') return !isEmpty;
  if (isEmpty) return false;
  const isSame = (target: DataSourceCellValue | undefined) =>
    compareCells(cellValue, target) === 0;
  const texts = Array.isArray(cellValue)
    ? cellValue.map(foldCell)
    : [foldCell(cellValue)];
  const hasTarget = () =>
    texts.some((text) => text.includes(foldCell(targetValue)));
  switch (op) {
    case 'eq': {
      return isSame(targetValue);
    }
    case 'neq': {
      return !isSame(targetValue);
    }
    case 'contains': {
      return hasTarget();
    }
    case 'not_contains': {
      return !hasTarget();
    }
    case 'in': {
      return Array.isArray(cellValue)
        ? targetValues.some((target) => texts.includes(foldCell(target)))
        : targetValues.some(isSame);
    }
    case 'gt': {
      return compareCells(cellValue, targetValue) > 0;
    }
    case 'gte': {
      return compareCells(cellValue, targetValue) >= 0;
    }
    case 'lt': {
      return compareCells(cellValue, targetValue) < 0;
    }
    case 'lte': {
      return compareCells(cellValue, targetValue) <= 0;
    }
    default: {
      return false;
    }
  }
}

/** Evaluates conditional color from `cells`, `rules` deterministically in the edge-safe engine. */
export function evaluateConditionalColor(
  cells: DataSourceCells,
  rules: readonly ConditionalColorRule[] = []
): ConditionalColorResult {
  let rowColor: ConditionalColorToken | null = null;
  const cellColors: Record<string, ConditionalColorToken> = {};
  for (const { color, field, op, target, targetField, ...rule } of rules) {
    const value = cellOf(cells, field);
    const isHit =
      !isBlockedFieldKey(field) &&
      matchesCondition(value, op, rule.value, rule.values);
    if (!isHit) continue;
    const painted = targetField ?? field;
    if (target === 'row') rowColor ??= color;
    else if (
      !isBlockedFieldKey(painted) &&
      !Object.hasOwn(cellColors, painted)
    ) {
      cellColors[painted] = color;
    }
  }
  return { cellColors, rowColor };
}

/** Extracts conditional color dependencies from `rules` for dependency or static analysis in the edge-safe engine. */
export const extractConditionalColorDependencies = (
  rules: readonly ConditionalColorRule[] = []
): readonly string[] =>
  [
    ...new Set(
      rules.flatMap(({ field, targetField = '' }) => [field, targetField])
    ),
  ]
    .filter((field) => field && !isBlockedFieldKey(field))
    .sort(compareCodeUnits);
