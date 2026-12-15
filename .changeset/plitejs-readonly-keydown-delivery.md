---
'plitejs': patch
---

Deliver `Editable` `onKeyDown` handlers in read-only mode (both on focused roots and via a selection-scoped document listener when the DOM selection sits inside a non-focusable read-only root) without focus-stealing caret repair, and expose `editor.read.view.isBlocksReadOnly()` on `EditorStateViewApi`.
