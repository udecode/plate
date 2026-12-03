---
'plitejs': patch
---

- Add typed mutable CRDT record sets (`defineRecordSet`, `SchemaRecordSet` `fields`, `mixins`, `tagField`, `mutable`, `orderField`, `scope: 'session' | 'document'`, `unknownFields`, and per-field `acl` / `scopeTags`) with `read.records.*`, `tx.records.patch`, `commit.changed.records()`, and O(1) `dependsOn: 'records' | { recordSet, id?, field? }` selector buckets.
- Export base-62 fractional-index utilities (`fractionalKeyBetween`, `fractionalKeysBetween`, `isValidFractionalKey`, `compareFractionalKeys`) and bounded join-semilattice record CRDT primitives (`createRecordStamp`, `compareRecordStamp`, `createRecordCrdtState`, `applyRecordCrdtOp`, `mergeRecordCrdtState`, `materializeRecordCrdtState`).
- Replace the v4 `set_register` wire step with unified `patch_record` (`put | patch | drop`), store `records['shared-state']` entries as direct JSON `{ value, writeId }` instead of double-encoded strings, and bump `SYNC_RULES` to 12.
