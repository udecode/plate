---
"@platejs/table": patch
---

- Add a `path` option to `api.table.getCellSize` and `api.table.getCellBorders` to skip the document search per cell that made `PlateStatic` slow on large tables.
