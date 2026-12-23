---
'platejs': patch
---

Fix suggesting-mode forward and backward deletes on emptied paragraphs before code blocks, headings, and tables so accepting or previewing preserves block types and removes the emptied paragraph instead of demoting code blocks or leaving an empty paragraph before a table.
