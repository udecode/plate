---
'platejs': patch
---

- Remove `editor.anchor.save`, `editor.anchor.restore`, and `EditorDocumentRange` re-exports from `platejs` and `platejs/react`
- Rebase `comments.creation` history redo across `history-skip` edits and read stored comment anchor coordinates explicitly independent of Authored preview mode
