import {
  compareCodeUnits,
  formatCellDisplay,
  isBlockedFieldKey,
  toNumericValue,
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

const VALID_COLOR_TOKENS = new Set<ConditionalColorToken>([
  'amber',
  'blue',
  'gray',
  'green',
  'pink',
  'purple',
  'red',
]);

export function normalizeColorToken(raw: unknown): ConditionalColorToken {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase() as ConditionalColorToken;
    if (VALID_COLOR_TOKENS.has(lower)) return lower;
  }
  return 'blue';
}

/** Runs matches condition from `cellValue`, `op`, `targetValue`, `targetValues` within the edge-safe engine. */
export function matchesCondition(
  cellValue: DataSourceCellValue | undefined,
  op: ConditionalColorOperator,
  targetValue?: DataSourceCellValue,
  targetValues?: readonly DataSourceCellValue[]
): boolean {
  const isEmpty =
    cellValue === null ||
    cellValue === undefined ||
    cellValue === '' ||
    (Array.isArray(cellValue) && cellValue.length === 0);

  if (op === 'is_empty') return isEmpty;
  if (op === 'is_not_empty') return !isEmpty;
  if (isEmpty) return false;

  const display = formatCellDisplay(cellValue).toLowerCase();
  const targetDisplay = formatCellDisplay(targetValue).toLowerCase();

  if (op === 'eq') {
    const numA = toNumericValue(cellValue);
    const numB = toNumericValue(targetValue);
    if (numA !== null && numB !== null) return numA === numB;
    if (typeof cellValue === 'boolean' && typeof targetValue === 'boolean') {
      return cellValue === targetValue;
    }
    return display === targetDisplay;
  }
  if (op === 'neq') {
    return !matchesCondition(cellValue, 'eq', targetValue, targetValues);
  }
  if (op === 'contains') {
    if (Array.isArray(cellValue)) {
      return cellValue.some((item) =>
        item.toLowerCase().includes(targetDisplay)
      );
    }
    return display.includes(targetDisplay);
  }
  if (op === 'not_contains') {
    return !matchesCondition(cellValue, 'contains', targetValue, targetValues);
  }
  if (op === 'in') {
    const list = targetValues ?? [];
    if (Array.isArray(cellValue)) {
      return cellValue.some((item) =>
        list.some(
          (candidate) =>
            item.toLowerCase() === formatCellDisplay(candidate).toLowerCase()
        )
      );
    }
    return list.some((candidate) =>
      matchesCondition(cellValue, 'eq', candidate)
    );
  }

  const numA = toNumericValue(cellValue);
  const numB = toNumericValue(targetValue);
  if (numA !== null && numB !== null) {
    if (op === 'gt') return numA > numB;
    if (op === 'gte') return numA >= numB;
    if (op === 'lt') return numA < numB;
    if (op === 'lte') return numA <= numB;
  }
  const cmp = compareCodeUnits(display, targetDisplay);
  if (op === 'gt') return cmp > 0;
  if (op === 'gte') return cmp >= 0;
  if (op === 'lt') return cmp < 0;
  if (op === 'lte') return cmp <= 0;
  return false;
}

/** Evaluates conditional color from `cells`, `rules` deterministically in the edge-safe engine. */
export function evaluateConditionalColor(
  cells: Readonly<Record<string, DataSourceCellValue>>,
  rules: readonly ConditionalColorRule[] | undefined
): ConditionalColorResult {
  if (!rules || rules.length === 0) {
    return { cellColors: {}, rowColor: null };
  }
  let rowColor: ConditionalColorToken | null = null;
  const cellColors: Record<string, ConditionalColorToken> = {};

  for (const rule of rules) {
    if (isBlockedFieldKey(rule.field)) continue;
    const cellVal = Object.hasOwn(cells, rule.field)
      ? cells[rule.field]
      : undefined;
    if (!matchesCondition(cellVal, rule.op, rule.value, rule.values)) continue;

    if (rule.target === 'row') {
      if (rowColor === null) rowColor = rule.color;
    } else {
      const targetField = rule.targetField ?? rule.field;
      if (
        !isBlockedFieldKey(targetField) &&
        !Object.hasOwn(cellColors, targetField)
      ) {
        cellColors[targetField] = rule.color;
      }
    }
  }

  return { cellColors, rowColor };
}

/** Extracts conditional color dependencies from `rules` for dependency or static analysis in the edge-safe engine. */
export function extractConditionalColorDependencies(
  rules: readonly ConditionalColorRule[] | undefined
): readonly string[] {
  if (!rules || rules.length === 0) return [];
  const fields = new Set<string>();
  for (const rule of rules) {
    if (rule.field && !isBlockedFieldKey(rule.field)) fields.add(rule.field);
    if (rule.targetField && !isBlockedFieldKey(rule.targetField)) {
      fields.add(rule.targetField);
    }
  }
  return [...fields].sort(compareCodeUnits);
}
