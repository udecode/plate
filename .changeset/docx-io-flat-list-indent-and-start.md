---
"@platejs/docx-io": patch
---

- Fix the export of flat lists whose indent sits on the block wrapping the list, as `BaseIndentPlugin` renders it: every item came out at level 0. The `ul`/`ol` case now reads the indent from that block when the list itself carries none.
- Fix a numbered list restarting at 1 when its `<ol>` carries a `start` attribute, as `BlockListStatic` writes `listStart`: the converter only read `data-start`. A list interrupted by a paragraph now keeps its numbering.
