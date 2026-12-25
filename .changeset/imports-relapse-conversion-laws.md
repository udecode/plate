---
'platejs': patch
---

Enforce upfront option, limit, `lossPolicy`, and pending-suggestion `projection` validation across `parseHtml`, `serializeHtml`, and `serializePlainText`, and restore `lossPolicy: 'reject'` as the default for standalone `parseHtml`.
