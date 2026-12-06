---
'platejs': patch
---

- Fix typing slowdown in large documents with CRDT comments: refreshing a comment anchor after an edit now reads only the blocks around the comment.
- Fix unresolved comments re-checking their block on every keystroke while their quoted text is still missing.
- Fix every keystroke next to a CRDT comment syncing a rewritten comment record to all peers when the comment's anchor still resolves to the same text.
