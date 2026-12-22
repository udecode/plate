---
'platejs': patch
---

- Upgrade object-selected blocks to block selection mode when `selectBlocks` is called in `DndPlugin`
- Deliver `EditorContent` `dragleave`, `dragover`, and `drop` events over React-portaled blocks via native DOM fallback while preserving React drag-event propagation for editable targets
