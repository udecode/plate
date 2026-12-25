---
'platejs': patch
---

- Keep caret selection inside surviving cells after `tableRemoveRow` and `tableRemoveColumn` delete a single-cell target row or column.
- Preserve every table row and cell when deleting a selection that crosses between outside text and a table cell.
