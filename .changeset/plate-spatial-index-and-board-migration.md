---
'platejs': patch
---

- Export `platejs/spatial` mirroring `plitejs/spatial` by identity, and re-export `useSyncRemoteRecordSelectionIds` / `useSyncRemoteRecordSelection` from `platejs/sync/react`.
- Migrate `platejs/board/react` spatial indexing and move/resize snapping onto `platejs/spatial` and remove the `rbush` dependency.
