---
'plitejs': patch
---

Defer `SyncServer` room editor rollback during `onAdmit` and `onBeforeCompact` until a re-entrant read/write or non-settled exit needs it, avoiding redundant rollback and reapply transactions on accepted commits
