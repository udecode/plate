---
'plitejs': patch
---

- Fix `History.isHistory` and cross-root history step retargeting for `GridCellSelection`, `MultiRangeSelection`, and `RecordSelection`.
- Preserve named roots and strip illegal expanded insertion marks when resolving initial or replaced snapshot selections.
- Scope explicit `state.selection.grid(selection)` reads to the current root instead of the active selection root.
- Prevent `!voids` node walks, collapsed `positions`, and character fast paths from descending into opaque unknown elements.
- Keep blurred DOM-frozen writable editables from writing DOM selections while preserving read-only surface writes.
