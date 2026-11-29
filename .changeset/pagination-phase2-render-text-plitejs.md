---
'plitejs': patch
---

Collapse `RenderTextProps` back to a single host type by removing `RenderTextHostProps`, `RenderTextPieceProps`, and `piece`, and delete legacy paged-projection, soft-line-end, view-line, and placed-drag internals from `plitejs/dom` and `plitejs/react`.
