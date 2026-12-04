---
'platejs': patch
---

- Add `platejs/workspace/query` re-exporting the disposable SQLite `WorkspaceQueryStore`, SQL filter compilers, FTS5 query compiler, and Web Worker RPC helpers (`createWorkspaceQueryStore`, `createWorkspaceQueryWorkerHost`, `createWorkspaceQueryWorkerClient`, `compileShapeFilterToSql`, `compileRecordFilterToSql`, `compileFts5Query`, `extractDocumentBodyText`, `WorkspaceQueryError`).
- Re-export `WorkspaceDelta`, `WorkspaceDocDelta`, `WorkspaceRecordDelta`, and `WorkspaceRemoveReason` from `platejs/workspace`.
