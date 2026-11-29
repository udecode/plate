---
'platejs': patch
---

Clean up Markdown mapping types, bare-URL and break-marker serialization, runtime bugs, and default italic delimiter

- Remove unused and redundant Markdown mapping fields (`build`, `previousSibling`, `serializeUnknown`, `decodeNodes`, `isFlow`, `isPhrasing`, `preserveEmptyParagraphs`, `encodeBlocks`, `resourceLink`), `MarkdownPluginRegistry`, `MarkdownNodeKinds`, `MarkdownDefinition`, and `MarkdownEditor`. Use `decode`, `encodeFlow`, `PluginFormatRegistry`, and `editor.plugin(MarkdownPlugin).api` instead.
- Serialize bare URLs through the Markdown serializer so CommonMark-only editors emit `<url>` autolinks instead of plain text and GFM table cells keep `|` URLs lossless via escaped-pipe resource links.
- Fix carriage-return (`&#xD;`), split CRLF across link boundaries, double `<br/>` between table-cell media blocks, literal `U+200B`-only paragraphs, leading BOM diagnostic offsets, CR-only block tags, `remarkStringifyOptions` preserving plugin `join`/`unsafe` settings, `<figure>`/`<figcaption>` owned attribute validation, and table-cell list depth validation.
- Change default Markdown italic serialization delimiter from `_` to `*` so CJK italic exports without HTML character references under `remark-cjk-friendly`; pass `remarkStringifyOptions: { emphasis: '_' }` to keep underscores.
