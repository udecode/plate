---
'platejs': patch
---

- Unify read-only `groupBy` and `setGroupBy` state inside `useDatabaseView` and add `afterRowId` support to `addNewRow`.
- Prune unused internal helper exports from `platejs/database` and remove unused `createMemoryDatabaseListHook` from `platejs/database/react`.
