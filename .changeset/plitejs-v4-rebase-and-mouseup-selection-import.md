---
'plitejs': patch
---

Rebase v4 steps over an incremental mutable state instead of re-indexing and cloning the document per pair, and skip stale deferred mouseup selection imports after a newer edit or selection placement.
