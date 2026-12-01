---
'platejs': patch
---

- Reject duplicate ZIP entry names (exact and case-insensitive) in `importDocx`, tighten `customXml` review-part verification against block-boundary, void-element, URL, and multi-part tampering, and report unresolved `<w:hyperlink>` targets as lossy under `lossPolicy: 'reject'`
- Synthesize Word `w:rPrChange` revisions through the canonical run-property compiler so pending formatting suggestions preserve color, background, font, highlight, code, and keyboard marks, scale wide-table cell widths to match `w:tblGrid`, resolve `highlight` + `backgroundColor` without conflicting Word fills, and apply `styles.taskChecked` to checked task headings and image captions
- Fix Word table `<w:bidiVisual w:val="0"/>` detection, non-combining `m:acc` math accents, nested OMML revision counting, `renderLatexToOmml` fallback reporting, `numStyleLink` `basedOn` inheritance, code-block indent warnings, named-root table review diagnostics, and `toDocxComments` empty-message `omittedCount`
