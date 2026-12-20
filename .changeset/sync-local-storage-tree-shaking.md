---
'platejs': patch
---

Mark `platejs/sync/local` top-level plugin, port, and crypto initializers pure so importing `indexedDbStorageAdapter` or `memoryStorageAdapter` tree-shakes `LocalSyncPlugin`, E2EE crypto, and core editor modules.
