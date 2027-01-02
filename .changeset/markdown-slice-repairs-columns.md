---
'platejs': patch
---

Fix `parseMarkdown` with `mode: 'slice'` and `markdownStream().finish()` to repair a block that the schema refuses, such as a column group with one column, instead of failing
