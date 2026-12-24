---
'platejs': patch
---

Fix `SingleBlockPlugin` to insert `\n` on Enter and keep the first line break when collapsing pasted multi-block content, fix `SingleLinePlugin` to block Enter and Shift+Enter and join pasted blocks with spaces, preserve caret placement and single-step undo across root collapses, and prevent `TrailingBlockPlugin` from appending a second block when either constraint is active.
