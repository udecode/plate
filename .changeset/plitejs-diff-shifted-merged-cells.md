---
'plitejs': patch
---

Pair shifted merged table cells (`colSpan`/`rowSpan`) in `compare` when covered columns and rows align so edits inside shifted merged cells diff inline instead of replacing the whole cell.
