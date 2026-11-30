---
'platejs': patch
---

- Add `platejs/sync/postgres` re-exporting `postgresStorage`, `postgresSyncSchemaSql`, and PostgreSQL adapter types
- Re-export `SYNC_MAX_ENTRY_META_BYTES`, `SyncDocumentSnapshot`, `SyncGetDocumentOptions`, `SyncJoinRefusal`, `SyncSubmitRefusal`, `SyncReceipt`, and updated server hook/storage types across `platejs/sync` and `platejs/sync/server`
- Accept `initial?: SyncDocumentSnapshot` on `SyncPlugin` and `SyncReactPlugin` for SSR hydration
- Add `policyCode`, `grantMeta`, and `expiresAt` support to `createSyncServerAgent` in `platejs/ai`
