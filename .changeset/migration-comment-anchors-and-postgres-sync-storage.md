---
'platejs': patch
---

Preserve exact comment anchor ranges across text-node merges during `migrateDocument` and `migrateV54`, and implement `SyncStorage` on `postgresStorage()` so it plugs directly into `createSyncServer({ storage })`.
