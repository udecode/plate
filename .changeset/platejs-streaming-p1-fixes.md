---
'platejs': patch
---

- Keep incomplete streaming Markdown links inert (`#`) in `incompleteLinks: 'placeholder'` mode, hold unclosed streaming images until `)` closes in both `'placeholder'` and `'text'` modes, support balanced parentheses inside streaming URLs, suppress partial 1-2 character setext underline heading flashes, and keep incremental GFM table row streaming active across 1-3 leading spaces.
- Reuse unchanged leading child rows inside growing containers in `EditorStatic` so streaming tables stay O(N) instead of re-rendering every prior row on each tick.
