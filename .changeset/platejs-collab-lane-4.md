---
'platejs': patch
---

- Remove `clearSyncCache`, `SyncPersistenceMode`, `SyncPluginOptions.persistence`, and `SyncStatus.saveFailed` from `platejs/sync`, rename `SyncApi.resetOutbox()` to `recover()`, and remove `remoteCursorDecoration` from `platejs/sync/react`
- Add view-bound `useSyncApi()` and `AnyEditor | null` safety across `platejs/sync/react` hooks, expose `SyncStatus.decide`, re-export `SyncPresenceMeta` and `SYNC_MAX_PRESENCE_META_BYTES` from `platejs/sync/server`, and support synced-room conditional-head `applyDiff()` via `platejs/diff`
