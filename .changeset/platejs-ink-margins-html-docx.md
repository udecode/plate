---
'platejs': minor
'plitejs': patch
---

- Clip cross-page ink strokes cleanly across page headers, footers, footnotes, and top/bottom page margin bands in `PaginationSurface`.
- Overlay ink SVGs directly onto matching rendered HTML blocks in `renderStaticHtml(..., { includeInk: true })` (with a standalone section fallback only for unmatched blocks).
- Support `exportDocx(..., { includeInk: true })` by embedding passive PNG ink drawings right after their anchored paragraphs.
