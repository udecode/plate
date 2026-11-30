---
'platejs': patch
---

- Preserve table column widths, positive `marginLeft`, row heights, direct cell/row/table shading, and explicit or hidden (`nil`) cell borders in `importDocx` and `exportDocx`.
- Decode Word `Table of Contents` content controls and `TOC` fields into `toc` blocks in `importDocx`, and wrap exported `toc` blocks in an `editor:toc` content control for lossless round-trips.
- Preserve normalized column widths, row heights, positive table indentation, cell shading, and explicit borders when pasting tables from Microsoft Word or Excel via `WordPastePlugin`.
- Validate `limits` (`maxBytes`, `maxNodes`, `maxDepth`) as positive safe integers throwing `TypeError` across HTML and Markdown parsing and streaming APIs.
- Preserve the editor value type `V` in `HtmlApi<V>.serialize({ document })`.
