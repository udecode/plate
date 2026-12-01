---
'plitejs': patch
---

Export `SchemaPlugin` from `plitejs`, return it from `defineEditorSchema`, and default `EditorCommand` to the core editor without referencing internal types in generated consumer `.d.ts` files.
