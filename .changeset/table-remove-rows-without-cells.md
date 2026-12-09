---
"@platejs/table": patch
---

- Fix table rows without cells, such as a pasted `<tr></tr>`, breaking hydration of server-rendered tables: an empty row is removed and a row with content gets it wrapped into a cell, unless a row span covers the row.
