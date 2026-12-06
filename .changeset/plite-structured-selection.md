---
'plitejs': patch
---

Add `MultiRangeSelection`, `GridCellSelection`, `SelectionBookmark`, and element-level `NodeDecoration`

- Add canonical `MultiRangeSelection` (`SelectionApi.multiRange`, `SelectionApi.isMultiRange`) with reverse-order editing algebra and built-in secondary range/caret decorations.
- Add schema-driven 2D `GridCellSelection` (`SelectionApi.grid`, `SelectionApi.isGrid`, `state.selection.grid()`) with span closure and zero-re-render `NodeDecoration` (`kind: 'node'`) element host painting.
- Add snapshot-free pure-JSON `SelectionBookmark` (`createSelectionBookmark`, `mapSelectionBookmark`, `resolveSelectionBookmark`, `isSelectionBookmark`) mapping across CRDT, branch, and history transactions.
- Unify `plitejs/workspace` `MultiBuffer` selection onto `MultiRangeSelection | TextSelection | null` and remove `MultiBufferSelection`.

**Migration:** Replace `MultiBufferSelection` imports from `plitejs/workspace` with `MultiRangeSelection | TextSelection | null` from `plitejs`.
