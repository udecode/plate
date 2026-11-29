---
'platejs': patch
---

- Bound prepared `text/html` clipboard payloads exceeding 5 MiB by raw transfer bytes in `decodeHtmlDataTransfer` while keeping parser node and depth limits on the prepared HTML
- Add `impact` (`'lossless' | 'lossy'`) to `html-parser-recovery`, `html-unsupported-metadata`, `html-unsupported-root`, `markdown-tag-repair`, `markdown-property-omitted`, `markdown-unsupported-metadata`, and `markdown-unsupported-root` diagnostics
- Include `model.property` on HTML continuation property omissions and report that property name in `importDocx` `property-dropped` diagnostics
