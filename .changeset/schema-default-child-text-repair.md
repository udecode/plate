---
'platejs': patch
---

Fix `schema.createDefaultChild` and empty-parent repair so emptying a text block or inline container (such as accepting deletions that empty a paragraph holding a link) leaves an empty text leaf instead of inserting a nested empty paragraph.
