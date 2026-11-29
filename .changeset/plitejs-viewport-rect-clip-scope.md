---
'plitejs': patch
---

Remove `DOMGeometryRect` from `plitejs/dom` and return frozen `ViewportRect` from `editor.api.dom.visibleRect`, widen `useEditableClip` to accept any four-edge viewport rect (`DOMRect`, `DOMRectReadOnly`, or `ViewportRect`), and avoid scheduling unused animation-frame flushes when only `useEditableClip` is mounted.

**Migration:** Replace `DOMGeometryRect` imports from `plitejs/dom` with `ViewportRect`.
