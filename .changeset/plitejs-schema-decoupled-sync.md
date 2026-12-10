---
'plitejs': patch
---

Replace bidirectional `schemaLenses` with schema-decoupled sync (`SYNC_PROTOCOL = 4`), `unknown: 'preserve-remote'`, and opaque unknown rendering:

- Remove `SchemaLensError`, `composeSchemaLenses`, `convertValue`, `defaultField`, `defineSchemaLens`, `defineSchemaLensGraph`, `invertSchemaLens`, `isSchemaLens`, `isSchemaLensGraph`, `renameElement`, `renameField`, `renameRecordSet`, `translateContentSliceWithSchemaLens`, `translateDocumentChangeWithSchemaLens`, `translateDocumentWithSchemaLens`, `wrapNode`, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `InterchangePipelineOptions.schemaLens`.
- Add `unknown: 'preserve-remote'` to `EditorSchemaUnknownPolicy` and `open?: true` to `SchemaContentGroupRule`, keeping local writes closed while preserving unknown blocks, unknown inlines, unknown properties, and plain non-`authored-*` record sets from remote commits and persisted loads.
- Add `renderUnknownElement` on `EditorRoot` and `EditorContent` (`RenderUnknownElementProps`) to render unknown elements as non-editable opaque fallbacks (`contentEditable={false}`), blocking local interior edits and local deletes or copies on unknown elements with `childRoots`.
- Bump `SYNC_PROTOCOL` to `4` with contract-projected wire compatibility (`v4:` on `SyncServer` and `v4-oplog:` on `LocalOplog`), replace `'schema'` with `'protocol'` and `'unservable'` in `SyncStoppedReason` and `RefusedReason`, and promote v3 rooms in place on wake.
