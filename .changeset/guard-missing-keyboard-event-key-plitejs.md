---
'plitejs': patch
---

Return `false` from `isHotkey` and guard DOM `keydown` handling when a browser event omits `event.key`, such as iPadOS Safari Apple Pencil Scribble.
