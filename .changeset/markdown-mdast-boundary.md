---
'platejs': patch
---

Add `encodeMdast` and `decodeMdast` on `platejs/markdown` and `editor.api.markdown` to convert directly between Plate documents and standard `mdast` `Root` (`MdRoot`) trees without requiring `unified`, `remark-parse`, or `remark-stringify` at runtime.
