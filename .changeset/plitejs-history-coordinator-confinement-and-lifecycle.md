---
'plitejs': patch
---

- Enforce coordinator view confinement across sensitivity lenses, named-root views, propose-only views, and frozen snapshots in both `<EditorRoot>` context and editable keyboard dispatch.
- Reference-count duplicate `HistoryCoordinator.attach` handles symmetrically and cancel queued or in-flight `scopeKey` actions on `clear(key)`.
- Filter retained record sets in `settledParts` when `rest` is absent and preserve carry metadata during selective replay.
