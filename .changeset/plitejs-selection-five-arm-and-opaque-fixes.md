---
'plitejs': patch
---

- Fix `History.isHistory` and cross-root history step retargeting for `GridCellSelection`, `MultiRangeSelection`, and `RecordSelection`.
- Preserve named roots and strip illegal expanded insertion marks when resolving initial or replaced snapshot selections.
- Scope explicit `state.selection.grid(selection)` reads to the current root instead of the active selection root.
- Prevent `unhangRange`, collapsed `positions`, and character fast paths from landing inside opaque unknown elements while preserving `read.text.string` visibility.
- Keep blurred DOM-frozen writable editables from writing DOM selections while preserving read-only surface writes.
