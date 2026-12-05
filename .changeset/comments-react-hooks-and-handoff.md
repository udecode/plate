---
'platejs': patch
---

Export `useActiveCommentIds`, `usePendingComment`, `useCommentThread`, and `useOpenCommentThreadIds` from `platejs/comments/react`, retain unchanged `useCommentThreadIndex` map references across range edits, and activate newly created comment threads atomically on `api.create()` composer handoff.
