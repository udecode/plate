---
'platejs': patch
---

Change `useAuthoredGroups` in `platejs/authored/react` to accept an optional `AuthoredGroupQuery` (`{ at?, authorId? }`) matching `AuthoredPlugin.read.groups`, and re-export `AuthoredGroupQuery` from `platejs/authored/react`.

**Migration:** Replace positional `useAuthoredGroups(blockKey)` calls with `useAuthoredGroups({ at: blockKey })`, or call `useAuthoredGroups()` to read all pending groups in document order.
