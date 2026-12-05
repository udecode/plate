---
'plitejs': patch
---

- Add composable reversible schema-lens combinators (`renameField`, `defaultField`, `wrapNode`, `convertValue`, `renameElement`, `renameRecordSet`, `composeSchemaLenses`, `invertSchemaLens`), `defineSchemaLensGraph`, `translateDocumentWithSchemaLens`, and `translateDocumentChangeWithSchemaLens`
- Add live multi-version schema evolution via `SyncServerOptions.schemaLenses` without resetting room history, composing with grant `EditorLens`, `getDocument({ schema })`, projection cursor fencing, and Cloudflare Durable Object hibernation
- Add cross-version replay and `mergeCold` schema translation via `schemaLenses` on `createLocalOplog` and `localSync`
