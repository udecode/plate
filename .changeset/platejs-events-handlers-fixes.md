---
'platejs': patch
---

- Fix `normalize.removeEmpty` deleting elements that contain inline voids, atoms, objects, or content roots, and skip removal on locked or read-only nodes
- Delegate `insertBreak` on locked or read-only blocks from `OverridePlugin` so `BaseLockPlugin` can insert an escape paragraph cleanly
- Fix `AffinityPlugin` trapping arrow-key movement at block boundaries on single-mark `hard`-affinity text and leaking metadata text properties such as `authored` into pending marks
- Prevent plugin keyboard shortcuts and `editOnly` DOM handlers from running or throwing in `AuthoredPlugin` preview views
- Pass a root-scoped editor to `BlockPlaceholderPlugin` `query` callbacks inside named content roots
