---
'platejs': patch
---

- Keep valid in-table selection after `tableRemoveRow`, `tableRemoveColumn`, and `tableInsertColumn` across handle menus, grid selections, and merged spans.
- Preserve every table row and cell and return a valid landing point when deleting a selection that crosses between outside text and a table cell.
