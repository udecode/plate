---
'platejs': patch
---

Fix `SyncPlugin` `isReadOnly()` and `beforeCommit` to enforce live `access: 'read'` grants while keeping selection updates usable.
