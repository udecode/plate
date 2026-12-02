---
'platejs': patch
---

Improve Word `.docx` tracked changes and comments fidelity:

- Export full 5-part modern Word comment packages (`comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, and `people.xml`) with valid MS-DOCX relationships and UTC timestamps.
- Import Word `commentsExtensible.xml` UTC dates (`w16cex:dateUtc`), native run/paragraph format revisions (`w:rPrChange`, `w:pPrChange`), paired move revisions (`w:moveFrom`/`w:moveTo`), point-anchored comments, and lossless table row revisions (`w:trPr/w:ins|w:del`).
- Retain the `.docx` source on round-trip when multiple authors share one editor instance.
