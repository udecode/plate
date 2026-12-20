---
'platejs': patch
---

Compile editor commands and queries with each kit. Editors created through `platejs` keep their existing command surfaces. The standalone history plugin now provides linear undo and redo, and sync adds collaborative replay.

Linear history clears undo and redo when a structural edit skips history. This prevents an older command from changing the wrong node. Use `CollabHistoryPlugin` to rebase history across structural edits.

Use the browser inspector from `platejs/testing` with the mount's `inspect` option. Pass a React renderer explicitly when rendering static content with React components.
