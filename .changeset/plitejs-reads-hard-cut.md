---
'plitejs': patch
---

Add `editor.read.selection.value()` for whole-document semantic selection reads (preserving named roots and `NodeSelection`), add optional `(selector?, options?)` to `useElementPath`, and remove `readEditorSelection`, `useEditorSelection`, `useNodeSelector`, and `useTextSelector` from public `plitejs` and `plitejs/react` exports.

**Migration:** Replace `readEditorSelection(editor)` with `editor.read.selection.value()`. Replace `useEditorSelection()` with `useEditorSelector((editor) => editor.read.selection(), { dependsOn: ['selection', 'document'] })`. Replace `useNodeSelector` and `useTextSelector` with `useEditorSelector` (using `{ nodeKey }` in `dependsOn`) or `useElementPath`.
