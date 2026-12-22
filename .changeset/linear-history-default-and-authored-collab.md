---
'platejs': patch
---

- Default `HistoryPlugin` to linear undo/redo without collaborative rebasing; register `CollabHistoryPlugin` (or `SyncPlugin`) when OT rebasing or custom effect replay is needed.
- Export `AuthoredCollabPlugin` from `platejs/authored/collab`.
