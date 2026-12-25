---
'platejs': patch
---

Fix `SyncPlugin` `isReadOnly()` and `beforeCommit` to enforce live `access: 'read' | 'none'` grants and allow selection-only commits when read-only.
