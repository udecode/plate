---
'platejs': patch
---

Consolidate Plate React read hooks and selection reads:

- Add `editor.read.selection.value()` and remove `readEditorSelection`
- Merge `useEditorPluginStore` into `usePluginStore(editor, plugin, ...)`
- Remove `useElementPath`, `useEditorId`, `useEditorMounted`, `useEditorHasSelection`, `useEditorValue`, `useEditorSelection`, and `createZustandStore` from `platejs/react`

**Migration:** Replace `readEditorSelection(editor)` with `editor.read.selection.value()`, `useEditorPluginStore(editor, ...)` with `usePluginStore(editor, ...)`, `useElementPath()` with `usePath()`, `useEditorId()` with `useEditor().id`, `useEditorMounted()` with `useEditorRootElement(useEditor()) !== null`, `useEditorHasSelection()` with `useEditorSelector((editor) => editor.read.selection() !== null, { dependsOn: 'selection' })`, `useEditorSelection()` with `useEditorSelector((editor) => editor.read.selection(), { dependsOn: ['selection', 'document'] })`, and `useEditorValue()` with `useEditorSelector((editor) => editor.read.children(), { dependsOn: 'document', equalityFn: Object.is })`.
