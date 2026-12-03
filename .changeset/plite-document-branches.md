---
'plitejs': patch
---

Add first-class copy-on-write document branches via `editor.branch()` and `isEditorBranch()`, with ABA-free `checkpoint()`/`restore()`, causal `diff()`, and three-way `rebase()`/`merge()` over tree edits, mutable CRDT records, immutable records, shared state, and offline `sync()` rooms.
