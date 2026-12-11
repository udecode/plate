---
'platejs': patch
---

- Remove zero-caller `createArtifactTurnController` (and its 8 types) plus `extractAIPlainText` from `platejs/ai`, dropping `platejs/workspace` and `platejs/workspace/history` from `platejs/ai`'s entrypoint dependencies.
- Re-export `useRangeGeometry` from `platejs/react` and back `useEditorAgentCaretGeometry` on it.
- Enforce session-bound `AIPlugin.api.start`, read-only view guards across `AIPlugin` and `decideChange`, and guard-refusal preservation on `discard`/`hide`/`reset`.
- Fix Copilot inline footnote plain-text extraction to resolve the configured footnote reference type and read `ref`.
