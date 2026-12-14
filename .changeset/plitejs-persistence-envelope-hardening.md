---
'plitejs': patch
---

- Export `isPersistedDocument` to validate canonical `PersistedDocument` envelope structure, schema identity, selection, and document containers fail-closed.
- Widen `WorkspaceCreateDocOptions.initialValue` to accept `PersistedDocument` and fence named-schema live and evicted workspace checkpoints against cross-schema restores.
- Validate WeakMap-attached document records in `assertNoDroppedInputRecords` and fail closed (`corrupt-schema-identity`) on malformed persisted SQL sync `schema_identity` rows.
