---
'plitejs': patch
---

- Add first-class spatial pointer presence (`SyncPresencePointer`, `SyncRemotePointer`, `setPresencePointer`, `remotePointer`, `remotePointers`, `subscribeRemotePointers`, `useSyncRemotePointerIds`, `useSyncRemotePointer`, and optional `pointer` on `server.setPresence`) with O(1) per-peer subscription isolation and `#13` lens / `projectRead` masking; lift sync-grant delegation scale (`SYNC_MAX_DELEGATED_ACTORS = 256`, `SYNC_MAX_GRANT_BYTES = 16384`, `SYNC_MAX_GRANT_META_BYTES = 1024`), add delimiter-terminated `{ prefix, access? }` delegation, lazy per-actor writer/mint allocation, revocation-safe queued draft conversion, and bounded LRU `OutboxHead.delegated` pruning. Note: grants with more than 32 entries or `{ prefix }` entries require upgraded v2 clients, and `sync({ delegatedActors })` throws `TypeError` on invalid entries.
