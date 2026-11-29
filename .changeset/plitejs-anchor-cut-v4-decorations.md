---
'plitejs': patch
---

- Remove `editor.anchor.save`, `editor.anchor.restore`, and `EditorDocumentRange` (persist plain ranges or feature-level anchors beside the document and recreate live runtime anchors on load)
- Project `anchor.resolve()` through its capture view by default so `anchor.resolve()` matches `anchor.resolve(captureView)` in Authored previews
- Unify v4 ID-addressed point mapping across live anchors, anchor history recovery, history selection restore, and sync presence (threading the confirmed outbox base through unsent presence batches)
- Fix `DecorationSource` refresh lifecycle bugs: stop auto-retrying throwing observer pushes outside commits, preserve pending typing and outer observer keys across nested observer pushes, guard freshness resets by generation, and run initial full refresh when `observe()` only refreshes partially or throws synchronously
