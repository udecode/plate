---
'plitejs': patch
---

- Enforce coordinator view confinement across sensitivity lenses, named-root views, propose-only views, and frozen snapshots in `<EditorRoot>` context, editable keyboard dispatch, and `findByEditorId`, and enforce per-entry lens confinement in `revert` before session-effect checks.
- Reference-count duplicate `HistoryCoordinator.attach` handles symmetrically, isolate `replayingKey` by run ID across `clear(key)`, preserve failed session replay heads on `reconcileLive`, stop `singleStep` `firstWrite` withdrawals with `cascade: false` from cascading, and cancel queued or in-flight `scopeKey` actions on `clear(key)`.
- Filter retained record sets in `settledParts` when `rest` is absent and preserve carry metadata during selective replay.
