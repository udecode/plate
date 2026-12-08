---
'plitejs': patch
---

- Export `DocumentChangeJson` from `plitejs` root alongside `DocumentChange`
- Fix v4 delta inversion, record-delta composition, mixed scalar/set text OT, and `RecordCrdt` same-commit ordering and counter/set materialization
- Fix `editor.branch()` grid canonicalization, `delete_root` conflict resolution, non-saturated counter merging, and re-entrant observer write rebasing
- Fix `DocumentChange.fromJSON(change.toJSON()).invert(base)` step-order parity, `ChangeDraft` checkpoint boundaries, and pure `patch_record` rebase indexing
