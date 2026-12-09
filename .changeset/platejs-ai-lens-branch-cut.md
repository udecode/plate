---
'platejs': patch
---

Replace `EditorVisibilityFilter`, `createAIEditPatchSession`, and `editor_debug_inspect` in `platejs/ai` with `EditorLens` confinement (`lens: 'allow-all' | EditorLens`), `commitAIEditBranch` over `editor.branch()`, and `MutationBudget` guards; speed up Plate `editor.branch()` forks.

**Migration:**

- Pass a `defineLens(...)` policy (or `'allow-all'`) to `lens`, or pass a lens-confined `EditorView` directly to `createEditorAgent`, `createSyncServerAgent`, `applyAIEditPatches`, `serializeAIWorkspaceContext`, `serializeAIEditContext`, `serializeAISelectionMarkdown`, `AIPlugin.api.start`, `CopilotPlugin`, and `useEditorAgent`.
- Replace `createAIEditPatchSession` staging with `const branch = view.branch()`, `applyAIEditPatches(branch, edits, { access: 'edit', authorId, delivery: 'direct' })`, and `commitAIEditBranch(branch, view, { authorId, delivery, expectedRevisions, reason })`.
- Remove `debug: true` from `getEditorTools` / `createEditorAgent` / `useEditorAgent` options.
