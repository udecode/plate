---
'platejs': patch
---

- Preserve both `columnWidths` and `colSizes` in lockstep when moving table columns, and align `canMoveTableColumn` with `tableMoveColumn` so moves past `colSpan > 1` spans succeed cleanly.
- Route table row menu moves and drag drops through `tableMoveRow` / `tableCanMoveRow` so rows containing `rowSpan > 1` merges cannot be corrupted.
