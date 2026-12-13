---
'platejs': patch
---

- Preserve table column alignment (`:---`, `:---:`, `---:`) from HTML `align` and `text-align` alongside `colSpan`/`rowSpan` grids and `<tfoot>` visual order in Markdown serialization
- Separate compact `<dl>`/`<dt>`/`<dd>` terms and definitions inside block containers and table cells, and suppress empty inline `<code>` backticks
- Skip zero-height hidden diagram source nodes when jumping to matches in `BaseFindPlugin`
