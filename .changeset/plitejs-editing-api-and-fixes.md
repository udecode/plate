---
'plitejs': patch
---

- Move slice deletion from `tx.fragment.delete`, `editor.update.fragment`, `editorCommands.deleteFragment`, `EditorFragmentDeletionOptions`, `EditorTransactionFragmentApi`, and `DeleteFragmentCommand` onto `tx.slice.delete`, `editor.update.slice.delete`, `editorCommands.deleteSlice`, `EditorSliceDeletionOptions`, and `DeleteSliceCommand`.
- Support single-block `NodeSelection` in `tx.break.exit` and refuse inserting default children into read-only containers or read-only-owned roots.
- Enforce full-ancestor and owner-root read-only refusal across marks, `tx.blocks.*`, `NodeSelection` deletion, and hanging slice replacements.
- Unify whole-block landing between commands and raw `tx.text.insert`, `tx.slice.delete`, `tx.break.insert`, and `tx.break.insertSoft`.
- Guard unselectable block voids on boundary deletion, treat zero-distance collapsed deletes at non-editable nodes as no-ops, prevent extra empty lines on hanging container deletes, stop pulling forward collapsed delete carets into untouched empty non-void inlines, and preserve required prefix occupants on two-block `min: 2` forced-layout joins when a default remainder can build.
