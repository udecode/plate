---
'platejs': patch
---

- Re-export `isPersistedDocument` from `platejs` and use it in `sanitizeImportDocument`.
- Preserve WeakMap-attached records and `__proto__` record IDs across `migrateDocument` inputs and step outputs.
