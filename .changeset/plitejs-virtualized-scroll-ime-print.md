---
'plitejs': patch
---

- Add window-scroll virtualization fallback, ignore unbounded `overflow-y: auto` wrappers, retain active IME composing blocks during scroll, and mount all blocks in static flow on print in `VirtualizedEditorContent`
