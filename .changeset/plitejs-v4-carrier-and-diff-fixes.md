---
'plitejs': patch
---

- Fix long-paragraph text diffs (>256 units) so existing characters never align onto `authored: insert` marks or collapse past edit distance 1024
- Fix pending element ID fills in `setNode`, lazy inverse register overrides, and deferred V4 replay slice resolution
