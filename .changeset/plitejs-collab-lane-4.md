---
'plitejs': patch
---

- Switch `plitejs/sync` to online-first in-memory reconnect buffering with a browser `beforeunload` warning when `unsent > 0`; remove `clearSyncCache`, `SyncPersistenceMode`, `SyncPluginOptions.persistence`, and `SyncStatus.saveFailed`, and rename `SyncApi.resetOutbox()` to `recover()`
- Enforce `SyncGrant` continuously across read-only state (`core/view-state`), `AuthoredPlugin` Suggesting clamping, `SyncStatus.decide`, live `delegatedActors` revocation, and fail-closed `server.broadcast()` under `projectRead`
- Add conditional-head CAS to synced `applyDiff()` (`prepareDiff({ editor })` / `merge({ editor })`) and `server.run()` / `server.update()` (`{ ifHead }`), add `'suggest'` recovery to `SyncApi.decide()`, add view-bound `useSyncApi()` to `plitejs/sync/react`, widen `loopbackTransport` `token` to `SyncTokenResult`, and re-export presence metadata types from `plitejs/sync/server`
- Fix nested human/delegated suggestions mixing actors in `commitAuthoredActors`, in-flight batch stalling after `edit -> read -> edit` grant transitions, and stale kept cards remaining after retried entries settle
