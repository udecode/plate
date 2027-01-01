---
'platejs': patch
---

Remove `allBlocks` from `platejs` and `platejs/core`

**Migration:** Read only the range you need with `firstBlock`, `lastBlock`, `blocksIn(editor, range)`, or `visitBlocks(editor, range, fn)`. For an explicit whole-root read, pass `span(0, editor.doc.size(root), root)`.
