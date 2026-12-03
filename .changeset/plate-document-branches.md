---
'platejs': patch
---

Wire Plate `editor.branch()` runtime cloning (preserving `userId`, plugin stores, dynamic runtime installs, and structural sharing), re-export `isEditorBranch()` and `EditorBranch*` types from `platejs`, and allow direct `createEditorAgent` edits on isolated document branches without pending-suggestion aborts.
