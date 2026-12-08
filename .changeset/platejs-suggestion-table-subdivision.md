---
'platejs': patch
---

Support 1x1 table cell subdivision (`table.update.split({ rows, columns })`) in Suggestion mode

- Enable `table.read.canSplit({ rows, columns })` and `table.update.split({ rows, columns })` while proposing, recording one `'split'` grid suggestion that preserves shown column widths and matches Editing on accept and restores cleanly on reject
