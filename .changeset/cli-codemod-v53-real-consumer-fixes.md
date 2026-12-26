---
'@platejs/cli': patch
---

Fix `v53-to-v54` codemod rewrites and diagnostics surfaced by real v53 apps: rename re-exported local identifiers (`export { FindReplacePlugin }`), map `platejs/static#serializeHtml` to `renderStaticHtml` and `createStaticEditor` to `createEditor`, map `deserializeMd` to `markdownDeserialize`, stop rewriting `toPlatePlugin` to `nodeView` or non-Plate `.withComponent()` calls, strip `useEditor<T>()` type arguments, and flag `useEditorSelector(fn, [])`, `editor.getType()`, and missing removed v53 exports.
