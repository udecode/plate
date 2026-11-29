---
'platejs': patch
---

- Remove `SchemaElementShapeFor`, `BaseElement`, `BaseNode`, `BaseText`, `BasePoint`, and `BaseRange` re-exports; use `SchemaElementFor`, `Element`, `Node`, `Text`, `Point`, and `Range` instead.
- Export `SchemaPropertySource`, `SchemaPropertyDescriptorMap`, `EditorRuntimeCarrier`, and `EditorRuntimeOwnerOf`.
- Add an optional second contributor type parameter to `EditorElementProps<TPlugin, TContributors>` in `platejs/react` and `platejs/static`.
