---
'platejs': patch
---

- Remove unused `defineFacetSlot`, `FacetSlot`, `FacetPrecedence`, `EditorStateRecordsApi`, `EditorTransactionRecordsApi`, and `EditorTransactionSpecBuilder` exports from `platejs` and `platejs/core` (use `defineFacet` and `definePluginCompartment`).
- Forward `policy` (`history`, `tags`, `origin`) and preserve selection in `useSetStateField`, and scope `useStateFieldValue` per field key via `commit.dirtyStateKeys` (covering shared, local persisted, and local runtime state fields).
- Enforce `tx.setField` no-op suppression, mutable value clone isolation, `history: 'ignore'` filtering, `persist.version` validation, and `defineLens({ stateFields })` confinement across `shared-state` and local runtime state fields.
