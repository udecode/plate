---
'platejs': patch
---

- Fix `useDatabaseView` to filter and sort rows via `applyViewQuery` and seed new rows from active filter defaults via `defaultRowValuesForFilters`.
- Fix table column handle drag reordering to delegate to `tableMoveColumn` so rows containing merged cells move in lockstep without corrupting column alignment.
