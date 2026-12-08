---
'plitejs': patch
---

- Support all four `EditorSelection` arms (`TextSelection`, `NodeSelection`, `MultiRangeSelection`, and `GridCellSelection`) across `state.slice.get`, `tx.slice.delete`, `tx.slice.replace`, `editor.read.slice.fit`, `editor.update.slice.replace`, lens clipboard translation, and `editor.api.dom.clipboard.cut`.
- Pre-validate cut deletion before writing to the system clipboard in `editor.api.dom.clipboard.cut` and enforce atomic read-only guards across `GridCellSelection` and `MultiRangeSelection` deletes.
