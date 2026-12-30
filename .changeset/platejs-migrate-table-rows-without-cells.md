---
'platejs': patch
---

Migrate Plate v53 and Slate table rows without cells (such as rows covered by a `rowSpan`) into valid empty `tableRow` nodes instead of keeping bare placeholder text or adding phantom cells.
