---
'platejs': patch
---

Replace the legacy Slate bridge with the native document kernel, view, DOM mount, React hooks, and opt-in collaboration/review engine across all `platejs` subpaths

- Run core editing, selection, history, virtualized viewport rendering, authored suggestions, comment threads, sync, HTML/Markdown/DOCX codecs, and static SSR directly on the native kernel without Slate or `plitejs` compatibility adapters
- Split end-to-end room encryption into the opt-in `platejs/sync/e2ee` subpath so base `platejs/sync` stays minimal
- Preserve isolating/void media blocks on HTML paste into non-empty paragraphs, keep static multi-id comment spans free of duplicate `data-comment-id` attributes, and keep `rowSpan` column placement accurate on table row removal
- Keep the work of an edit to what it changed in long documents and large tables, compile the same plugins once for all editors on a page, and add `doc.splices(before, root)` to tell where the top blocks of two documents differ
