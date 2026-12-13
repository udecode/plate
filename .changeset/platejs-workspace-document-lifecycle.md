---
'platejs': patch
---

Add neutral workspace document session and mutation primitives (`createKeyedWriteQueue`, `createDocumentTitleBurstController`, `runDocumentReplay`, `classifyDocumentReplayError`, `findCachedDocumentSummary`, `moveDocumentInLists`, `computeDocumentSyncState`, `createLocalDocumentSaver`, `attachSyncedEditorHistory`, `createDocumentHistoryEffectHandler`, `registerDocumentHistoryEffects`, `attachDocumentRoomCatchUp`, `hasUnsavedDocumentChanges`) in `platejs/workspace` and React hooks/bridges (`useDocumentTitleBurst`, `useWorkspaceLocalSave`, `useWorkspaceSyncSession`, `WorkspaceHistoryBridge`) in `platejs/workspace/react`.
