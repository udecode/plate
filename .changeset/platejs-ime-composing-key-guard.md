---
'platejs': patch
---

Re-export `isComposingKeyEvent`, `ComposingKeyEventLike`, and `ComposingEditorLike` from `platejs/react`, accept React keyboard events in `shouldHandleShortcut` and `matchShortcut`, and apply the unified IME composition guard across shortcut, combobox, table, ink, board, resizable, and CodeMirror handlers.
