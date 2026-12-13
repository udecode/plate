---
'platejs': patch
---

Add transport-agnostic document save-queue (`createWorkspaceSaveQueue`, `retryWorkspaceSaveUntilDecided`), lazy/eager workspace history coordinator (`createWorkspaceHistoryCoordinator`, `createWorkspaceCrossPageRevealHandler`), and version-history snapshot/diff/restore controller primitives (`groupWorkspaceVersionEntries`, `computeWorkspaceHeaderDiff`, `resolveWorkspaceVersionSelection`, `createWorkspaceVersionRestoreHistoryAction`, `useWorkspaceVersionSelection`, `useWorkspaceVersionController`, `useWorkspaceSettledRefresh`) to `platejs/workspace` and `platejs/workspace/react`
