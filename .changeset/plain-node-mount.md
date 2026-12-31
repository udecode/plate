---
'platejs': patch
---

- Speed up mounting of large documents and tables, and of pages with many editors
- Add `doc.blocks(range)` to read top-level blocks with their key, position, size and nested nodes
- Add the `drawn` option to `mountEditor`: the element types that `portal` is called for (all of them by default)
- Fix inserting text that has a mark named `open` or `close`
