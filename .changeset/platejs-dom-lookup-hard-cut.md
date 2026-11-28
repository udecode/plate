---
'platejs': patch
---

- Remove `DOMResolutionError` from `platejs/dom` and adopt the single nullable `editor.api.dom` lookup contract (`resolve*` and `resolveWindow(): Window | null`).

**Migration:** Replace `editor.api.dom.assert*` with nullable `editor.api.dom.resolve*`, replace `editor.api.dom.getWindow()` with `editor.api.dom.resolveWindow()`, and replace `editor.api.dom.findKey(node)` / `resolvePath(node)` / `isReadOnly()` with `editor.key(node)`, `editor.read.nodes.path(node)`, and `editor.api.react.isReadOnly()`.
