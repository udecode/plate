---
'platejs': patch
---

Avoid per-cell table row scans in `readTableCellInfo` and `countTableLeadingHeaderRows` so static table rendering scales linearly with row count.
