---
'plitejs': patch
---

Persist canonical `PersistedDocument` envelopes in `openWorkspace({ storage })`, widen `WorkspaceCreateEditorContext.initialValue` to `EditorDocumentValue | PersistedDocument`, add `'corrupt-storage'` and `'schema-mismatch'` to `WorkspaceErrorCode`, and enforce fail-closed validation across cold `workspace.importCold()`, `workspace.readDocument()`, `WorkspaceQueryStore`, and `LocalOplog`.
