---
'platejs': patch
---

- Add `PageBreakPlugin` and `pageBreakInsert` to `platejs/pagination` (and `platejs/pagination/react`) with `Mod+Enter`, single-press Backspace/Delete removal, HTML `break-after: page` round-trip, DOCX `<w:br w:type="page"/>` export/import round-trip, and zero-height paged solver placement without phantom blank pages
- Add `columnGroupBreak` to `ColumnGroupPlugin` (`platejs`) and `columnBreakBefore` helpers (`pageFlowSetColumnBreakBefore`, `pageFlowColumnBreakBefore`) to `PageFlowPlugin`
- Emit live `@media print` `@page` rules from standalone `PaginationPlugin` (`formatCssPageSize`, `formatPaginationPrintCss`, `printPageRule` prop on `PaginationContent`/`PaginationSurface`) across all 11 presets, orientation, and custom page dimensions
- Fix `LockPlugin` edge-Enter escape inside locked table rows to hydrate a valid editable cell before setting selection
