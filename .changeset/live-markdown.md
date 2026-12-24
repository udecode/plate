---
'platejs': patch
---

- Add `BaseLiveMarkdownPlugin` (`platejs/markdown`) and `LiveMarkdownPlugin`, `liveMarkdownGetMode`, and `liveMarkdownSetMode` (`platejs/markdown/react`) for Bear 2 and Obsidian-style plain-text Markdown live preview with cursor-revealed syntax delimiters and view-local `Live`, `Source`, and `Read` modes.
- Unify `Decoration<TWidget>` and `ReactDecoration` with `ReplaceDecoration.atomic?: boolean`, move inline `mark`, `replace`, and `widget` composition into slot-loaded DOM decoration rendering with keyed opaque portal hosts, fix O(1) keyed decorator refresh and caret restoration, and unify coverage-filtered clipboard `copy` and `cut`.
