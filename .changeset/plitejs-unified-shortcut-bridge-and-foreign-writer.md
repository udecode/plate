---
'plitejs': patch
---

- Unify `WorkspaceUndoManager` and `HistoryCoordinator` onto one global history shortcut bridge with `id` and `matchesEditorId`, synchronous `preventDefault()` on runnable shortcuts, held key-repeat pause, and direct `MultiBuffer` editor history binding
- Attribute skipped workspace branch merges, `WorkspaceUndoManager` replays, transclusion replicas, and `'history-foreign-writer'` updates as foreign writers in per-editor causal history while keeping local maintenance commits as self
- Add `skipHistory` option to `detachTransclusionPortal`
