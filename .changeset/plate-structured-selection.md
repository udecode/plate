---
'platejs': patch
---

Re-export structured selection and bookmark APIs and migrate `TablePlugin` cell selection to `GridCellSelection`

- Re-export `MultiRangeSelection`, `GridCellSelection`, `SelectionBookmark`, `NodeDecoration`, and `createSelectionBookmark` / `mapSelectionBookmark` / `resolveSelectionBookmark` / `isSelectionBookmark` from `platejs`.
- Migrate `BaseTablePlugin` and `TablePlugin` rectangular table cell selection onto `GridCellSelection` and zero-re-render `NodeDecoration` painting.
- Remove `MultiBufferSelection` from `platejs/workspace` in favor of `MultiRangeSelection | TextSelection | null`.

**Migration:** Code inspecting `editor.read.selection.value()` for table cell selections should handle `SelectionApi.isGrid(selection)` alongside `SelectionApi.isNode(selection)` (or read `editor.read.selection.nodes()` / `editor.read.selection.grid()`). Replace `MultiBufferSelection` imports from `platejs/workspace` with `MultiRangeSelection | TextSelection | null` from `platejs`.
