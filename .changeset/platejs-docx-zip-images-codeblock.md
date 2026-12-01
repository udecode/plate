---
'platejs': patch
---

- Remove the optional `jszip` peer dependency from `platejs/docx/export` so DOCX export and import both use `@zip.js/zip.js` directly without extra packages
- Decode embedded raster body images through `BaseImagePlugin` (bounded by `DocxImportLimits.maxImageBytes` and `maxTotalImageBytes`) and round-trip `codeBlock` nodes through Word `HTML Preformatted` styles
- Report unresolved Word footnote references as lossy diagnostics, reject duplicate root metadata relationships and uninspected ZIP metadata during source retention, classify dropped endnotes as invalidated, and cap Word RTF clipboard images at 5 MiB per image / 20 MiB total
