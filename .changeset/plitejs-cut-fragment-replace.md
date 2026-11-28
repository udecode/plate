---
'plitejs': patch
---

Remove `tx.fragment.replace` and `editor.update.fragment.replace` in favor of `slice.replace(ContentSlice.closed(...))`, and expose `slice` on `EditorCorrectionTransaction`.
