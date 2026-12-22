---
'platejs': patch
---

- Upgrade object-selected blocks to block selection mode when `selectBlocks` is called in `DndPlugin`
- Deliver `EditorContent` `dragleave`, `dragover`, and `drop` events via native DOM listeners so plugin handlers receive drops over React-portaled blocks
