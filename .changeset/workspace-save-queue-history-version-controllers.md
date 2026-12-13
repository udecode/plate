---
'platejs': patch
---

Add transport-agnostic document save-queue (`createWorkspaceSaveQueue`, `retryWorkspaceSaveUntilDecided`), zero-runtime-dependency lazy history coordinator (`platejs/history/lazy`), and neutral version-history grouping, selection, and restore-replay primitives (`groupWorkspaceVersionEntries`, `resolveWorkspaceVersionSelection`, `createWorkspaceVersionRestoreHistoryAction`) to `platejs/workspace`
