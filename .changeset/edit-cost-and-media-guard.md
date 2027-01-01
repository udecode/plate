---
'platejs': patch
---

- Check only the changed elements in `MediaGuardPlugin`, so a document that came with a refused URL can be edited
- Write Markdown once for all the edits before the next queued microtask in an uncontrolled `useMarkdownSpanSession`. Its `onChange` runs in that microtask, or sooner when the hook renders, unmounts or gets `setMarkdown`. With `value`, `onChange` still runs inside each edit
