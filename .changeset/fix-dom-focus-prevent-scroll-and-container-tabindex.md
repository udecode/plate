---
'platejs': patch
---

- Default `editor.api.dom.focus()` to `preventScroll: true` so returning focus to a scrolled editor preserves scroll position unless `{ preventScroll: false }` is passed
- Forward direct `EditorContainer` focus from outside into its editable content so Firefox `Tab` navigation does not stop on scrollable editor containers
