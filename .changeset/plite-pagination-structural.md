---
'plitejs': patch
---

- Fix `PaginationSurface` and chrome-band font invalidation on WebKit by subscribing to `FontFaceSet` `loading` and `ready` cycles alongside `loadingdone` without double-clearing cached measurements.
- Fix ordinary mounted tables inside virtualized multi-column `PaginationSurface` views to span all columns consistently with non-virtualized pagination.
- Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, and section-settings types from `plitejs/pagination/react`, and add `@media print` reset rules for `[data-page-fit-sizer]` and `[data-page-fit-content]`.
