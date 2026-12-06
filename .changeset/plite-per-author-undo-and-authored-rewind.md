---
'plitejs': patch
---

- Auto-attribute editor view commits (`createEditorView(editor, { authorId })`) to `commit.author` and preserve record-only immutable steps and surviving mutable record fields across selective undo, redo, and `revert`.
- Add `authored.read.canRewind(target?)` and `authored.api.rewind(target?)` to selectively roll back authored review decisions across intervening edits and live sync rooms.
- Add `{ records: 'replace' }` to `tx.value.replace` and `editor.update.value.replace` for local snapshot restore without stale non-retained records.
- Add `filter`, `onMissingParent`, and `revert` to `useEditorHistory` and re-export causal selective history types from `plitejs/history`.
