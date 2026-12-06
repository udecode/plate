---
'plitejs': patch
---

Add pure-TS Z-set incremental view maintenance (`WorkspaceQueryStore.watch` with `filter`, `project`, inner/left/`leftMulti` `hashJoin`, exact `aggregate` with `countDistinct`, and `sortTopK`), native FTS5 `fields`/`orderBy`/`offset` on `searchDocs`, recursive CTE `queryHierarchy` (`ancestors` and `descendants`), Worker `watch` RPC (`workspace-query-v2`), `evaluateRecordFilter` on `plitejs/workspace/query`, and `useWorkspaceQuery` on `plitejs/workspace/react`.
