---
'plitejs': patch
---

- Keep scoped-view `tx.selection.setNodes` calls in the active view root even after an earlier transaction step moved selection to another root.
- Require matching endpoint roots across stateless range, selection, anchor, and `unhangRange` boundaries so mixed-root ranges fail loudly instead of mutating the wrong root.
- Normalize endpoint roots in `setSelection` and whole-block landings, preserve `Span` inputs in `stripLocationRoots`, and compare aliased roots against live target roots during block drops from proposed previews.
