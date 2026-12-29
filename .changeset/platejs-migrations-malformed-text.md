---
'platejs': patch
---

- Report half of a UTF-16 surrogate pair as `malformed-text` in every importer of `platejs/migrations`
- Return `diagnostics` from `migrateDocument` for text that U+FFFD had to repair
