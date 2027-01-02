/** Groups and column summaries of rows that somebody has in hand. A live view keeps its own up to date. */
import { textOf, valueOf } from './clipboard';
import { createViews } from './columnar-view';
import {
  type AggregateOp,
  type CellValue,
  columnId,
  type DatabaseId,
  type DecimalValue,
  type RecordRow,
  type RowId,
  type ViewGroup,
  type ViewSnapshot,
} from './contract';
import { add, format, negate, roundTiesToAway, toNumber } from './decimal';
import { isWire } from './exact';
import { createMemoryRecordSource } from './memory';
import { rankKey } from './operations';
import {
  type BoardProperty,
  CALCULATION_OPERATORS_BY_TYPE,
  type CalculationOperator,
  type DatabaseProperty,
  type GroupableProperty,
  isBoardProperty,
  isReadOnlyPropertyType,
  type OptionColor,
  type SelectOption,
  tableSchemaOf,
} from './schema';
import { display, isDecimal } from './values';

const ID = 'summary' as DatabaseId;
/** One pass of the view engine over one column. The rows keep the order that they come in. */
function summarize(
  rows: readonly RecordRow[],
  property: DatabaseProperty,
  ops: readonly AggregateOp[],
  isGrouped = false
): ViewSnapshot | null {
  const column = columnId(property.id);
  if (!column) return null;
  const source = createMemoryRecordSource({
    id: ID,
    rows: rows.map((row, at) => ({ ...row, pos: rankKey({ value: at }) })),
  });
  const views = createViews(source, { schema: tableSchemaOf(ID, [property]) });
  const view = views.view({
    ...(isGrouped && { groupBy: column }),
    aggregates: ops.map((op) => ({ column, op })),
  });
  const snapshot = view.get();
  views.dispose();
  return snapshot;
}

/** A column of a board. The one without an option has the rows without a value. */
export interface BoardColumn {
  readonly option: SelectOption | null;
  readonly rows: readonly RecordRow[];
}
/** Group of rows sharing a property value in a grouped database layout. */
export interface DatabaseRowGroup {
  readonly key: string | null;
  readonly label: string;
  readonly rows: readonly RecordRow[];
  /** What a new row in the group gets. */
  readonly value: CellValue | null;
  readonly color?: OptionColor;
  readonly option?: SelectOption;
}
function groupsOf(rows: readonly RecordRow[], property: GroupableProperty) {
  const byId = new Map<RowId, RecordRow>(rows.map((row) => [row.id, row]));
  const rowsOf = (group: ViewGroup | undefined) =>
    group?.ids().flatMap((id) => byId.get(id) ?? []) ?? [];
  const { groups = [] } = summarize(rows, property, [], true) ?? {};
  return { groups, rowsOf };
}
/** The columns of a board, in the order of the options. */
export function groupRows(
  rows: readonly RecordRow[],
  property: BoardProperty
): readonly BoardColumn[] {
  const { groups, rowsOf } = groupsOf(rows, property);
  return [null, ...property.options].map((option) => ({
    option,
    rows: rowsOf(groups.find(({ key }) => key === (option?.id ?? null))),
  }));
}
/** The groups of the other layouts. A group for rows without a value comes last, and only when there are some. */
export function groupRowsByProperty(
  rows: readonly RecordRow[],
  property: GroupableProperty
): readonly DatabaseRowGroup[] {
  const { groups, rowsOf } = groupsOf(rows, property);
  const rowsWith = (key: string | null) =>
    rowsOf(groups.find((group) => group.key === key));
  if (property.type === 'checkbox') {
    return [true, false].map((isChecked) => ({
      key: isChecked ? 'checked' : 'unchecked',
      label: isChecked ? 'Checked' : 'Unchecked',
      color: isChecked ? 'green' : 'gray',
      rows: rowsWith(String(isChecked)),
      value: isChecked || null,
    }));
  }
  const people = groups.flatMap(({ key }) => (key === null ? [] : [key]));
  const isBoard = isBoardProperty(property);
  const named: DatabaseRowGroup[] = isBoard
    ? property.options.map((option) => ({
        key: option.id,
        label: option.name,
        color: option.color,
        option,
        rows: rowsWith(option.id),
        value: [option.id],
      }))
    : people.map((key) => ({
        key,
        label: key,
        color: 'blue',
        rows: rowsWith(key),
        value: [key],
      }));
  const rest = rowsWith(null);
  if (!rest.length && (isBoard || named.length)) return named;
  const label = `No ${property.name}`;
  return [
    ...named,
    { key: null, label, color: 'gray', rows: rest, value: null },
  ];
}

/** What a cell counts as: its options, its people, its day, or its text. Empty when it has none. */
function itemsOf(
  row: RecordRow,
  property: DatabaseProperty
): readonly string[] {
  const value = valueOf(row, property, 'id');
  if (value === null || value === false) return [];
  if (typeof value === 'object' && !isWire(value)) return value;
  const text = textOf(value).trim();
  if (!text) return [];
  return [isReadOnlyPropertyType(property.type) ? text.slice(0, 10) : text];
}
/** Computed footer calculation value and display text for a column. */
export interface ColumnCalculation {
  readonly formatted: string;
  readonly value: number | string | null;
}
const ABOUT_EMPTY = new Set<CalculationOperator>([
  'count_empty',
  'percent_empty',
  'percent_unchecked',
  'unchecked',
]);
const countResult = (value: number) => ({ formatted: String(value), value });
const BLANK: ColumnCalculation = { formatted: '', value: null };
const NUMBERS: Partial<Record<CalculationOperator, readonly AggregateOp[]>> = {
  average: ['avg'],
  max: ['max'],
  median: ['median'],
  min: ['min'],
  range: ['max', 'min'],
  sum: ['sum'],
};
function numberResult(value: DecimalValue | null): ColumnCalculation {
  const short = value && roundTiesToAway(value, 2);
  return value && short
    ? { formatted: format(short), value: toNumber(value) }
    : BLANK;
}
/** The foot of a column. Numbers add up without rounding, and show two digits after the point. */
export function calculateColumn(
  rows: readonly RecordRow[],
  property: DatabaseProperty,
  operator: CalculationOperator
): ColumnCalculation {
  const operators = CALCULATION_OPERATORS_BY_TYPE[property.type];
  if (operator === 'none' || !operators.includes(operator)) return BLANK;
  const ops = NUMBERS[operator];
  if (ops) {
    const [first = null, second] =
      summarize(rows, property, ops)?.aggregates ?? [];
    if (!isDecimal(first)) return { ...BLANK, formatted: display(first) };
    return numberResult(
      second !== undefined && isDecimal(second)
        ? add(first, negate(second))
        : first
    );
  }
  const total = rows.length;
  const lists = rows.map((row) => itemsOf(row, property));
  const filled = lists.filter(({ length }) => length > 0).length;
  const items = lists.flat();
  if (operator === 'earliest_date' || operator === 'latest_date') {
    const days = items.sort();
    const day = operator === 'earliest_date' ? days[0] : days.at(-1);
    return day ? { formatted: day, value: day } : BLANK;
  }
  if (operator === 'count_all') return countResult(total);
  if (operator === 'count_values') return countResult(items.length);
  if (operator === 'count_unique') return countResult(new Set(items).size);
  const part = ABOUT_EMPTY.has(operator) ? total - filled : filled;
  if (!operator.startsWith('percent_')) return countResult(part);
  const value = total ? Math.round((part / total) * 100) : 0;
  return { formatted: `${value}%`, value };
}
