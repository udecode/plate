---
'platejs': patch
---

- Added `resolvePageNumberDisplay`, `compilePageChromeBrowserPrintCss`, and `PageChromeNumbering` exports to `platejs/page-chrome` for `startAt`, `showOnFirstPage`, and browser `@media print` running headers, footers, and page counters.
- Added DOCX `<w:pgNumType w:start="..." />` import and export round-trip support for `pageNumbering.startAt`.
- Re-exported `PageNumbering` and `PageNumberPosition` from `platejs/pagination`.
