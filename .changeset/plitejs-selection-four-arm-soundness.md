---
'plitejs': patch
---

- Fix named-root normalization for `MultiRangeSelection` and `GridCellSelection` across updates and stored carets
- Fix `state.marks()` to return common marks for `MultiRangeSelection` and `GridCellSelection`
- Fix selection mapping and history replay to strip insertion marks when a collapsed text selection expands
- Fix cross-root isolation in built-in selection decorations and virtualized grid cell extraction, row-major ordering in windowed grid selection, virtualized DOM selection reconciliation on endpoint shifts, and Firefox multi-range native selection clearing
