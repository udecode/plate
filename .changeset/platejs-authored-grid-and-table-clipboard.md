---
'platejs': patch
---

- Re-export `kind: 'grid'` on `AuthoredChangePart` and `AuthoredGroupPart` from `platejs/authored` and handle `kind: 'grid'` in `editorAgent` stored-document visibility checks and suggestion summaries.
- Guard `TablePlugin`'s iOS Safari clipboard bridge cleanup timer so it clears the DOM selection only if the selection still matches the bridged cell range.
