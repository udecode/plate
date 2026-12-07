---
'platejs': patch
---

- Emit `moveFrom` and `moveTo` tokens alongside `delete` and `insert` in `data-editor-authored-kind` for paired move suggestions
- Enable Suggesting-mode table row moves, column moves, and stored-rectangular cell merge and unmerge in `BaseTablePlugin`
- Export and import paired move suggestions as native Word `w:moveFrom` and `w:moveTo` ranges with bookmarks in `platejs/docx`
- Support `move` and cell-unit `grid` authored change parts in `createEditorAgent`
