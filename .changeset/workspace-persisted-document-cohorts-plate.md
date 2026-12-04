---
'platejs': patch
---

Re-export widened `WorkspaceCreateEditorContext.initialValue` (`EditorDocumentValue | PersistedDocument`) and fail-closed `WorkspaceErrorCode` (`'corrupt-storage'`, `'schema-mismatch'`) from `platejs/workspace` so `openWorkspace({ storage })` composes directly with `migrateDocument(..., { source: 'current' })`.
