---
'platejs': patch
---

- Add opt-in `fitToContainer` support to `PaginationContent` in `platejs/pagination/react` to scale paged sheets on narrow viewports without remounting `<EditorContent />`.
- Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `DefinePageSettingsIndexOptions`, `PageSectionBreakEntry`, and `PageSectionOverride` from `platejs/pagination/react`.
- Remove unused internal helper exports (`escapePageChromeHtml`, `escapePageChromeTypstMarkup`, `escapePageChromeTypstString`, `isPagelessWidthPreset`, `isValidTypstLabelSlug`, `normalizePagelessWidthPreset`, `isRepeatingHeaderRow`, and `splitTableHeaderRows`) from `platejs/page-chrome`.
