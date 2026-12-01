---
'platejs': patch
---

- Serialize non-paragraph list items admitted by `BaseListPlugin`'s configured `targetPlugins` (such as headings, blockquotes, code blocks, and `<details>`) as Markdown list items (including inside GFM table cells) while checking `BaseListPlugin` property ownership so custom plugins with their own `listType` property are never hijacked on serialize or parse.
- Preserve list numbering, nesting, headings, and multi-paragraph containers when copying multi-block open selections as `text/markdown` while keeping single-block partial-selection unwrapping.
- Split custom block elements decoded from inline Markdown nodes out of paragraphs using schema block/inline metadata instead of hardcoding `image`.
- Elide key-reordered `omitDefault` JSON tag attributes on Markdown serialize, escape attributes and preserve enclosing marks on refused inline tag fallbacks, skip synthetic emoji probes for non-`remark-emoji` custom plugins on serialize, preserve leading spaces after a BOM on plain-text Markdown paste, and halt tail-healing cleanly on unclosed `<https://...` autolinks without poisoning later inline code.
