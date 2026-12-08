---
'plitejs': patch
---

Add incremental multi-owner diagnostics and transactional quick-fix actions (`plitejs/diagnostics`, `plitejs/workspace`, `plitejs/workspace/react`), including `(owner, docId)`-namespaced `createDiagnosticStore`, `createDiagnosticsPlugin` with dirty-block incremental analysis and `#22` resilient-anchor resolution, synchronous `applyDiagnosticAction` / `applyDiagnosticActions`, `connectWorkspaceDiagnostics`, atomic multi-doc `applyWorkspaceDiagnosticActions` (including `intent: 'propose'`), `createMultiBufferDiagnosticDecorationSource`, `locateMultiBufferDiagnostic`, and `useWorkspaceProblems`.
