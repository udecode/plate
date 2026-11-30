---
'plitejs': patch
---

- Fix leaked keyboard and pointer listeners and stale press state on unmount or root swap during Shift selection extension and read-only presses
- Fix Shadow DOM selection lookup and `getComposedRanges` unwrapping in `editor.api.dom.resolveVisualPoint` and multi-editor Shadow DOM `selectionchange` routing
- Ignore cross-realm form input `selectionchange` events inside mounted editors
