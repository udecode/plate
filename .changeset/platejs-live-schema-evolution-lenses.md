---
'platejs': patch
---

- Re-export `plitejs` schema-lens combinators, `defineSchemaLensGraph`, translation helpers, and `SyncSchemaBoundary` types from `platejs` and `platejs/sync/server`
- Accept `SchemaLens` values directly as steps in `defineDocumentMigrations` while preserving detached selections and comment anchors
