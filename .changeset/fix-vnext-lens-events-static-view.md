---
'platejs': patch
---

- Enforce recursive `elements.where` projection and write checks for nested elements in `defineLens`
- Dispatch plugin `on.copy`, `on.cut`, `on.paste`, `on.compositionStart`, `on.compositionUpdate`, and `on.compositionEnd` handlers in `EditorContent`
- Propagate non-hook component errors during `renderStaticHtml` instead of falling back silently
- Resolve installed custom plugin APIs on `editor.api.<name>`, pass view-scoped editors into plugin `update` factories, skip block-level `insert` synthesis for inline elements, and map projected text leaves by origin in `createEditorView`
