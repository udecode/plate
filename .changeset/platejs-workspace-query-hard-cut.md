---
'platejs': patch
---

Mirror `plitejs/workspace/query` hardening and API removal in `platejs/workspace/query`:

- Remove re-exports for Worker RPC (`createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`), multi-tab query proxies (`mountMultiTabQueryStore`, `coordinatedWorkspaceQueryStore`), `fuseReciprocalRank`, `hybridSearchDocs`, `VectorIndexAdapter`, `storeBlocks`, and `LiveQuerySpec` `pivot` / `schedule` / `groupedTopK` / `interval` stages
- Require atomic `SqliteQueryDriver.batch` and expose v4 sensitivity confinement, `aggregateRecords` `orderBy[].nulls`, and `LiveQueryAggregateSpec.maxGroups`
