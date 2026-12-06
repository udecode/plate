---
'platejs': patch
---

- Add `computeAIDraftDiff`, `extractAIPlainText`, `AIDraftSnapshot.sourceText`, and `AIPlugin` `showChanges` / `turnCount` state (`setShowChanges`, `toggleShowChanges`, `preserveShowChanges`) for live inline AI diff toggling without mutating `SpeculativeLane` or canonical document state.
