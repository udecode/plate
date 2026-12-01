---
'platejs': patch
---

- Preserve bare URL serialization and incremental Markdown streaming fast paths in minified production bundles.
- Parse GitHub-style same-line `<details><summary>...</summary>` openers with their body and closing tag cleanly, and report loss instead of silently dropping void/media blocks inside `<summary>`.
- Round-trip GFM table column alignment (`:---`, `:---:`, `---:`) via `textAlign` when `BaseTextAlignPlugin` is installed, and report `markdown-property-omitted` when the schema cannot store it.
- Strip leading BOM and align diagnostic source offsets in `editor.api.markdown.parseInline` and inline streams, and preserve leading/trailing spaces on plain-text paste surrounded by blank lines.
