---
'platejs': patch
---

- Add `doc.splices(before, root)` structural block diffing and `next(true)` subtree skipping on `doc.nodes`
- Scope list, indent, table, and AI block normalization rules to dirty nodes, index local history runs, and reuse unchanged nested view rows and compiled plugin graphs
- Render headless table grid-selection DOM attributes directly from `TablePlugin`, trim `platejs/html` boot payload, and remove `platejs/authored` static dependency from the table registry component
