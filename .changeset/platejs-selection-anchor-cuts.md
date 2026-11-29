---
'platejs': patch
---

- Remove the re-exported `SelectionValue`, `SpanApi`, `SpanInterface`, and `EditorSelectionTargetOptions` aliases from `platejs` to match `plitejs` (use `EditorSelection` and `LocationApi.isSpan`).
- Guard `NodeSelection` pointer capture and post-drag `finishFrame` focus restoration against synthetic/released pointers, disconnected editables, and focus drift.
