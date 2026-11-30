---
'plitejs': patch
---

- Reject malformed `records['shared-state']` entries (missing/extra keys, empty `writeId`, or non-JSON `encoded`) fail-closed across `createEditor`, `schema.assertDocument`, `schema.fitDocument`, and `tx.value.replace`.
- Remove legacy pre-release v1-v4 node selection decoders from history selection decoding and zero-pad `fingerprintEditorJson` output halves to fixed width.
