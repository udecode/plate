---
'platejs': patch
---

Allow `Resizable`'s `onResizeEnd` callback to return `false` to discard the local preview width when a resize write is vetoed (for example by `BaseLockPlugin`).
