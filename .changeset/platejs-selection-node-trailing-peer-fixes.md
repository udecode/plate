---
'platejs': patch
---

- Clear stray collapsed DOM carets while node selection is active in `EditorContent`
- Place the caret in the trailing text leaf when clicking past trailing inline elements without `DndPlugin`
- Keep peer-view click collapse bookmarks from overwriting another view's live selection
