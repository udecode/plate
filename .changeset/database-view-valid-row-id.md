---
'platejs': patch
---

Fix `useDatabaseView().addNewRow` to generate 16-character base58 row IDs with `createDatabaseKey()` instead of non-base58 local keys rejected by `isDatabaseNewRowId`.
