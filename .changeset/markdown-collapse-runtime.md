---
'platejs': patch
---

Remove unused `deserializeMarkdown`, standalone `createMarkdownStream`, and 1-argument `serializeMarkdown(nodes)` overload from `platejs/markdown`; pass `{ plugins }` or an `Editor` instance to `parseMarkdown` and `serializeMarkdown`.
