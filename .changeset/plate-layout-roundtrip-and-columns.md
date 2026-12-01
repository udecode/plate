---
'platejs': patch
---

- Round-trip paragraph `lineHeight` and non-list `indent` through DOCX import and export.
- Decode pasted HTML margin indentation across `px`, `pt`, `em`, `rem`, `in`, `cm`, and `mm` units.
- Reject direct nested `columnGroup` nodes inside `column` elements in the schema.
