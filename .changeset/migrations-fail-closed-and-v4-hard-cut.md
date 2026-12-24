---
'platejs': patch
---

- Enforce fail-closed consecutive migration chains in `defineDocumentMigrations` and `migrateDocument` with and without `plugins`, and remove the legacy array overload (`DocumentMigrationStep`), 3-arg positional overload, implicit shorthand version envelopes, and raw anchor range bypasses.
- Remove deprecated `migrateV54ToVNext`, `isSafeMigrationUrl`, `MigrateV54Input.pendingChanges`, `MigrateV54Input.pendingSteps` (throwing a `TypeError` when callers pass removed pending fields), and all 31 `v4-*` lowering exports from `platejs/migrations`.
- Remove legacy v4 op-based SQLite entry replay from `platejs/sync/cloudflare` `sqliteStorage`, failing closed with a `TypeError` on non-vNext or corrupt `entries` rows above the latest checkpoint (covered legacy rows at or below the checkpoint are skipped; rooms with un-checkpointed legacy rows can recover via `loadCheckpoint` + `reset`).
