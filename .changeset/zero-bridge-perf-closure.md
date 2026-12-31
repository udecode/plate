---
'platejs': patch
---

- Add `doc.splices(before, root)` structural block diffing, `next(true)` subtree skipping on `doc.nodes`, `Grid.isPlain`, and optional `GridReader.type` cross-cell typing
- Scope list, indent, table, and AI block normalization rules to dirty nodes, index local history runs, chunk large non-virtualized roots (`>= 1,000` blocks) for layout containment, and reuse unchanged nested view rows and compiled plugin graphs
- Render headless table grid-selection DOM attributes directly from `TablePlugin`, speed up incremental `FindPlugin` scans and synchronous browser HTML paste, trim `platejs/html` boot payload, and remove `platejs/authored` static dependency from the table registry component
