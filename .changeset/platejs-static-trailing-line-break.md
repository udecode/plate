---
'platejs': patch
---

- Fix `EditorStatic` and `renderStaticHtml` hiding the empty line when the last text of a block ends with a line break, and preserve root `style` attributes such as `white-space: pre-wrap` when parsing static HTML documents.
