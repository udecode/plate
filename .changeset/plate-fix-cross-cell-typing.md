---
'platejs': patch
---

- Fix typing over a DOM selection spanning multiple table cells throwing `RangeError` in Editing and Suggesting modes, and prevent multi-cell text inserts from clearing read-only cells or clobbering unrelated explicit targets.
