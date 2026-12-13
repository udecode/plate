---
'platejs': patch
---

Add transport-agnostic workspace document lifecycle and editor session controllers (`createDocumentLifecycleController`, `createDocumentWriteQueue`, `createDocumentTitleBurstController`, `runDocumentReplay`, `findCachedDocumentSummary`, `createLocalDocumentSaver`, `attachSyncedEditorHistory`, `registerDocumentHistoryEffects`, `resolveDocumentPermissions`, `computeDocumentSyncState`) in `platejs/workspace` and matching React hooks/bridges in `platejs/workspace/react`.
