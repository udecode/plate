import { must } from './loom-helpers';
import { type Cell, type Grid, gridOf } from './rectangular';
import { type ElementJSON, contentOf, elementId } from './tree';

export interface ColumnPlan {
  readonly key: string;
  readonly cells: readonly string[];
}
export function columnPlan(cells: readonly Cell[], column: number): ColumnPlan {
  const single = cells.find(({ width }) => width === 1);
  const first = must(cells[0]);
  const key = single
    ? elementId(single.node)
    : `${elementId(first.node)}/${column - first.column}`;
  return { key, cells: cells.map(({ node }) => elementId(node)) };
}
export const columnCells = (
  { slots }: Grid,
  column: number
): readonly Cell[] => [...new Set(slots.flatMap((row) => row[column] ?? []))];
const isPlan = (plan: unknown): plan is ColumnPlan => {
  const { key, cells } = (plan ?? {}) as Partial<ColumnPlan>;
  return typeof key === 'string' && Array.isArray(cells);
};
/** Whether a plan made earlier still fits the table. */
export function isCurrent(table: ElementJSON, plan: unknown): boolean {
  if (!isPlan(plan)) return false;
  const { key, cells } = plan;
  const grid = gridOf(contentOf(table), 0);
  const [id, offset] = key.split('/') as [string, string?];
  const cell = grid.rows
    .flatMap((row) => row.cells)
    .find(({ node }) => elementId(node) === id);
  if (!cell || Number(offset ?? 0) >= cell.width) return false;
  const column = cell.column + Number(offset ?? 0);
  const now = columnPlan(columnCells(grid, column), column);
  return now.key === key && now.cells.join(',') === cells.join(',');
}
