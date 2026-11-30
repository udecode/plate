---
'platejs': patch
---

Remove `valueCodecs`, `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` re-exports and expose opaque `EditorStateField`, `EditorEffectType`, and `EditorUpdateAnnotation` handles

**Migration:**

- Replace `valueCodecs` presets with direct inline `persist: { decode, encode, version }` declarations on `defineStateField` and `defineEffect`.
- Update explicit generic annotations from `EditorStateField<T, TEncoded, TCollab>` to `EditorStateField<T>`, and from `EditorEffectType<T, TEncoded, THistory>` / `EditorEffect<T, TEncoded, THistory>` to `EditorEffectType<T, THistory>` / `EditorEffect<T, THistory>`.
- Remove `collab` from `defineEffect` options, remove `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` type imports, and seed initial field values through `defineStateField({ initial })` or `tx.setField(field, value)` instead of `field.serialize(...)` or `field.effect`.
