---
'platejs': patch
---

Upgrade default linear history when `BaseCommentsPlugin` is installed so comment creation and resolution undo and redo without an explicit `HistoryPlugin`, and skip redundant view-state `Editable` re-renders on scoped views when read-only and preview state are unchanged.
