---
'plitejs': patch
---

- Move `readEditorSchemaContract`, `diffEditorSchemaContracts`, and the `EditorSchemaContract*` types off `plitejs` onto the new public headless subpath `plitejs/compiler`.
- Remove `restoreEditorSchemaContract`, `compileEditorSchemaContract`, and unused compiler exports from `plitejs` and `plitejs/internal`.
- Slim serialized `EditorSchemaContract` output to `formatVersion: 2` by dropping restoration-only derived tables while keeping a `formatVersion: 1` compatibility reader in `readEditorSchemaContract`.
- Fix `COMPILED_SCHEMA_CACHE` so `recordSets` callbacks (`namedBy.names`, `keep`) are stripped on cache storage and rebound per editor, and include `contentRoots[slot].structure` in the compiled schema fingerprint (`storageRevision: 4`) and `EditorSchemaDelta` while keeping `storageRevision: 3` contracts readable.
