---
'platejs': patch
---

- Check all ranges of `MultiRangeSelection` and cells of `GridCellSelection` in `BaseLockPlugin` lock queries.
- Prevent `NodeSelectionDrag` marquee drags and focus restores on DOM-frozen editables and restrict `NodeSelectionHighlight` to block node selections.
