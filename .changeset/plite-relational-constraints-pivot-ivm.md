---
'plitejs': patch
---

Add CRDT-safe declarative record constraints (`unique`, `foreignKey` with `cascade`/`restrict`/`set-null`, `check`), O(degree) reverse indexes (`read.records.referencing`, `read.records.violations`), `DiagnosticRecordTarget` and `createRecordConstraintsAnalyzer` in `plitejs/diagnostics`, `computeCriticalPath` in `plitejs/calc`, and multi-key `groupBy` / `ROLLUP` / `CUBE` / `GROUPING SETS`, 2D `pivot`, Kanban `groupedTopK`, AVL `interval`, and Gantt `schedule` IVM stages in `plitejs/workspace/query`

**Migration:**

- Pass `groupBy` as a string array (`groupBy: ['data.status']`) to `aggregateRecords` and `watch({ aggregate })`, and read `group.groupKeys`, `group.groupingMask`, `group.missingMask`, and `group.key` instead of `group.groupKey`.
- Pass a subscription exposing `{ data: readonly TRow[] | undefined; status?: string }` (satisfied directly by `WorkspaceLiveQuery`) to `connectWorkspaceQueryCalc` instead of `{ rows }`.
