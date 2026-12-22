---
'platejs': patch
---

- Round table pointer resize measurements and deltas to integer pixels in `useTableResize`
- Preserve non-spec attributes such as `dir` on DOM wrapper elements across reconciler patches
- Snap table side-padding clicks into the adjacent cell and exit grid or node selection on plain editable padding clicks
