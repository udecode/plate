---
'platejs': patch
---

Adopt capability-subset live sync (`SYNC_PROTOCOL = 5`), default `unknown: 'preserve'` on named schemas, and opaque unknown rendering:

- Remove the `schema-lens` re-exports, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `SchemaLens` steps from `DocumentMigrationStep`.
- Add `unknown?: EditorSchemaUnknownPolicy` to `EditorApplicationSchema` (defaulting named schemas with `id` and `version` to `unknown: 'preserve'`) and mark default block content rules `open: true`.
- Forward `renderUnknownElement` on `EditorRoot` and `EditorContent` and re-export `RenderUnknownElementProps` and `RenderUnknownElementRenderer` from `platejs/react`.
- Replace `'schema'` with `'protocol'` and `'unservable'` in `SyncStoppedReason` and `RefusedReason`.
