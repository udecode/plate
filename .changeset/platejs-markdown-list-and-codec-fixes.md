---
'platejs': patch
---

- Serialize non-paragraph list items admitted by `BaseListPlugin`'s configured `targetPlugins` (such as headings, blockquotes, code blocks, and `<details>`) as Markdown list items instead of dropping the list or writing internal list attributes on tags.
- Split custom block elements decoded from inline Markdown nodes out of paragraphs using schema block/inline metadata instead of hardcoding `image`.
- Elide key-reordered `omitDefault` JSON tag attributes on Markdown serialize, escape attributes on refused/unknown tag text fallbacks, skip synthetic emoji probes for non-`remark-emoji` custom plugins on serialize, preserve leading spaces after a BOM on plain-text Markdown paste, and keep inline-code streaming previews working after unclosed `<https://...` text containing spaces or newlines.
