---
'platejs': patch
---

- Avoid inserting an empty trailing paragraph when clicking below the last block in `AuthoredPlugin` suggesting mode (`focusOrAppendTrailingBlock` places the caret at the end of the last block instead of creating an empty suggestion).
- Extract leading emoji icons from `<aside>🔥 Text</aside>` and `<aside><p>🔥 Text</p></aside>` callout HTML during paste without requiring a `<br>` separator.
