---
'platejs': patch
---

Align Plate root exports and `useStateFieldValue` with single-store shared state fields, `'configuration'` commits, and `StateFieldDescriptor` cuts

- Share default `useStateFieldValue` equality for cloned non-JSON field values (`Date`, `Map`, `Set`, `Uint8Array`) while preserving custom `field.compare`
- Re-export `LocalStateFieldDescriptor` and `SharedStateFieldDescriptor`, remove `invertEffect`, `mapEffect`, `encodeEditorEffect`, and `decodeEditorEffect` from `platejs`, and retire `field.effect` on `collab: 'shared'` fields

**Migration:**

- Replace `commit.dirtyStateKeys.includes('$configuration')` with `commit.changed.hasAny('configuration')`, and add `'configuration'` to `dependsOn` or `commit.changed.hasAny(...)` checks that relied on `'state'` waking on plugin reconfiguration.
- Replace `editor.read.meta()` with `editor.read.value().meta` or `editor.read.getField(field)`.
- Update shared fields via `tx.setField(field, value)` instead of `tx.effects.emit(field.effect, ...)`, and serialize collaborative changes with `commit.changes.toJSON()` instead of `encodeEditorEffect` / `decodeEditorEffect`.
