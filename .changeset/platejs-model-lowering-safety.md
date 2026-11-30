---
'platejs': patch
---

- Guard plugin schema property handle lookups against `Object.prototype` keys such as `constructor`
- Preserve `schema.content.elements(...)` defaults and `content.default.properties` during Plate model lowering
