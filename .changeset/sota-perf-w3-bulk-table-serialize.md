---
'platejs': patch
---

- Add `serializeJson` to `platejs/serialize`. It returns the same text as `JSON.stringify(valueOf(editor))` and keeps the text of unchanged parts of the document, so an autosave after a small edit costs less. Pass `'children'` for the children only:
  ```ts
  import { serializeJson } from 'platejs/serialize';

  const body = serializeJson(editor);
  ```
- Speed up marks over many blocks, undo and redo of them, edits of columns in large, merged and uneven tables, and `valueOf` after an edit in a long document.
- Draw every column of a table with stored widths in the default renderer, also when the first row is short, a cell has a lowercase `colspan`, or `columnWidths` has missing or invalid entries. Such a table now scrolls sideways when it is wider than its container.
- Give each table row a stacking context, so a large table takes less time to paint. A row that you make sticky yourself needs a `z-index`, and a popup inside a cell shows over the rows below it while its row has the pointer or the focus. Put other popups in a portal.
- Fix the sticky header of registry tables, which scrolled away with the rows.
- Fix `tableDuplicateRow`, `tableMoveColumn` and `tableRemoveRow` in a table that has another table in its last cell.
- Fix `tableRemoveRow` losing a merged cell that reaches below the removed row.
- Fix pasting cells into a table with a span that reaches past its edge.
- Fix `tableResize` with `rowIndex`, which did nothing.
- Fix `tableSplit` leaving holes when it divides a merged cell, and refuse it with `'locked'` in a locked row.
- Return `false` from `tableMoveRow` and `tableMoveColumn` when a merged cell holds the row or column in place, and from `tableCanSortColumn` for a column that does not exist.
- Remove `cellNode`, `cellPhysCols`, `cellRectOf`, `expandCellPair`, `forEachCellInRect`, `ordinalAtPhysical`, `rowStartOrds` and the static `compute` from `TableMap`. **Migration:** Use `TableMap.get` in place of `TableMap.compute`, and read cells from the grid:
  ```ts
  const grid = openTableGrid(editor, tableKey);
  const cell = grid?.cell(row, column);
  ```
