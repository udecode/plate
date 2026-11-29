---
'platejs': patch
---

Emit the HTML5 `datetime` attribute on canonical `BaseDatePlugin` `<time>` elements, decode pasted Google Docs date smart chips (`span[data-rich-links]`), and validate canonical calendar days in UTC during Markdown and HTML serialization so output does not vary by host timezone.
