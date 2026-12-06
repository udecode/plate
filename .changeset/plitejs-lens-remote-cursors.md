---
'plitejs': patch
---

Remote collaborator carets inside a lens view (such as a live deck slide) now land on the block they belong to: `useSyncRemoteCursorGeometry` maps canonical sync presence into the view's coordinates and hides carets the lens does not show.
