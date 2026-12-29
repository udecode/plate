---
'platejs': patch
---

- Check a pasted Plate slice against the schema, and read the HTML or text beside it when the slice does not fit
- Drop script addresses, MDX source code, and review marks from a slice that another page wrote
- Report what a slice loses as `ClipboardDiagnostic` in `readClipboardSlice` and `onPasteResult`
