---
'platejs': patch
---

- Cut `platejs/docx/import` and `platejs/docx/export` bundle sizes by over 50% by removing barrel leaks and unifying `WordPastePlugin` onto `HtmlPlugin` and a shared ZIP/CRC-32 layer
- Harden `WordPastePlugin` against cross-origin and control-character `blob:` URLs, CSS `url()` table injections, unsafe `V:IMAGEDATA` sources, and unbounded RTF/DOM inputs while honoring custom plugin HTML codecs, `<pre>` code blocks, and CSS color/background resets
- Fix DOCX import/export XML NCName and declaration validation, case-insensitive OPC part lookups, `blob:sha256` URIs, `customXml` review-record verification, header/footer error propagation, comment/footnote table shading, `table.colSizes`, mention/footnote mappings, deterministic media filenames, and ID seeding
