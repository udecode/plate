---
'platejs': patch
---

- Add `createMarkdownSpanSession` to `platejs/markdown` for deterministic block/list ID rebinding and span-preserving Markdown round-trips
- Add `exportPagedDocx` to `platejs/docx/export` to refresh caption bookmarks, cross-reference labels, and `layout.page` settings before exporting a `.docx` Blob
