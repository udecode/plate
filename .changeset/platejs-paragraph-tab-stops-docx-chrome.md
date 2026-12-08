---
'platejs': patch
---

- Add paragraph tab stops: `IndentPlugin` stores sorted, deduplicated `tabStops` (`{ alignment: 'left' | 'center' | 'right', positionPx }`) through `tx.plugin(IndentPlugin).setTabStops(stops)`, and exports `normalizeParagraphTabStops`
- Export and import paragraph tab stops as Word `w:tabs`
- Add `lineNumbers` and `watermark` options to `exportDocx`, written as Word line numbering and a header watermark
- Return imported Word line numbering and watermarks as `pageChrome` on `importDocx` results
