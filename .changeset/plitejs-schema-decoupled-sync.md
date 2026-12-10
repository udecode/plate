---
'plitejs': patch
---

Replace bidirectional `schemaLenses` with capability-subset sync (`SYNC_PROTOCOL = 5`), closed-local `unknown: 'preserve'`, and opaque unknown rendering:

- Remove `SchemaLensError`, `composeSchemaLenses`, `convertValue`, `defaultField`, `defineSchemaLens`, `defineSchemaLensGraph`, `invertSchemaLens`, `isSchemaLens`, `isSchemaLensGraph`, `renameElement`, `renameField`, `renameRecordSet`, `translateContentSliceWithSchemaLens`, `translateDocumentChangeWithSchemaLens`, `translateDocumentWithSchemaLens`, `wrapNode`, `SyncSchemaBoundary`, `SyncServerOptions.schemaLenses`, `LocalOplogOptions.schemaLenses`, and `InterchangePipelineOptions.schemaLens`.
- Keep `EditorSchemaUnknownPolicy` at `'reject' | 'preserve'`, closing local writes on complete schemas with `unknown: 'preserve'` while preserving unknown blocks, parent-context unknown inlines, unknown properties, and remote non-`authored-*` record patches as opaque unknowns (`open?: true` on `SchemaContentGroupRule`).
- Add `renderUnknownElement` on `EditorRoot` and `EditorContent` (`RenderUnknownElementProps`) to render unknown elements as non-editable opaque fallbacks (`contentEditable={false}`), blocking local interior edits and local deletes, undo-deletes, or copies on unknown elements with `childRoots`.
- Bump `SYNC_PROTOCOL` to `5` with monotonic capability-subset negotiation (`server >= client` via 1-RTT exact-hash fast path + authorized `capabilities-required` fallback), persisted room `wireContract` for directional same-version wake promotion, calm `'protocol'`/`'unservable'` stop reasons, and read-only-fenced auto-recovery for clean tabs across room epoch resets.
