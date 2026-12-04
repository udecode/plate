---
'plitejs': patch
---

- Add `plitejs/workspace/query` providing a disposable, runtime-neutral SQLite `WorkspaceQueryStore` with external-content FTS5 BM25 search, JSON1 generated columns, keyset pagination, typed record queries and aggregations, and zero-`COOP`/`COEP` Web Worker RPC (`createWorkspaceQueryStore`, `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `compileShapeFilterToSql`, `compileRecordFilterToSql`, `compileFts5Query`, `extractDocumentBodyText`, `WorkspaceQueryError`).
- Add `Workspace.subscribeDeltas()` and `Workspace.deltaSeq()` on `plitejs/workspace` for atomic O(delta) document and record ingestion without breaking `workspace.subscribe()` early cutoff.
