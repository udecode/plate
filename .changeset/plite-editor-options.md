---
'plitejs': patch
---

Stop narrowing `createEditor` and `useCreateEditor` document types from `initialValue`, remove `EditorValueFromOptions` and `PluginsFromOptions` from public root exports, and fix `useCreateEditor` inherited option handling

**Migration:** Seeded editors without a schema plugin now infer broad `Value` (assignable to `Editor`). Pass an explicit value type parameter (`createEditor<MyValue>()` or `createEditor<MyValue, typeof plugins>({ plugins, initialValue })`) or install a schema plugin when you need a narrower document type.
