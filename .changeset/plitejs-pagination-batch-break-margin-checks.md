---
'plitejs': patch
---

Skip unchanged page-break margin re-measurement and batch changed break-boundary checks under a single measuring toggle in `PaginationSurface` so multi-page documents avoid per-break synchronous layout thrashing.
