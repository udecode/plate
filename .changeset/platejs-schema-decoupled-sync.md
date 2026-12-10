---
'platejs': patch
---

Adopt schema-decoupled live sync (`SYNC_PROTOCOL = 4`), `unknown: 'preserve-remote'`, and opaque unknown rendering:

- Remove the `schema-lens` re-exports, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `SchemaLens` steps from `DocumentMigrationStep`.
- Add `unknown?: EditorSchemaUnknownPolicy` to `EditorApplicationSchema` and mark default block content rules `open: true`.
- Forward `renderUnknownElement` on `EditorRoot` and `EditorContent` and re-export `RenderUnknownElementProps` and `RenderUnknownElementRenderer` from `platejs/react`.
- Replace `'schema'` with `'protocol'` and `'unservable'` in `SyncStoppedReason` and `RefusedReason`.
