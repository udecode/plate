---
'platejs': patch
---

- Extend `BaseTablePlugin` `read.canSplit` and `update.split` (`TableSplitOptions`) to batch-unmerge all merged cells in multi-cell selections and subdivide an unmerged 1x1 cell into `rows` and `columns` while updating sibling spans and column widths.
- Keep body rows as `<td>` cells when unmerging a merged cell that spanned a header row and body rows.
