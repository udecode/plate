---
'platejs': patch
---

- Re-export `plitejs` spatial pointer presence types, hooks (`useSyncRemotePointerIds`, `useSyncRemotePointer`), and lifted sync-grant delegation constants and `{ prefix, access? }` matchers from `platejs/sync`, `platejs/sync/server`, and `platejs/sync/react`. Note: grants with more than 32 entries or `{ prefix }` entries require upgraded v2 clients, and `SyncPlugin.create({ delegatedActors })` throws `TypeError` on invalid entries.
