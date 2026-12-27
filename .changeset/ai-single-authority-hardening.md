---
'platejs': patch
---

- Fix `SpeculativeLane` transaction staging so lane-only transactions preserve document version and work under `stateFields: 'deny'` lenses, and record `baseValue` on `createBranch` for direct `commitBranch` conflict detection.
- Enforce lens confinement and stable block identity across `aiDraftSession`, `writeProposal`, `inlineAIRequest`, `hasEditableAISelection`, `serializeAIEditContext`, `annotatePendingAuthoredBlocks`, and `readWorkspaceAiRecordRefs`; add `readLens` to `useWorkspaceAiSession`.
- Make `applyAiBlockRefresh` verify `updateResult` and structural block equality, make Copilot type-ahead rollback-safe with `copilotStop` lane cleanup, and guard late `AIPlugin` stream writes after `aiSetError`.
- Remove unused exports (`WorkspaceAiSessionStatus`, `EditorAgentCaretRect`, `EditorAgentCaretGeometry`, `AIDefinition`, `CopilotPluginState`, and `aiSetShowChanges` from `platejs/ai/react`; `EditorAgentTarget`, `EditorInkPassageMark`, and duplicate headless Copilot exports from `platejs/ai`).
