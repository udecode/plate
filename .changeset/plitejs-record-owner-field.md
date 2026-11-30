---
'plitejs': patch
---

- Add `SchemaRecordSet.ownerField` to enforce per-author record ownership under `access: 'suggest'` grants
- Protect `namedBy` record sets under `access: 'suggest'` (put-if-absent and drop only when unreferenced) and refuse `set_register` writes to owned or `namedBy` sets
- Allow `propose-only` views to write `suggestWritable` record sets
