---
'platejs': patch
---

- Re-export `PersistedDocument`, `PersistedSelection`, and `editor.read.persisted(options?)` from `platejs`, move `SerializedEditorSelection` to `platejs/history`, replace `EditorValueInput` with `InitialValue`, and remove `readEditorSelection` and `PlateV54Migration`.
- Treat `source` in `migrateDocument` as a raw-input fallback so persisted envelopes always migrate from their verified schema identity and mixed raw-and-envelope stores convert with one call shape.
- Fold deterministic, list-ownership-gated `listId` assignment into `migrateV54` and remove the standalone `migrateListIdentity` export from `platejs/migrations`.
