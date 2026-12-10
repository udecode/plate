---
'plitejs': patch
---

Harden `plitejs/workspace/query` sensitivity confinement and remove unshipped worker, multi-tab proxy, block-cache, hybrid-vector, and advanced live-view surfaces:

- Remove `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `mountMultiTabQueryStore`, `coordinatedWorkspaceQueryStore`, `fuseReciprocalRank`, `hybridSearchDocs`, `VectorIndexAdapter`, `storeBlocks` (`getDocumentSkeleton`, `hydrateBlocks`, `updateBlockHeightHints`), and `LiveQuerySpec` `pivot` / `schedule` / `groupedTopK` / `interval` stages
- Require atomic `SqliteQueryDriver.batch` on `createWorkspaceQueryStore`
- Bump query cache schema to v4, persist body-derived sensitivity across summary-only updates and workspace attaches, floor record visibility by parent document sensitivity, support `orderBy[].nulls` in `aggregateRecords`, fix `avg()` overflow handling, and add `LiveQueryAggregateSpec.maxGroups`
