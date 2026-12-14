---
'platejs': patch
---

- Fix partial `editOnly` object defaults (`editOnly: { on: false }`) in native BlockFlow rendering so omitted `render`, `inject`, and `slots` flags stay edit-only in read-only views.
- Fix `inject.nodeProps` text injection matching for plain `nodeKey` and `styleKey` or `query`-only text plugins.
- Harden `render.domSpec`, `Component.domSpec`, `wrapNodeChildren.domSpec`, and `render.useViewElementAttributes` by rejecting unsafe tags, event handlers, refs, and all reserved `data-editor-*` host attributes.
- Align empty-`tags` `DOMLeafSpec` rendering across BlockFlow, React fallback, and `EditorStatic` without extra inner `<span>` wrappers or duplicate `domSpec` evaluations.
