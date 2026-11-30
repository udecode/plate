---
'platejs': patch
---

- Re-export `clearSyncCache`, `DocumentChangeJson`, `SyncAccess`, `SyncStoppedReason`, `SyncConnectRequest`, `SyncPeerMatch`, and `SyncServer` across `platejs/sync*`
- Skip persistent `editor-sync-cache-v1` caching for editors using the unconfigured `'local'` default user ID
- Update `platejs/sync/cloudflare` to expose typed `SyncRoomHost<TServer>.server`, `alarm()`, and `SyncRoomOptions`
