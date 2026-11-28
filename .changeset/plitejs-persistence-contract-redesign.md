---
'plitejs': patch
---

- Add `editor.read.persisted(options?)` to read canonical `{ document, schema, selection? }` envelopes across named roots, `NodeSelection`, authored preview lenses, and captured-document views.
- Rename `PersistedDocumentInput` to `PersistedDocument`, export `PersistedSelection`, widen `InitialValue<V>` to accept `PersistedDocument<V>`, widen `CreateEditorOptions.initialSelection` to `PersistedSelection`, and accept `PersistedDocument` in `createEditor({ initialValue })`.
- Remove `readEditorSelection` from `plitejs` (use `editor.read.persisted({ selection: true })` to persist selections) and move `SerializedEditorSelection` to `plitejs/history`.
- Unify envelope detection to require both `document` and `schema` without `children`, reject `meta.__proto__` on persisted document ingress, normalize `-0` in `valueCodecs.number`, and remove unused persistence exports from `plitejs/internal`.
