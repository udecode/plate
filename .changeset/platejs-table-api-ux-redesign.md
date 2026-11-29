---
'platejs': patch
---

- Unify table column and row sizing onto flat logical `update.resize`, `api.createResize`, and `TableResizeHandle`, and remove `update.setColumnWidth`, `update.setRowHeight`, `TableColumnWidthOptions`, `TableRowHeightOptions`, `edge: 'left'`, `TableDefinition`, `describeTableSuggestion`, and `describeTableSuggestionGroup` from `platejs/table`.
- Add `update.select`, `update.moveColumn`, and `read.canMoveColumn` on `BaseTablePlugin` for programmatic canonical cell selection and atomic column reordering.
- Remove `clampTableSelection` so programmatic selection and pointer drags keep exact cross-edge ranges, resolve explicit table targets directly in `update.remove` for nested tables, negate RTL column resize deltas in `useTableResize`, localize RTL cell arrow navigation, collapse Safari IME composition without cancelling `which === 229`, and land `Shift+Tab` at the end of the previous cell.
