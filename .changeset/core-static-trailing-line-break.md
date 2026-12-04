---
"@platejs/core": patch
---

- Fix `PlateStatic` and `serializeHtml` hiding the empty line when the last text of a block ends with a line break, such as Shift+Enter at the end of a paragraph. The static output now shows it as the editor does. The extra line break browsers need is written in a `data-plate-prevent-deserialization` span, so HTML deserialization ignores it.
