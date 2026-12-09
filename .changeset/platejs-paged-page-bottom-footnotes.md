---
'platejs': patch
---

Render page-bottom footnotes in Paged mode via `footnotePageFlowIndex`, `createPageFootnotesLens`, and `PagedFootnotesBand` without changing the stored footnote schema, and emit CSS `@footnote` and Typst `#footnote[...]` in `compilePageChromePrintHtml` and `compilePageChromeToTypst`.
