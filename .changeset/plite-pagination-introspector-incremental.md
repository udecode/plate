---
'plitejs': patch
---

- Fix `useLayoutIntrospector` and `usePageOfBlock` resetting to `null` after incremental single-block edits in `PaginationSurface`, and skip the sparse incremental fast path while flow pagination or line-break listeners are active.
- Report accurate `endPageIndex` and `endDisplayPageNumber` in `LayoutIntrospector.getPageOfBlock` for multi-page non-flow blocks.
