import type { Editor, NodeKey } from '../../core';
import { resolveMountedDOMNode } from '../../core/mounted';

/** Measures rendered column widths from a DOM table element (`colgroup` or content rows). */
export function measureDomColumnWidths(
  tableEl: {
    readonly offsetWidth: number;
    getBoundingClientRect(): { readonly width: number };
    querySelectorAll(selector: string): Iterable<unknown>;
  },
  columnCount: number
): number[] | null {
  if (columnCount <= 0 || !tableEl) return null;
  const { offsetWidth } = tableEl;
  const drawn = tableEl.getBoundingClientRect().width;
  const ratio = offsetWidth > 0 ? drawn / offsetWidth : 1;
  const isScaled = Math.abs(drawn - offsetWidth) > 0.5 && ratio > 0.05;
  const widthOf = (el: Element) =>
    el.getBoundingClientRect().width / (isScaled ? ratio : 1);

  const find = <T>(selector: string) =>
    [...tableEl.querySelectorAll(selector)] as T[];
  const columns = find<HTMLTableColElement>(':scope > colgroup > col');
  const rows = find<HTMLTableRowElement>('tr');
  const isPlain = (row: HTMLTableRowElement) =>
    [...row.cells].every(({ colSpan }) => !(colSpan > 1));
  /** The widths that each source gives, the best one first. */
  function* sources(): Generator<number[]> {
    yield columns
      .slice(0, columnCount)
      .map((col) => widthOf(col) || Number.parseFloat(col.style.width));
    for (const row of [...rows.filter(isPlain), ...rows]) {
      yield [...row.cells].flatMap((cell) => {
        const length = Math.max(1, cell.colSpan || 1);
        return Array.from({ length }, () => widthOf(cell) / length);
      });
    }
  }
  for (const widths of sources()) {
    const isFull = widths.length === columnCount;
    if (isFull && widths.every((width) => width > 0)) return widths;
  }
  return null;
}
/** The widths that the columns of a table have on the page, or null when it is not there. */
export function measureTableWidths(
  editor: Editor,
  key: NodeKey,
  columnCount: number
): number[] | null {
  const el = resolveMountedDOMNode(editor, key) as HTMLTableElement | null;
  const table = el?.localName === 'table' ? el : el?.querySelector('table');
  return table ? measureDomColumnWidths(table, columnCount) : null;
}
