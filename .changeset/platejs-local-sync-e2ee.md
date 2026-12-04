---
'platejs': patch
---

- Add `platejs/sync/local` exporting `LocalSyncPlugin` and re-exporting `plitejs/sync/local` storage, oplog, E2EE, and blind-relay APIs.
- Re-export `createWebLocks` and durable `storage`/`locks` options on `SyncPlugin` (`platejs/sync`), and `openWorkspace` on `platejs/workspace`.
