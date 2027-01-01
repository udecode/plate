---
'platejs': patch
---

- Mount, edit, undo and scroll without forced layout while a view has no highlight or overlay to draw, also with `FindPlugin` and `LintPlugin` installed
- Add optional `isActive(editor)` to `DecorationSource` with `isPaint: true`, so that a source with nothing to highlight costs a view nothing
- Speed up inserting and deleting columns in long tables, and undo and redo of both
- Reduce the download size of `platejs`, `platejs/html`, and `platejs/table`
- Fix marks chosen for the next letter in one root that stayed on when the caret went to the same position in another root
