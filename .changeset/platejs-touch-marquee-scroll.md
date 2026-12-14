---
'platejs': patch
---

Ignore touch pointers in `NodeSelectionDrag` when starting on the editable root so single-finger touch scrolling on empty editor padding does not trigger marquee block selection.
