---
'platejs': patch
---

- Unify `platejs/ai` onto `LocalEditorAgent` (`executeSync` and `commitBranch`), `getEditorTools`, and `parseEditorEdits`; remove the redundant `workspaceProtocol` exports (`AIEditPatch*`, `AIWorkspaceContext`, `applyAIEditPatches`, `commitAIEditBranch`, `getAIEditPatchSchema`, `parseAIEditPatches`, `serializeAIWorkspaceContext`).
- Update `useEditorAgent` in `platejs/ai/react` to return `LocalEditorAgent`.
- Enforce `MutationBudget`, pending-suggestion conflict checks, lens-pruned container guards, and direct-edit agent attribution across local and branch-bound edits.
