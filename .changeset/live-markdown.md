---
'platejs': patch
---

- Add `BaseLiveMarkdownPlugin` (`platejs/markdown`) and `LiveMarkdownPlugin`, `liveMarkdownGetMode`, and `liveMarkdownSetMode` (`platejs/markdown/react`) for Bear 2 and Obsidian-style plain-text Markdown live preview with cursor-revealed syntax delimiters, list/task/quote `Enter` continuation and exit, `Tab`/`Shift+Tab` indentation and GFM table navigation, unit prefix `Backspace` in `live` mode, GFM column alignment, auto-closing code fences, and view-local `Live`, `Source`, and `Read` modes with scroll preservation.
- Unify `Decoration<TWidget>` and `ReactDecoration` with `ReplaceDecoration.atomic?: boolean`, move inline `mark`, `replace`, and `widget` composition into slot-loaded DOM decoration rendering with keyed opaque portal hosts, fix O(1) keyed decorator refresh and caret restoration, and unify coverage-filtered clipboard `copy` and `cut`.
