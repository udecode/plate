---
'@platejs/cli': patch
---

Refine `v53-to-v54` `<Plate>` child classification for control containers, HTML/conditional controls, and custom `*Editor` surfaces; add deterministic rewrites for `exportToDocx`, `serializeMd`, `deserializeMd`, `TRange` (preserving DOM global `Range` via `Range as TRange`), `jsx` from `@platejs/test-utils`, `isDefined`, and `CreatePlateEditorOptions`; emit `v53-plugin-builder-shape`, `platejs-version-unbumped` (persisting across reruns and auto-bumping once residual legacy imports are gone), `.overrideEditor`, and editor property/history diagnostics (`editor-children-removed`, `editor-selection-removed`, `editor-history-removed`, scoped to Plate files and `*editor` receivers); and emit manual diagnostics for removed v53 exports (`KEYS`, `NodeApi`/`ElementApi`/`TextApi`/`PathApi`/`RangeApi`, `withHOC`, `TPlateEditor`, `H1Plugin`-`H6Plugin`, `CodeLinePlugin`, and `TableCellHeaderPlugin`).
