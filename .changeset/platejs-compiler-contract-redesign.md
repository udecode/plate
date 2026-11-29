---
'platejs': patch
---

- Move `readEditorSchemaContract`, `diffEditorSchemaContracts`, and the `EditorSchemaContract*` types from `platejs` and `platejs/react` onto `platejs/compiler`.
- Remove `restoreEditorSchemaContract`, `compileEditorSchemaContract`, `GeneratedEditorTypeProvider`, and `EditorCompilation.bindings[].authoredToggle`.
- Extend `EditorPropertyTypes<TPlugins, TSchema = undefined>` with an optional `TSchema` parameter that projects application `schema.properties` types, and widen `SchemaElementSupportsToggle` to accept text-allowing content expressions and `schemaContribution`.
