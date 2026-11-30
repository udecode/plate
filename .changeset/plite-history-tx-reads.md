---
'plitejs': patch
---

- Fix `tx.history()`, `tx.history.hasUndo()`, `tx.history.hasRedo()`, and `tx.history.pending()` inside active `editor.update((tx) => ...)` transactions (and strip `txOnly` controls in `editor.read.transaction` specs)
- Avoid bumping `editor.read.history().revision` on skipped or remote commits when both undo and redo stacks are empty
