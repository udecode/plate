---
'plitejs': patch
---

- Fix warm schema compilation, rebind, and blueprint caches to re-run custom property/record-field default and content-prefix validators, distinguish explicit `defineEditorSchema` `closedLocalWrites` and JSON default array ordering in cache keys, isolate `VALIDATED_BY_SCHEMA` across editors with custom validators while preserving same-editor reconfigures, reject `counter` descriptors in `readEditorSchemaContract`, and include `exclusiveGroupIds` and `closedLocalWrites` in `createCompiledEditorSchemaDelta`.
