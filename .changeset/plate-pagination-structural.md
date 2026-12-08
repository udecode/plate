---
'platejs': patch
---

- Add opt-in `fitToContainer` support to `PaginationContent` in `platejs/pagination/react` to scale paged sheets on narrow viewports (including RTL layouts) without remounting `<EditorContent />`.
- Derive DOCX export `<w:sectPr>` boundaries and story roots directly from top-level `sectionBreak` blocks (emitting a lossy `section-properties-change` diagnostic for tracked section-break changes in `review` mode), and preserve per-section `columns` and `size` in `platejs/page-chrome`.
- Re-export `DEFAULT_PAGE_SETTINGS`, `definePageSettingsIndex`, `DefinePageSettingsIndexOptions`, `PageSectionBreakEntry`, and `PageSectionOverride` from `platejs/pagination/react`.
- Remove unused internal helper exports (`escapePageChromeHtml`, `escapePageChromeTypstMarkup`, `escapePageChromeTypstString`, `isPagelessWidthPreset`, `isValidTypstLabelSlug`, `normalizePagelessWidthPreset`, `isRepeatingHeaderRow`, and `splitTableHeaderRows`) from `platejs/page-chrome`.
