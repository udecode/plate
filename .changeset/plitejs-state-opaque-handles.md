---
'plitejs': patch
---

Narrow `EditorStateField`, `EditorEffectType`, and `EditorUpdateAnnotation` into frozen opaque handles, remove `valueCodecs`, `defineEffect({ collab })`, `StateFieldCollabPolicy`, `SerializedEditorValue`, `SerializedEditorEffect`, and `field.effect`, and treat decoded `undefined` uniformly as absent

- Narrow `EditorStateField<TValue>`, `EditorEffectType<TValue, THistory>`, and `EditorUpdateAnnotation<TValue>` to frozen opaque handles (`key` plus `name` on state fields) without exposing internal runtime callbacks (`serialize`, `deserialize`, `compare`, `initial`, `persist`, `history`, `collab`, `reduce`, `effect`, `invert`, `map`, `combine`), and drop the `TEncoded` type argument from `EditorEffect<TValue, THistory>`
- Remove `valueCodecs`, `defineEffect({ collab })`, `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect` from `plitejs`
- Treat `persist.decode` and `legacyDecoders` returning `undefined` uniformly as absent (`initial`) across cold load, late install, captured views, persisted completion, `TransactionSpec` replay, and `tx.value.replace`

**Migration:**

- Replace `{ ...valueCodecs.string, version: 1 }` and other `valueCodecs` presets with direct inline `persist: { decode, encode, version }` declarations on `defineStateField` and `defineEffect`.
- Update explicit generic annotations from `EditorStateField<T, TEncoded, TCollab>` to `EditorStateField<T>`, and from `EditorEffectType<T, TEncoded, THistory>` / `EditorEffect<T, TEncoded, THistory>` to `EditorEffectType<T, THistory>` / `EditorEffect<T, THistory>`.
- Remove `collab` from `defineEffect` options and remove imports of `StateFieldCollabPolicy`, `SerializedEditorValue`, and `SerializedEditorEffect`.
- Seed default field values through `defineStateField({ initial })` or `tx.setField(field, value)` instead of `meta: { [field.key]: field.serialize(...) }`, and update fields with `tx.setField(field, value)` instead of reading `field.effect`.
