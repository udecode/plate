---
'platejs': patch
---

Add `storage: 'crdt'` option (`CommentStorageMode`) to `BaseCommentsPlugin` and `CommentsPlugin` to persist and sync comment threads, replies, resolve state, app data, and quote-verified anchors natively over `platejs/sync` while keeping `storage: 'external'` as the default.
