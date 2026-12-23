---
'platejs': patch
---

Isolate `defineEffect`, `bindHistoryCoordinator`, `SyncedRootCache`, and local sync storage adapters (`memoryStorageAdapter`, `indexedDbStorageAdapter`, `coordinatedStorageAdapter`) into zero-dependency leaf modules so shell and session imports do not pull core editor modules into startup bundles.
