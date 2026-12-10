---
'platejs': patch
---

Unify `platejs/page-chrome` on edge-safe `plitejs/pagination` settings, section projection, metrics, and Word/OOXML page numbering, and align `platejs/pagination` exports with the simplified pagination surface.

**Migration:** Import `DEFAULT_PAGE_SETTINGS`, `pageSettingsCodec`, `PageSettings`, `PageSectionSettings`, `PageMargins`, `PageNumbering`, `PageNumberPosition`, `PageOrientation`, `PagePreset`, `PageSizePx`, `PageStoryRoots`, and `PageColumns` from `platejs/pagination` instead of the removed `DEFAULT_PAGE_CHROME_SETTINGS`, `decodePageChromeSettings`, and `PageChrome*` duplicates on `platejs/page-chrome`. Replace `PaginationRenderFloatProps` and `createPaginationLineBreakDecorations` usages (uncalled surfaces removed).
