---
'plitejs': patch
---

Repeat pinned table header rows across continuation pages in `PaginationSurface`, deducting repeated header height from continuation slices with tall-header guards and rendering non-editable, clipboard-isolated continuation header mirrors that mirror live first-page header edits and hand off to native `<thead>` in `@media print`.
