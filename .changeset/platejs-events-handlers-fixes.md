---
'platejs': patch
---

- Fix `normalize.removeEmpty` deleting elements that contain inline voids, atoms, objects, or content roots
- Fix `AffinityPlugin` trapping arrow-key movement at block boundaries on single-mark `hard`-affinity text
- Pass a root-scoped editor to `BlockPlaceholderPlugin` `query` callbacks inside named content roots
