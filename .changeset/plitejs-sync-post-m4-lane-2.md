---
'plitejs': patch
---

- Update `SyncStorage` with monotonic `(epoch, head, revision)` CAS fencing (`settle` now returns `SyncSettleResult`, `checkpoints` returns `CheckpointMeta[]`, `reset` accepts optional `expected` and returns `SyncRoomUpdateResult`, and `peek()`, `readSnapshot()`, and `updateSchema()` are required for custom adapters), immutable writer marks/receipts, and automatic legacy Durable Object SQLite migration in `plitejs/sync/cloudflare`
- Add lineage-ordered named schema evolution (`updateSchema` and `migrate`), `OutboxHead.schema` kept recovery, and public `unload` / `checkpointEvery` options on `createSyncServer`
- Add `SyncGrant.meta`, async `onAdmit` policy admission (`'policy'` + `code`), two-mode `projectRead` with turn-free fail-closed `server.getDocument`, ordered out-of-turn `onSettled`/`onRefused` observers, and `retentionMs`/`onBeforeCompact` history archival
- Add dependency-free `plitejs/sync/postgres` exporting `postgresStorage` and `postgresSyncSchemaSql`
- Add optional SSR hydration via `initial?: SyncDocumentSnapshot` on `sync()` and digest verification in `hello`
