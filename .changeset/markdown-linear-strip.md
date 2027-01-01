---
"@platejs/markdown": patch
---

Keep `stripMarkdown`, `stripMarkdownBlocks`, `stripMarkdownInline`, and `deserializeInlineMd` linear-time on long malformed link and whitespace inputs.
