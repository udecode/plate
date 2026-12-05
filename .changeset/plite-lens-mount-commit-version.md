---
'plitejs': patch
---

- Register the lens runtime host from `defineLens` and `composeLenses` so `<EditorRoot lens>` and `createEditorView(editor, { lens })` work under `"sideEffects": false` bundlers
- Fix `<EditorRoot lens>` dropping the first visible commits when mounted after earlier commits on the host editor
