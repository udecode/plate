---
'platejs': patch
---

Ignore unsupported custom widget drags over void blocks in `handleDragOverTextRich` and clear void drop cursors in capture-phase `drop` and `dragend` listeners so child `stopPropagation()` cannot leave a stuck drop line.
