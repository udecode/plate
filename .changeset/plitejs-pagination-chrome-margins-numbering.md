---
'plitejs': patch
---

- Added `pageNumbering` (`position`, `showOnFirstPage`, `startAt`) support and codec validation on `PageSettings` and `PageSectionSettings`.
- Measured rendered page header and footer bands in `PaginationSurface` and fed clamped excess height back into effective top and bottom page margins without mutating base page settings.
