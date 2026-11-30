---
'plitejs': patch
---

Return `undefined` or `false` instead of throwing when reading ranges, adjacent points, or edge checks on an empty container element such as a `rowSpan`-covered table row.
