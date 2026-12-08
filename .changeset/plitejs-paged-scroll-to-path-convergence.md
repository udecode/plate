---
'plitejs': patch
---

- Converge virtualized `PaginationSurface` `scrollToPath` jumps onto measured blocks without scroll oscillation or scroll-anchor jitter, and keep paged virtualization bound to its enclosing view root when focus enters nested roots.
