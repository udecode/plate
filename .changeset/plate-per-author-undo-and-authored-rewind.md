---
'platejs': patch
---

- Auto-attribute Plate editor and view commits from `createEditor({ userId })` and `createEditorView(editor, { authorId })` so `editor.api.history.undo({ authors })`, `redo({ authors })`, and `revert` work across text, suggestions, and ink marks without manual `author` options.
- Add `ignoredOrigins` and `trackedOrigins` to `HistoryPlugin` state, forward `filter` and `onMissingParent` in `useEditorHistory`, and re-export causal history types from `platejs/history` and `AuthoredRewindTarget` from `platejs/authored`.
