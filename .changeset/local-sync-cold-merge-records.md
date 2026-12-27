---
'platejs': patch
---

Preserve document `records`, `meta`, and `roots` (including ink marks) across concurrent `LocalSyncPlugin` and `createLocalOplog` imports, and apply chosen values when resolving non-block local-sync conflicts.
