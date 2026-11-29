---
'plitejs': patch
---

- Remove `SchemaElementShapeFor`, `BaseElement`, `BaseNode`, `BaseText`, `BasePoint`, and `BaseRange`; use `SchemaElementFor`, `Element`, `Node`, `Text`, `Point`, and `Range` instead.
- Add an optional second element-type parameter to `ElementOf<N, TType>` and export `EditorRuntimeCarrier` and `EditorRuntimeOwnerOf<TEditor>` so `getEditorRuntimeOwner` preserves editor types while stripping view-only `root`.
- Enforce own-key document root lookups and reject `Object.prototype` root names across document, selection, schema, anchor, history, content-slice, and Yjs boundaries.
- Fix view scoping on `tx.break.exit`, `view.read.schema.{createDefaultChild,copy,canPlace}`, and `tx.schema.canWrap`, prevent prepared-key residue from discarded specs and rolled-back updates, and deduplicate repeated node references in standalone document views.
